#!/usr/bin/env node
/**
 * Offline receipt verifier. Uses the authorities and pinned anchors in ./config as the
 * trust list, so it does not depend on any running service.
 *
 *   node cli/verify.ts receipt.json [--file FILE ...] [--quorum N] [--service-key HEX] [--online] [--config DIR]
 *
 * Exit status: 0 valid, 1 not valid, 2 usage or input error.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { unwrapReceiptFile } from '../src/lib/core/blind.ts';
import { verifyReceipt, type Check } from '../src/lib/core/verify.ts';
import { trustListOf, verifierSourcesOf } from '../src/lib/core/trust.ts';
import { loadTrustDocument } from '../src/lib/server/services/registry.ts';

function fail(message: string): never {
	console.error(message);
	process.exit(2);
}

let args;
try {
	args = parseArgs({
		allowPositionals: true,
		options: { file: { type: 'string', multiple: true }, quorum: { type: 'string' }, 'service-key': { type: 'string' }, online: { type: 'boolean' }, config: { type: 'string', default: './config' } }
	});
} catch (e) {
	fail((e as Error).message);
}
const [path] = args.positionals;
if (!path || args.positionals.length !== 1) fail('usage: node cli/verify.ts receipt.json [--file FILE] [--quorum N] [--service-key HEX] [--online] [--config DIR]');
const quorum = args.values.quorum === undefined ? undefined : Number(args.values.quorum);
if (quorum !== undefined && (!Number.isInteger(quorum) || quorum < 1)) fail('--quorum must be a positive integer');

let input: { receipt: unknown; salt: string | null };
try {
	input = unwrapReceiptFile(JSON.parse(readFileSync(path, 'utf8')));
} catch (e) {
	fail(`cannot read ${path}: ${(e as Error).message}`);
}
const documentHashes: string[] = [];
for (const file of args.values.file ?? []) {
	const hash = createHash('sha256').update(readFileSync(file)).digest('hex');
	documentHashes.push(hash);
}

const trustDocument = loadTrustDocument(args.values.config);
const report = await verifyReceipt(input.receipt, {
	trust: trustListOf(trustDocument),
	sources: verifierSourcesOf(trustDocument),
	quorum,
	documentHashes,
	salt: input.salt ?? undefined,
	serviceKey: args.values['service-key'],
	online: args.values.online ? { fetch: (url, init) => fetch(url, init) } : undefined
});

const mark = { ok: '  ok  ', fail: ' FAIL ', info: '  --  ' } as const;
const time = (ms: unknown) => (typeof ms === 'number' ? new Date(ms).toISOString() : '');
const line = (c: Check) => `${mark[c.status]} ${c.part.padEnd(8)} ${c.authority ? c.authority.padEnd(18) : ''}${c.code}${c.token ? '  ' + time(c.token.time_ms) + '  ' + c.token.algorithm : ''}${!c.token && c.params ? '  ' + JSON.stringify(c.params) : ''}`;
for (const check of report.checks) {
	console.log(line(check));
	if (check.blinding) {
		console.log(`               file sha256  ${check.blinding.file_hash}`);
		console.log(`               salt         ${check.blinding.salt}`);
		console.log(`               blinded      ${check.blinding.blinded}   = SHA-256("timecassie/v1/blind\\0" || salt || file sha256)`);
	}
}
console.log();
if (report.receipt) for (const leaf of report.receipt.hashes) console.log(`hash        ${leaf.hash}${input.salt ? '  (blinded)' : ''}  leaf ${leaf.index + 1} of ${report.receipt.tree.size}`);
if (report.window) {
	console.log(`not before  ${time(report.window.not_before_ms)}   ${report.operators.lower} operators, ${report.qualified.lower} EU qualified`);
	console.log(`not after   ${time(report.window.not_after_ms)}   ${report.operators.upper} operators, ${report.qualified.upper} EU qualified`);
	console.log(`quorum      ${report.window.quorum}`);
}
console.log(`anchor      ${report.anchor.state}${report.anchor.height ? ' (Bitcoin block ' + report.anchor.height + ')' : ''}`);
console.log(`\nRESULT: ${report.valid ? 'VALID' : 'NOT VALID'}`);
process.exit(report.valid ? 0 : 1);
