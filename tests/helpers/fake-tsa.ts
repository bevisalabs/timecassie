/**
 * A hermetic timestamp authority for tests: a throwaway CA and TSA certificate made with
 * the openssl CLI, answering through an in-process fetch function. openssl issuing the
 * tokens also makes it an independent check of the verifier in src/lib/core/rfc3161.ts.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pemToDer, type Bytes } from '../../src/lib/core/bytes.ts';

export interface FakeTsaOptions {
	/** Mark the extended key usage as critical (RFC 3161 section 2.3). Default true. */
	criticalEku?: boolean;
	/** Fraction digits of genTime (openssl clock_precision_digits). Default 0: whole seconds. */
	digits?: number;
	/** openssl accuracy setting, or null to state none. Default 'secs:1'. */
	accuracy?: string | null;

}

export class FakeTsa {
	readonly url: string;
	readonly anchors: Bytes[];
	/** Behaviour switch for a test. */
	mode: 'ok' | 'down' | 'http-error' | 'rate-limited' | 'garbage' | 'other-imprint' = 'ok';
	/** Sent with HTTP 429 in mode 'rate-limited', when set. */
	retryAfter: string | null = null;
	requests = 0;
	private readonly dir: string;

	constructor(root: string, name: string, options: FakeTsaOptions = {}) {
		this.dir = join(root, name);
		this.url = `http://${name}.tsa.test/`;
		mkdirSync(this.dir, { recursive: true });
		const run = (args: string[]) => execFileSync('openssl', args, { cwd: this.dir, stdio: ['ignore', 'pipe', 'pipe'] });
		const ec = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes'];
		run(['req', '-x509', ...ec, '-keyout', 'ca.key', '-out', 'ca.crt', '-subj', `/O=Test/CN=${name} CA`, '-days', '2', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign']);
		run(['req', '-new', ...ec, '-keyout', 'tsa.key', '-out', 'tsa.csr', '-subj', `/O=Test/CN=${name} TSA`]);
		writeFileSync(join(this.dir, 'ext.cnf'), `extendedKeyUsage=${options.criticalEku === false ? '' : 'critical,'}timeStamping\nkeyUsage=critical,digitalSignature\n`);
		run(['x509', '-req', '-in', 'tsa.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'tsa.crt', '-days', '2', '-extfile', 'ext.cnf']);
		writeFileSync(join(this.dir, 'serial'), '01\n');
		writeFileSync(
			join(this.dir, 'tsa.cnf'),
			['[tsa]', 'default_tsa = tsa1', '[tsa1]', `dir = ${this.dir}`, 'serial = $dir/serial', 'crypto_device = builtin', 'signer_cert = $dir/tsa.crt', 'certs = $dir/ca.crt', 'signer_key = $dir/tsa.key', 'signer_digest = sha256', 'default_policy = 1.2.3.4.1', 'digests = sha256', ...(options.accuracy === null ? [] : [`accuracy = ${options.accuracy ?? 'secs:1'}`]), `clock_precision_digits = ${options.digits ?? 0}`, 'ess_cert_id_alg = sha256', ''].join('\n')
		);
		this.anchors = pemToDer(readFileSync(join(this.dir, 'ca.crt'), 'utf8'));
	}

	answer(query: Uint8Array): Response {
		this.requests++;
		if (this.mode === 'down') throw new TypeError('fetch failed');
		if (this.mode === 'rate-limited') return new Response('slow down', { status: 429, headers: this.retryAfter ? { 'Retry-After': this.retryAfter } : {} });
		if (this.mode === 'http-error') return new Response('nope', { status: 500 });
		if (this.mode === 'garbage') return new Response(new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x00]));
		const q = Uint8Array.from(query);
		if (this.mode === 'other-imprint') q[30] ^= 0xff; // inside the 32-byte imprint
		writeFileSync(join(this.dir, 'q.tsq'), q);
		execFileSync('openssl', ['ts', '-reply', '-config', 'tsa.cnf', '-queryfile', 'q.tsq', '-out', 'r.tsr'], { cwd: this.dir, stdio: ['ignore', 'pipe', 'pipe'] });
		return new Response(readFileSync(join(this.dir, 'r.tsr')), { headers: { 'Content-Type': 'application/timestamp-reply' } });
	}
}

/** fetch() that routes each URL to its fake authority, or to an extra handler. */
export function fakeFetch(tsas: FakeTsa[], extra: (url: string, init?: RequestInit) => Response | undefined = () => undefined) {
	return async (url: string, init?: RequestInit): Promise<Response> => {
		const tsa = tsas.find((t) => t.url === url);
		if (tsa) return tsa.answer(new Uint8Array(init?.body as Uint8Array));
		const other = extra(url, init);
		if (other) return other;
		throw new TypeError(`fetch failed: ${url}`);
	};
}
