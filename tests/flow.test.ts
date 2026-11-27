/**
 * Whole flow against fake authorities: create, serialize, verify, and every way a receipt
 * or a token can be wrong.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { fromBase64, fromHex, pemToDer, randomBytes, sha256, toBase64 } from '../src/lib/core/bytes.ts';
import { TokenError, buildRequest, checkKeyUsage, parseCertificate, requestNonce, verifyToken } from '../src/lib/core/rfc3161.ts';
import { StampRequest, type Receipt } from '../src/lib/core/schemas.ts';
import { verifyReceipt } from '../src/lib/core/verify.ts';
import { FileSigner } from '../src/lib/server/adapters/signer-file.ts';
import { StampError } from '../src/lib/server/services/stamp.ts';
import { FakeTsa } from './helpers/fake-tsa.ts';
import { BLOCK_HEIGHT, HASH, makeWorld, type World } from './helpers/world.ts';

let w: World;
const request = (extra: Record<string, unknown> = {}) => StampRequest.parse({ hash: HASH, ...extra });
const clone = (r: Receipt): Receipt => JSON.parse(JSON.stringify(r));
const codes = (report: { checks: { code: string; status: string }[] }, status = 'fail') => report.checks.filter((c) => c.status === status).map((c) => c.code);

beforeAll(() => {
	w = makeWorld();
});
const reset = () => {
	for (const t of Object.values(w.tsas)) t.mode = 'ok';
	w.clock.offset = 0;
	w.calendar.confirmed = false;
};
const trust = () => w.container.registry.trustList();
const verifier = () => w.container.registry.verifier();

describe('create and verify', () => {
	it('issues a receipt that verifies after a JSON round trip', async () => {
		reset();
		const receipt = clone(await w.container.stamps.create(request()));
		expect(receipt.request.authorities).toEqual(['alpha', 'alpha2', 'beta', 'gamma']);
		expect(receipt.window).toMatchObject({ quorum: 2, quorum_requested: 2, quorum_met: true });
		expect(receipt.beacon).toBeUndefined();
		expect(receipt.anchor).toBeUndefined();
		const report = await verifyReceipt(receipt, { ...verifier(), documentHash: HASH, serviceKey: w.container.signer.publicKeyHex });
		expect(codes(report)).toEqual([]);
		expect(report.valid).toBe(true);
		expect(report.window!.not_before_ms).toBeLessThanOrEqual(report.window!.not_after_ms);
		expect(report.operators).toEqual({ lower: 3, upper: 3 });
		expect(report.qualified).toEqual({ lower: 1, upper: 1 });
		expect(Math.abs(report.window!.not_after_ms - Date.now())).toBeLessThan(5000);
	});

	it('keeps the same service key across restarts', () => {
		expect(new FileSigner(w.container.config.dataDir).publicKeyHex).toBe(w.container.signer.publicKeyHex);
	});

	it('honours servers, groups and quorum', async () => {
		reset();
		const receipt = await w.container.stamps.create(request({ servers: ['delta'], groups: ['community'], quorum: 2 }));
		expect(receipt.request.authorities).toEqual(['delta', 'eta', 'gamma']);
		expect((await verifyReceipt(receipt, { ...verifier() })).valid).toBe(true);
	});

	it('refuses a quorum the selection cannot reach, and unknown names', async () => {
		reset();
		await expect(w.container.stamps.create(request({ servers: ['alpha', 'alpha2'], quorum: 2 }))).rejects.toMatchObject({ status: 422 });
		await expect(w.container.stamps.create(request({ servers: ['nobody'] }))).rejects.toMatchObject({ status: 422 });
		await expect(w.container.stamps.create(request({ groups: ['nothing'] }))).rejects.toMatchObject({ status: 422 });
	});
});

describe('authorities that fail', () => {
	it('best effort lowers the quorum and says so; fail mode refuses', async () => {
		reset();
		w.tsas.beta.mode = 'down';
		w.tsas.gamma.mode = 'http-error';
		const receipt = await w.container.stamps.create(request({ quorum: 3 }));
		expect(receipt.window).toMatchObject({ quorum: 1, quorum_requested: 3, quorum_met: false });
		const strict = await verifyReceipt(receipt, { ...verifier() });
		expect(strict.valid).toBe(false);
		expect(codes(strict)).toContain('quorum_not_reached');
		expect((await verifyReceipt(receipt, { ...verifier(), quorum: 1 })).valid).toBe(true);
		await expect(w.container.stamps.create(request({ quorum: 3, on_shortfall: 'fail' }))).rejects.toMatchObject({ status: 503 });
	});

	it('gives no receipt when nobody answers', async () => {
		reset();
		for (const t of Object.values(w.tsas)) t.mode = 'down';
		await expect(w.container.stamps.create(request())).rejects.toBeInstanceOf(StampError);
	});

	it('drops answers that are garbage or for another value', async () => {
		reset();
		w.tsas.alpha.mode = 'garbage';
		w.tsas.alpha2.mode = 'other-imprint';
		const receipt = await w.container.stamps.create(request());
		expect(receipt.post.map((p) => p.authority)).toEqual(['beta', 'gamma']);
	});

	it('drops authorities whose clock is far from the service clock', async () => {
		reset();
		w.clock.offset = 3_600_000;
		await expect(w.container.stamps.create(request())).rejects.toMatchObject({ status: 503 });
	});
});

describe('tampered receipts', () => {
	let good: Receipt;
	beforeAll(async () => {
		reset();
		good = clone(await w.container.stamps.create(request()));
	});

	it('another hash', async () => {
		const r = clone(good);
		r.hashes[0].hash = 'cd'.repeat(32);
		const report = await verifyReceipt(r, { ...verifier() });
		expect(report.valid).toBe(false);
		expect(codes(report)).toEqual(expect.arrayContaining(['service_signature_bad', 'batch_path_bad']));
	});

	it('another root', async () => {
		const r = clone(good);
		r.tree.root = 'cd'.repeat(32);
		const report = await verifyReceipt(r, { ...verifier() });
		expect(codes(report)).toEqual(expect.arrayContaining(['service_signature_bad', 'batch_path_bad', 'token_bad']));
		expect(report.operators.upper).toBe(0);
	});

	it('a document that is not the stamped one', async () => {
		const report = await verifyReceipt(good, { ...verifier(), documentHash: 'cd'.repeat(32) });
		expect(codes(report)).toEqual(['document_mismatch']);
		expect(report.valid).toBe(false);
	});

	it('edited times', async () => {
		const r = clone(good);
		r.pre[0].time_ms -= 3_600_000;
		const report = await verifyReceipt(r, { ...verifier() });
		expect(codes(report)).toEqual(expect.arrayContaining(['service_signature_bad', 'token_time_mismatch']));
	});

	it('a removed lower-edge token breaks every upper-edge token', async () => {
		const r = clone(good);
		r.pre = r.pre.slice(1);
		const report = await verifyReceipt(r, { ...verifier() });
		expect(report.operators.upper).toBe(0);
		expect(report.valid).toBe(false);
	});

	it('one authority relabelled to fill the quorum alone', async () => {
		const r = clone(good);
		const beta = r.post.find((p) => p.authority === 'beta')!;
		r.post = [beta, { ...beta, authority: 'gamma' }, { ...beta, authority: 'alpha' }];
		const report = await verifyReceipt(r, { ...verifier() });
		expect(report.operators.upper).toBe(1);
		expect(codes(report)).toContain('quorum_not_reached');
	});

	it('the same authority listed twice', async () => {
		const r = clone(good);
		r.post = [...r.post, r.post[0]];
		expect(codes(await verifyReceipt(r, { ...verifier() }))).toContain('token_duplicate');
	});

	it('a foreign service key, and a wrong pin', async () => {
		const r = clone(good);
		r.service.public_key = 'ee'.repeat(32);
		expect(codes(await verifyReceipt(r, { ...verifier() }))).toContain('service_signature_bad');
		expect(codes(await verifyReceipt(good, { ...verifier(), serviceKey: 'ee'.repeat(32) }))).toEqual(['service_key_mismatch']);
	});

	it('unknown fields and wrong versions are rejected before anything else', async () => {
		expect(codes(await verifyReceipt({ ...good, extra: 1 }, { ...verifier() }))).toEqual(['format_invalid']);
		expect(codes(await verifyReceipt({ ...good, version: 'timething-receipt-v0' }, { ...verifier() }))).toEqual(['format_invalid']);
		expect(codes(await verifyReceipt('nonsense', { ...verifier() }))).toEqual(['format_invalid']);
	});

	it('the window covers each token\'s resolution and stated accuracy', () => {
		// whole-second tokens stating ±1 s: the window is at least 1 s (resolution) + 2 × 1 s wide
		expect(good.window.not_after_ms - good.window.not_before_ms).toBeGreaterThanOrEqual(2_999);
		expect(good.pre.every((p) => p.resolution_ms === 1000 && p.accuracy_ms === 1000)).toBe(true);
	});

	it('edited resolution or accuracy in a token entry', async () => {
		const r = clone(good);
		r.post[0].accuracy_ms = 0;
		r.post[1].resolution_ms = 1;
		expect(codes(await verifyReceipt(r, { ...verifier() }))).toEqual(expect.arrayContaining(['token_time_mismatch', 'service_signature_bad']));
	});

	it('a verifier that trusts fewer authorities gets a smaller quorum', async () => {
		const small = new Map([...trust()].filter(([id]) => id === 'beta'));
		const report = await verifyReceipt(good, { ...verifier(), trust: small });
		expect(report.valid).toBe(false);
		expect(report.operators).toEqual({ lower: 1, upper: 1 });
		expect(codes(report, 'info')).toContain('token_untrusted');
	});

	it('two services of one operator are one vote for the verifier too', async () => {
		reset();
		w.tsas.beta.mode = 'down';
		w.tsas.gamma.mode = 'down';
		const r = await w.container.stamps.create(request({ quorum: 2 }));
		expect(r.window.quorum).toBe(1);
		expect(r.post.map((p) => p.authority)).toEqual(['alpha', 'alpha2']);
		expect((await verifyReceipt(r, { ...verifier(), quorum: 2 })).valid).toBe(false);
	});
});

describe('optional evidence', () => {
	it('is absent unless requested', async () => {
		reset();
		const before = w.calendar.commitments.length;
		await w.container.stamps.create(request());
		expect(w.calendar.commitments.length).toBe(before);
	});

	it('beacon is bound into the lower edge', async () => {
		reset();
		const receipt = clone(await w.container.stamps.create(request({ evidence: ['beacon.drand'] })));
		expect(receipt.beacon).toEqual(w.beaconValue);
		const offline = await verifyReceipt(receipt, { ...verifier() });
		expect(offline.valid).toBe(true);
		expect(codes(offline, 'info')).toContain('beacon_unchecked');
		const online = await verifyReceipt(receipt, { ...verifier(), online: { fetch: w.onlineFetch } });
		expect(codes(online, 'ok')).toContain('beacon_online_ok');
		// Each network check separately: beacon off, anchor on leaves the beacon unchecked.
		const noBeacon = await verifyReceipt(receipt, { ...verifier(), online: { fetch: w.onlineFetch, beacon: false, anchor: true } });
		expect(codes(noBeacon, 'info')).toContain('beacon_unchecked');
		// Progress: every part is announced in order, results arrive before the end, then null.
		const seen: (string | null)[] = [];
		let firstChecks = -1;
		await verifyReceipt(receipt, {
			...verifier(),
			onProgress: (partial, part) => {
				if (seen.at(-1) !== part) seen.push(part);
				if (firstChecks < 0) firstChecks = partial.checks.length;
			}
		});
		expect(seen).toEqual(['document', 'batch', 'lower', 'upper', 'window', 'beacon', 'anchor', 'service', null]);
		expect(firstChecks).toBeGreaterThan(0);

		// The beacon value is part of what the authorities stamped: changing it breaks the lower edge.
		const other = clone(receipt);
		other.beacon!.signature = '6b'.repeat(48);
		expect(codes(await verifyReceipt(other, { ...verifier() }))).toContain('beacon_inconsistent');
		const swapped = clone(receipt);
		swapped.beacon = { ...w.beaconValue, round: 1001, time_ms: w.beaconValue.time_ms + 3000 };
		expect((await verifyReceipt(swapped, { ...verifier() })).valid).toBe(false);
		const removed = clone(receipt);
		delete removed.beacon;
		const report = await verifyReceipt(removed, { ...verifier() });
		expect(report.operators.lower).toBe(0);
	});

	it('anchor: pending, then upgraded, then confirmed against the block', async () => {
		reset();
		const receipt = clone(await w.container.stamps.create(request({ evidence: ['anchor.bitcoin'] })));
		expect(receipt.anchor?.type).toBe('opentimestamps');
		const pending = await verifyReceipt(receipt, { ...verifier() });
		expect(pending.valid).toBe(true);
		expect(pending.anchor.state).toBe('pending');

		const early = await w.container.stamps.upgrade(receipt);
		expect(early).toMatchObject({ changed: false, anchored: false });

		w.calendar.confirmed = true;
		const done = await w.container.stamps.upgrade(receipt);
		expect(done).toMatchObject({ changed: true, anchored: true });
		const offline = await verifyReceipt(clone(done.receipt), { ...verifier() });
		expect(offline.anchor).toEqual({ state: 'unchecked', height: BLOCK_HEIGHT });
		const online = await verifyReceipt(clone(done.receipt), { ...verifier(), online: { fetch: w.onlineFetch } });
		expect(online.valid).toBe(true);
		expect(online.anchor.state).toBe('confirmed');

		const edited = clone(done.receipt);
		edited.service.responded_ms += 1;
		expect(codes(await verifyReceipt(edited, { ...verifier() }))).toEqual(expect.arrayContaining(['anchor_commit_bad']));
		await expect(w.container.stamps.upgrade(edited)).rejects.toMatchObject({ status: 422 });
		await expect(w.container.stamps.upgrade(clone({ ...done.receipt, anchor: undefined } as Receipt))).rejects.toMatchObject({ status: 422 });
	});
});

describe('token verification (RFC 3161)', () => {
	const ask = async (tsa: FakeTsa, data: Uint8Array) => {
		const req = buildRequest(await sha256(data), randomBytes(8));
		return { token: new Uint8Array(await tsa.answer(req).arrayBuffer()), nonce: requestNonce(req) };
	};
	const failsWith = async (p: Promise<unknown>, code: string) => {
		await expect(p).rejects.toBeInstanceOf(TokenError);
		await expect(p).rejects.toMatchObject({ code });
	};

	it('accepts a good token and reports what it says', async () => {
		reset();
		const data = randomBytes(40);
		const { token, nonce } = await ask(w.tsas.alpha, data);
		const v = await verifyToken({ token, data, anchors: w.tsas.alpha.anchors, nonce });
		expect(v.signer).toContain('alpha TSA');
		expect(v.chain).toHaveLength(2);
		expect(v.policy).toBe('1.2.3.4.1');
		expect(v.accuracy_ms).toBe(1000);
		expect(v.qualified_statement).toBe(false);
	});

	it('reads resolution and stated accuracy from the token', async () => {
		const precise = new FakeTsa(w.dir, 'precise', { digits: 3, accuracy: null });
		const millis = new FakeTsa(w.dir, 'millis', { digits: 3, accuracy: 'millisecs:250' });
		const data = randomBytes(40);
		// RFC 3161 section 2.4.2 forbids trailing zeros, so .120 is encoded .12 and reads as a
		// 10 ms step: the step read from the digits is never narrower than the truth.
		const a = await verifyToken({ token: (await ask(precise, data)).token, data, anchors: precise.anchors });
		expect(a.accuracy_ms).toBeNull();
		expect([1, 10, 100, 1000]).toContain(a.resolution_ms);
		expect(a.time_ms % a.resolution_ms).toBe(0);
		const b = await verifyToken({ token: (await ask(millis, data)).token, data, anchors: millis.anchors });
		expect(b.accuracy_ms).toBe(250);
		expect(b.time_ms % b.resolution_ms).toBe(0);
		const c = await verifyToken({ token: (await ask(w.tsas.alpha, data)).token, data, anchors: w.tsas.alpha.anchors });
		expect(c).toMatchObject({ resolution_ms: 1000, accuracy_ms: 1000 });
		expect(c.time_ms % 1000).toBe(0);
	});

	it('parses GeneralizedTime resolution (RFC 3161 section 2.4.2)', async () => {
		const { resolutionOf } = await import('../src/lib/core/rfc3161.ts');
		expect(resolutionOf('20261127012311Z')).toBe(1000);
		expect(resolutionOf('20261127012311.6Z')).toBe(100);
		expect(resolutionOf('20261127012311.62Z')).toBe(10);
		expect(resolutionOf('20261127012311.625Z')).toBe(1);
		expect(resolutionOf('20261127012311.625001Z')).toBe(1);
		expect(() => resolutionOf('2026112701231Z')).toThrow();
		expect(() => resolutionOf('20261127012311+0100')).toThrow();
	});

	it('rejects other data, another nonce, another anchor, no anchor', async () => {
		const data = randomBytes(40);
		const { token, nonce } = await ask(w.tsas.alpha, data);
		await failsWith(verifyToken({ token, data: randomBytes(40), anchors: w.tsas.alpha.anchors }), 'imprint_mismatch');
		await failsWith(verifyToken({ token, data, anchors: w.tsas.alpha.anchors, nonce: randomBytes(8) }), 'nonce_mismatch');
		await failsWith(verifyToken({ token, data, anchors: w.tsas.beta.anchors, nonce }), 'chain');
		await failsWith(verifyToken({ token, data, anchors: [] }), 'chain');
	});

	it('rejects every single-bit change in what the authority signed', async () => {
		const data = randomBytes(40);
		const { token } = await ask(w.tsas.alpha, data);
		const imprint = await sha256(data);
		const find = (needle: Uint8Array) => token.findIndex((_, i) => needle.every((b, j) => token[i + j] === b));
		const range = (from: number, length: number) => Array.from({ length }, (_, i) => from + i);
		const imprintAt = find(imprint);
		const messageDigestAt = find(fromHex('06092a864886f70d010904')); // signed attribute: digest of the TSTInfo
		const signingCertAt = find(fromHex('060b2a864886f70d010910022f')); // signed attribute: ESSCertIDv2
		expect(Math.min(imprintAt, messageDigestAt, signingCertAt)).toBeGreaterThan(0);
		// Unsigned framing (lengths, the unused CA copy, the signer identifier) is malleable in CMS and
		// deliberately not part of this test. What is signed, and the signature value itself, must not be.
		const positions = [
			...range(imprintAt, 32), // message imprint
			...range(imprintAt + 32, 28), // serial number and time
			...range(messageDigestAt + 15, 32),
			...range(signingCertAt + 21, 32),
			...range(token.length - 60, 60) // signature value
		];
		const accepted: number[] = [];
		for (const position of positions) {
			const t = Uint8Array.from(token);
			t[position] ^= 0x01;
			await verifyToken({ token: t, data, anchors: w.tsas.alpha.anchors }).then(() => accepted.push(position), () => undefined);
		}
		expect(accepted).toEqual([]);
	});

	it('requires a critical, time-stamping-only key usage (section 2.3)', () => {
		const cert = (name: string) => parseCertificate(pemToDer(readFileSync(join(w.dir, name, 'tsa.crt'), 'utf8'))[0]);
		new FakeTsa(w.dir, 'lax', { criticalEku: false });
		expect(() => checkKeyUsage(cert('alpha'))).not.toThrow();
		expect(() => checkKeyUsage(cert('lax'))).toThrow(TokenError);
		// a CA certificate has no extended key usage at all
		expect(() => checkKeyUsage(parseCertificate(w.tsas.alpha.anchors[0]))).toThrow(TokenError);
	});

	it('rejects error responses, garbage and oversized input', async () => {
		const data = randomBytes(40);
		await failsWith(verifyToken({ token: new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x00]), data, anchors: w.tsas.alpha.anchors }), 'malformed');
		await failsWith(verifyToken({ token: new Uint8Array(30_000), data, anchors: w.tsas.alpha.anchors }), 'malformed');
		await failsWith(verifyToken({ token: fromBase64(toBase64(randomBytes(200))), data, anchors: w.tsas.alpha.anchors }), 'malformed');
		expect(pemToDer('')).toEqual([]);
	});
});
