import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { StampRequest } from '../src/lib/core/schemas.ts';
import { ReferenceClock } from '../src/lib/server/adapters/clock-reference.ts';
import { round, type TimeSources } from '../src/lib/server/time/discipline.ts';
import { buildRequest as roughRequest, decodeMessage, encodeMessage, verifyResponse } from '../src/lib/server/time/roughtime.ts';
import { agreement } from '../src/lib/server/time/select.ts';
import { buildRequest, parseReply, sampleOf } from '../src/lib/server/time/sntp.ts';
import { udpTransport } from '../src/lib/server/time/udp.ts';
import { fakeNtp, fakeRoughtime, type FakeNtp, type FakeRoughtime } from './helpers/time-servers.ts';
import { makeWorld } from './helpers/world.ts';
import { createHash, randomBytes } from 'node:crypto';

describe('SNTP (RFC 4330, RFC 5905 section 8)', () => {
	const reply = (patch: (b: Buffer) => void = () => undefined) => {
		const { packet, cookie } = buildRequest();
		const r = Buffer.alloc(48);
		r[0] = (0 << 6) | (4 << 3) | 4;
		r[1] = 2;
		packet.subarray(40, 48).copy(r, 24);
		r.writeUInt32BE(0xec00_0000, 32); // 2025-ish, era 0
		r.writeUInt32BE(0xec00_0000, 40);
		patch(r);
		return { r, cookie };
	};

	it('the request reveals nothing but a random cookie', () => {
		const { packet, cookie } = buildRequest();
		expect(packet.length).toBe(48);
		expect(packet[0]).toBe(0x23);
		expect(packet.subarray(1, 40).every((b) => b === 0)).toBe(true);
		expect(packet.subarray(40)).toEqual(cookie);
	});

	it('rejects a reply that does not echo our cookie, Kiss-o\'-Death, unsynchronised and wrong mode', () => {
		const ok = reply();
		expect(parseReply(ok.r, ok.cookie).stratum).toBe(2);
		const codes = (patch: (b: Buffer) => void) => {
			const x = reply(patch);
			try {
				parseReply(x.r, x.cookie);
				return 'accepted';
			} catch (e) {
				return (e as { code: string }).code;
			}
		};
		expect(codes((b) => b.fill(9, 24, 32))).toBe('origin');
		expect(codes((b) => (b[1] = 0))).toBe('kiss_of_death');
		expect(codes((b) => (b[0] = (3 << 6) | (4 << 3) | 4))).toBe('unsynchronised');
		expect(codes((b) => (b[0] = (4 << 3) | 3))).toBe('mode');
		expect(codes((b) => b.fill(0, 40, 48))).toBe('transmit');
	});

	it('reads the NTP era by the MSB rule (after 2036 the seconds wrap)', () => {
		const x = reply((b) => {
			b.writeUInt32BE(0x0000_1000, 32); // MSB 0: era 1, early 2036
			b.writeUInt32BE(0x0000_1000, 40);
		});
		expect(new Date(parseReply(x.r, x.cookie).transmit_ms).getUTCFullYear()).toBe(2036);
	});

	it('offset and delay: ((T2-T1)+(T3-T4))/2 and (T4-T1)-(T3-T2)', () => {
		const s = sampleOf(1000, 1100, { stratum: 1, root_delay_ms: 4, root_dispersion_ms: 1, receive_ms: 6040, transmit_ms: 6060 });
		expect(s.offset_ms).toBe(5000);
		expect(s.delay_ms).toBe(80);
		expect(s.bound_ms).toBe(40 + 2 + 1);
	});
});

describe('agreement of independent operators', () => {
	it('needs min operators; one operator never counts twice; a falseticker is outvoted', () => {
		const ok = [
			{ operator: 'a', low: -5, high: 5 },
			{ operator: 'b', low: -4, high: 6 },
			{ operator: 'c', low: -6, high: 4 }
		];
		expect(agreement(ok, 3)).toEqual({ low: -4, high: 4, operators: 3 });
		expect(agreement([...ok, { operator: 'd', low: 9_000, high: 9_010 }], 3)).toEqual({ low: -4, high: 4, operators: 3 });
		expect(agreement([ok[0], { ...ok[1], operator: 'a' }, ok[2]], 3)).toBeNull();
		expect(agreement([ok[0], ok[1], { operator: 'c', low: 100, high: 110 }], 3)).toBeNull();
	});
});

describe('Roughtime (draft-ietf-ntp-roughtime-19)', () => {
	it('encodes tags in ascending order and decodes them back', () => {
		const msg = encodeMessage([
			['NONC', Buffer.alloc(32, 1)],
			['VER', Buffer.alloc(4, 2)],
			['ZZZZ', Buffer.alloc(8)]
		]);
		expect([...decodeMessage(msg).keys()]).toEqual(['VER', 'NONC', 'ZZZZ']);
		expect(() => decodeMessage(Buffer.concat([msg.subarray(0, 4), Buffer.alloc(4, 0xff), msg.subarray(8)]))).toThrow();
	});

	it('a request is 1024 bytes and names the server by its key', () => {
		const key = randomBytes(32);
		const req = roughRequest(key, randomBytes(32));
		expect(req.length).toBe(1024);
		const m = decodeMessage(req.subarray(12));
		expect(m.get('SRV')).toEqual(createHash('sha512').update(Buffer.concat([Buffer.from([0xff]), key])).digest().subarray(0, 32));
		expect(m.get('TYPE')!.readUInt32LE(0)).toBe(0);
	});

	let rt: FakeRoughtime;
	beforeAll(async () => (rt = await fakeRoughtime()));
	afterAll(() => rt.close());

	async function ask(server: FakeRoughtime, key = server.publicKey) {
		const nonce = randomBytes(32);
		const request = roughRequest(Buffer.from(key, 'base64'), nonce);
		const { reply } = await udpTransport.exchange('127.0.0.1', server.port, request, 2000);
		return { reply, request, nonce };
	}

	it('verifies a genuine answer: signatures, nonce, Merkle path, delegation window', async () => {
		const { reply, request, nonce } = await ask(rt);
		const t = verifyResponse(reply, request, nonce, Buffer.from(rt.publicKey, 'base64'));
		expect(Math.abs(t.midpoint_ms - Date.now())).toBeLessThan(2000);
		expect(t.radius_ms).toBe(1000);
	});

	it('rejects another key, another nonce, another request, a forged delegation and a tampered time', async () => {
		const code = (f: () => unknown) => {
			try {
				f();
				return 'accepted';
			} catch (e) {
				return (e as { code: string }).code;
			}
		};
		const a = await ask(rt);
		const key = Buffer.from(rt.publicKey, 'base64');
		expect(code(() => verifyResponse(a.reply, a.request, a.nonce, randomBytes(32)))).toBe('signature');
		expect(code(() => verifyResponse(a.reply, a.request, randomBytes(32), key))).toBe('nonce');
		const otherRequest = Buffer.from(a.request);
		otherRequest[otherRequest.length - 1] ^= 1;
		expect(code(() => verifyResponse(a.reply, otherRequest, a.nonce, key))).toBe('merkle');
		rt.fault = 'forge';
		const f = await ask(rt);
		expect(code(() => verifyResponse(f.reply, f.request, f.nonce, key))).toBe('signature');
		rt.fault = 'tamper';
		const t = await ask(rt);
		expect(code(() => verifyResponse(t.reply, t.request, t.nonce, key))).toBe('signature');
		rt.fault = null;
	});
});

describe('reference clock round (local UDP servers)', () => {
	let ntp: FakeNtp[];
	let rough: FakeRoughtime[];
	beforeAll(async () => {
		ntp = await Promise.all([fakeNtp(), fakeNtp(), fakeNtp(), fakeNtp()]);
		rough = await Promise.all([fakeRoughtime(), fakeRoughtime()]);
	});
	afterAll(() => [...ntp, ...rough].forEach((s) => s.close()));

	const sources = (minRough = 2): TimeSources => ({
		ntp: ntp.map((s, i) => ({ host: '127.0.0.1', port: s.port, operator: `op${i}`, note: '' })),
		roughtime: rough.map((s, i) => ({ host: '127.0.0.1', port: s.port, operator: `rt${i}`, public_key: s.publicKey, version: '0x8000000c', source: 'https://example.org/keys' })),
		min_agreeing: 3,
		min_roughtime_agreeing: minRough,
		max_uncertainty_ms: 250
	});
	const reset = () => {
		for (const s of ntp) Object.assign(s, { offsetMs: 0, fault: null });
		for (const s of rough) Object.assign(s, { offsetMs: 0, fault: null });
	};

	it('agrees, confirms with Roughtime, and measures the offset of the reference', async () => {
		reset();
		for (const s of ntp) s.offsetMs = 40_000; // the "true" time is 40 s ahead of this host
		for (const s of rough) s.offsetMs = 40_000;
		const r = await round(sources(), udpTransport, 1000);
		expect(r).toMatchObject({ synced: true, reason: null, ntp_operators: 4, roughtime_operators: 2 });
		expect(r.uncertainty_ms!).toBeLessThan(50);
		for (const n of r.ntp) expect(Math.abs(n.system_offset_ms! + 40_000)).toBeLessThan(100);
	});

	it('outvotes one falseticker, survives one silent server, but not both at once', async () => {
		reset();
		ntp[0].offsetMs = 10_000;
		expect((await round(sources(), udpTransport, 500)).synced).toBe(true);
		reset();
		ntp[1].fault = 'silent';
		const r = await round(sources(), udpTransport, 500);
		expect(r.synced).toBe(true);
		expect(r.ntp.find((n) => n.operator === 'op1')!.error).toBe('timeout');
		ntp[0].offsetMs = 10_000; // now only two of four agree: below min_agreeing
		expect((await round(sources(), udpTransport, 500)).synced).toBe(false);
	});

	it('refuses when sources disagree, when too few answer, or when Roughtime contradicts', async () => {
		reset();
		ntp[0].offsetMs = 10_000;
		ntp[1].offsetMs = -10_000;
		expect((await round(sources(), udpTransport, 500)).reason).toBe('ntp_disagree');
		reset();
		ntp[0].fault = 'kod';
		ntp[1].fault = 'origin';
		expect((await round(sources(), udpTransport, 500)).reason).toBe('ntp_insufficient');
		reset();
		for (const s of rough) s.offsetMs = 60_000;
		expect((await round(sources(), udpTransport, 500)).reason).toBe('roughtime_disagree');
		reset();
		rough[0].fault = 'forge';
		expect((await round(sources(), udpTransport, 500)).reason).toBe('roughtime_insufficient');
		reset();
		expect((await round(sources(1), udpTransport, 500)).synced).toBe(true);
	});

	it('the worker thread keeps the time; the clock refuses after sources disagree', async () => {
		reset();
		for (const s of ntp) s.offsetMs = 7_000;
		for (const s of rough) s.offsetMs = 7_000;
		const clock = new ReferenceClock(sources(), { intervalSeconds: 64, timeoutMs: 500 });
		expect(clock.status().synced).toBe(false);
		clock.start();
		try {
			expect(await clock.whenSynced(10_000)).toBe(true);
			expect(Math.abs(clock.now() - (Date.now() + 7_000))).toBeLessThan(100);
			expect(Number.isInteger(clock.now())).toBe(true);
			expect(clock.info()).toMatchObject({ synced: true, reason: null, ntp_operators: 4, roughtime_operators: 2 });
			ntp[0].offsetMs = 30_000;
			ntp[1].offsetMs = -30_000;
			clock.check();
			await expect.poll(() => clock.status().synced, { timeout: 5_000 }).toBe(false);
			expect(clock.info().reason).toBe('ntp_disagree');
		} finally {
			clock.stop();
		}
	});
});

describe('stamping without a confirmed clock', () => {
	it('is refused with 503, and receipts record the clock they were issued with', async () => {
		const w = makeWorld();
		const receipt = await w.container.stamps.create(StampRequest.parse({ hash: 'ab'.repeat(32) }));
		expect(receipt.service.clock).toEqual({ uncertainty_ms: 5, ntp_operators: 3, roughtime_operators: 2 });
		expect(receipt.service.trust_document).toBe(w.container.registry.digest);
		w.clock.synced = false;
		await expect(w.container.stamps.create(StampRequest.parse({ hash: 'ab'.repeat(32) }))).rejects.toMatchObject({ status: 503 });
	});
});
