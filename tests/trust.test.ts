/** The trust document: required at start, validated, signed when published; stated accuracy only. */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { effectiveAccuracy, tokenBounds } from '../src/lib/core/policy.ts';
import { SignedTrustDocument, StampRequest, type TrustDocument } from '../src/lib/core/schemas.ts';
import { documentedAccuracy, statedAccuracy, trustDigest, verifySignedTrust } from '../src/lib/core/trust.ts';
import { verifyReceipt } from '../src/lib/core/verify.ts';
import { setContainer } from '../src/lib/server/container.ts';
import { loadRegistry, loadTrustDocument, Registry } from '../src/lib/server/services/registry.ts';
import { GET as getTrust } from '../src/routes/api/v1/trust/+server.ts';
import { HASH, makeWorld, trustDocument, type World } from './helpers/world.ts';

const policy = (accuracy_ms: number) => ({
	source: 'policy' as const,
	accuracy_ms,
	document: null,
	url: 'https://example.org/policy.pdf',
	section: '7.3',
	quote: 'within one second of UTC',
	translation: null,
	found: '2026-11-27'
});

describe('the trust document at start (fail closed)', () => {
	const dir = () => mkdtempSync(join(tmpdir(), 'timecassie-trust-'));
	const write = (doc: unknown) => {
		const d = dir();
		writeFileSync(join(d, 'services.json'), typeof doc === 'string' ? doc : JSON.stringify(doc));
		return d;
	};
	let w: World;
	beforeAll(() => (w = makeWorld()));
	const good = () => structuredClone(w.container.registry.document) as TrustDocument;

	it('the shipped document is valid and every anchor matches its fingerprint', () => {
		const doc = loadTrustDocument('config');
		expect(doc.format).toBe('timecassie-trust-v1');
		expect(() => loadRegistry('config')).not.toThrow();
		expect(new Set(doc.time.ntp.map((n) => n.operator)).size).toBeGreaterThanOrEqual(doc.time.min_agreeing);
	});

	it('refuses a missing file, broken JSON, an unknown field, a wrong fingerprint, duplicates and too few time operators', () => {
		expect(() => loadTrustDocument(dir())).toThrow(/missing/);
		expect(() => loadTrustDocument(write('{'))).toThrow(/not JSON/);
		expect(() => loadTrustDocument(write({ ...good(), extra: 1 }))).toThrow();
		const badAnchor = good();
		badAnchor.authorities[0].trust_anchors[0].sha256 = '00'.repeat(32);
		expect(() => new Registry(loadTrustDocument(write(badAnchor)), 'public')).toThrow(/sha256/);
		const dup = good();
		dup.authorities.push(dup.authorities[0]);
		expect(() => loadTrustDocument(write(dup))).toThrow(/duplicate/);
		const fewNtp = good();
		fewNtp.time.ntp = fewNtp.time.ntp.map((n) => ({ ...n, operator: 'Same' }));
		expect(() => loadTrustDocument(write(fewNtp))).toThrow(/NTP operators/);
		const noKey = good();
		noKey.time.min_roughtime_agreeing = 1;
		expect(() => loadTrustDocument(write(noKey))).toThrow(/Roughtime/);
	});
});

describe('stated accuracy, never assumed', () => {
	it('documents count with their largest statement; tokens are observations', () => {
		expect(documentedAccuracy([])).toBeNull();
		expect(documentedAccuracy([{ source: 'token', accuracy_ms: 500, resolution_ms: 1000, observed: '2026-11-27' }])).toBeNull();
		expect(documentedAccuracy([policy(200), { ...policy(1000), source: 'regulation' }])).toEqual({ accuracy_ms: 1000, source: 'regulation' });
		expect(statedAccuracy([{ source: 'token', accuracy_ms: 500, resolution_ms: 1, observed: '2026-11-27' }])).toEqual({ accuracy_ms: 500, source: 'token' });
	});

	it('each token uses the larger of its own and the documented accuracy; neither: none', () => {
		expect(effectiveAccuracy(null, null)).toEqual({ accuracy_ms: null, accuracy_source: 'none' });
		expect(effectiveAccuracy(500, null)).toEqual({ accuracy_ms: 500, accuracy_source: 'token' });
		expect(effectiveAccuracy(1, { accuracy_ms: 1000, source: 'policy' })).toEqual({ accuracy_ms: 1000, accuracy_source: 'policy' });
		expect(effectiveAccuracy(1000, { accuracy_ms: 1000, source: 'policy' })).toEqual({ accuracy_ms: 1000, accuracy_source: 'token' });
		expect(effectiveAccuracy(1500, { accuracy_ms: 200, source: 'policy' })).toEqual({ accuracy_ms: 1500, accuracy_source: 'token' });
		expect(tokenBounds({ time_ms: 10_000, resolution_ms: 10, accuracy_ms: 1000 })).toEqual({ earliest_ms: 9_000, latest_ms: 11_009 });
	});

	it('groups by stated accuracy', () => {
		const w = makeWorld();
		const doc = structuredClone(w.container.registry.document) as TrustDocument;
		doc.authorities[0].clock.statements = [policy(200)];
		doc.authorities[2].clock.statements = [policy(1000)];
		const r = new Registry(doc, 'public');
		expect(r.groups.get('accuracy:500ms')!.members).toEqual([doc.authorities[0].id]);
		expect(r.groups.get('accuracy:1s')!.members).toEqual([doc.authorities[0].id, doc.authorities[2].id].sort());
		expect(r.groups.get('accuracy:not-stated')!.members).not.toContain(doc.authorities[0].id);
	});
});

describe('receipts and the published, signed trust document', () => {
	let w: World;
	beforeAll(() => {
		w = makeWorld();
		setContainer(w.container);
	});
	afterAll(() => setContainer(null));

	it('GET /trust is the document, signed by the service key; receipts name its digest', async () => {
		const response = await getTrust({} as never);
		const signed = SignedTrustDocument.parse(await response.json());
		expect(signed.public_key).toBe(w.container.signer.publicKeyHex);
		expect(signed.digest).toBe(w.container.registry.digest);
		expect(signed.digest).toBe(await trustDigest(signed.document));
		const document = await verifySignedTrust(signed, w.container.signer.publicKeyHex);
		const receipt = await w.container.stamps.create(StampRequest.parse({ hash: HASH }));
		expect(receipt.service.trust_document).toBe(signed.digest);
		expect(document.authorities.length).toBe(w.container.registry.document.authorities.length);
	});

	it('receipts record the program version, covered by the service signature', async () => {
		const receipt = JSON.parse(JSON.stringify(await w.container.stamps.create(StampRequest.parse({ hash: HASH }))));
		expect(receipt.service.software).toEqual({ name: 'timecassie', version: expect.stringMatching(/^[0-9A-Za-z][0-9A-Za-z.+_-]*$/) });
		const report = await verifyReceipt(receipt, { ...w.container.registry.verifier(), documentHash: HASH });
		expect(report.checks.find((c) => c.code === 'service_software')?.params?.version).toBe(receipt.service.software.version);
		receipt.service.software.version = '9.9.9-0-0000000';
		const forged = await verifyReceipt(receipt, { ...w.container.registry.verifier(), documentHash: HASH });
		expect(forged.checks.map((c) => c.code)).toContain('service_signature_bad');
	});

	it('rejects a tampered document, another key and a broken signature', async () => {
		const signed = SignedTrustDocument.parse(await (await getTrust({} as never)).json());
		const tampered = structuredClone(signed);
		tampered.document.time.max_uncertainty_ms += 1;
		await expect(verifySignedTrust(tampered)).rejects.toThrow(/digest/);
		await expect(verifySignedTrust(signed, 'ff'.repeat(32))).rejects.toThrow(/other service key/);
		const broken = { ...signed, signature: signed.signature.replace(/^./, (c) => (c === '0' ? '1' : '0')) };
		await expect(verifySignedTrust(broken)).rejects.toThrow(/signature/);
		const resigned = { ...tampered, digest: await trustDigest(tampered.document) };
		await expect(verifySignedTrust(resigned)).rejects.toThrow(/signature/);
	});

	it('a verifier with another documented accuracy computes its own window and says so', async () => {
		const receipt = await w.container.stamps.create(StampRequest.parse({ hash: HASH }));
		const doc = structuredClone(w.container.registry.document) as TrustDocument;
		for (const a of doc.authorities) a.clock.statements = [policy(5_000)];
		const own = new Registry(doc, 'public').verifier();
		const report = await verifyReceipt(JSON.parse(JSON.stringify(receipt)), { ...own, documentHash: HASH });
		expect(report.valid).toBe(true);
		expect(report.checks.some((c) => c.code === 'token_accuracy_differs')).toBe(true);
		expect(report.window!.not_after_ms - report.window!.not_before_ms).toBeGreaterThan(receipt.window.not_after_ms - receipt.window.not_before_ms);
	});

	it('a receipt may not claim less accuracy than its token states', async () => {
		const receipt = JSON.parse(JSON.stringify(await w.container.stamps.create(StampRequest.parse({ hash: HASH }))));
		receipt.pre[0].accuracy_ms = 0;
		const report = await verifyReceipt(receipt, { ...w.container.registry.verifier(), documentHash: HASH });
		expect(report.checks.map((c) => c.code)).toEqual(expect.arrayContaining(['token_time_mismatch', 'service_signature_bad']));
	});
});

describe('trust document helpers', () => {
	it('the digest does not depend on formatting', async () => {
		const doc = trustDocument([]);
		const reordered = JSON.parse(JSON.stringify({ time: doc.time, format: doc.format, updated: doc.updated, authorities: [], beacon: doc.beacon, anchoring: doc.anchoring }));
		expect(await trustDigest(reordered)).toBe(await trustDigest(doc));
	});
});

describe('salted receipts: the verifier performs and reports the salt step', () => {
	let w: World;
	beforeAll(() => (w = makeWorld()));

	it('matches the file through the salt, and says so', async () => {
		const { blindHash } = await import('../src/lib/core/blind.ts');
		const fileHash = 'ab'.repeat(32);
		const salt = '5a'.repeat(32);
		const blinded = await blindHash(salt, fileHash);
		const receipt = JSON.parse(JSON.stringify(await w.container.stamps.create(StampRequest.parse({ hash: blinded }))));
		const v = w.container.registry.verifier();

		const ok = await verifyReceipt(receipt, { ...v, documentHashes: [fileHash], salt });
		expect(ok.valid).toBe(true);
		const step = ok.checks.find((c) => c.code === 'document_blinded')!;
		expect(step.blinding).toEqual({ file_hash: fileHash, salt, blinded });
		expect(ok.checks.some((c) => c.code === 'document_match')).toBe(true);

		const noFile = await verifyReceipt(receipt, { ...v, salt });
		expect(noFile.checks.map((c) => c.code)).toContain('document_salted');

		const otherFile = await verifyReceipt(receipt, { ...v, documentHashes: ['cd'.repeat(32)], salt });
		expect(otherFile.valid).toBe(false);
		const otherSalt = await verifyReceipt(receipt, { ...v, documentHashes: [fileHash], salt: '00'.repeat(32) });
		expect(otherSalt.checks.map((c) => c.code)).toContain('document_mismatch');
		const badSalt = await verifyReceipt(receipt, { ...v, documentHashes: [fileHash], salt: 'zz' });
		expect(badSalt.checks.map((c) => c.code)).toContain('blinding_salt_invalid');
		expect(badSalt.valid).toBe(false);
	});
});
