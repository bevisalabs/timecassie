/** Terms-driven availability, deployment modes, algorithm groups, and the real registry file. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { pemToDer } from '../src/lib/core/bytes.ts';
import { TokenError, verifyToken } from '../src/lib/core/rfc3161.ts';
import { StampRequest, type Terms } from '../src/lib/core/schemas.ts';
import { loadRegistry } from '../src/lib/server/services/registry.ts';
import { HASH, makeWorld } from './helpers/world.ts';

const request = (extra: Record<string, unknown> = {}) => StampRequest.parse({ hash: HASH, ...extra });

describe('availability from terms (public deployment)', () => {
	const w = makeWorld();
	const r = w.container.registry;

	it('lists blocked authorities but never makes them selectable', () => {
		expect([...r.listed.keys()]).toEqual(expect.arrayContaining(['epsilon', 'zeta']));
		expect(r.authorities.has('epsilon')).toBe(false);
		expect(r.authorities.has('zeta')).toBe(false);
		expect(r.groups.get('unavailable:terms')).toMatchObject({ members: ['epsilon'], selectable: false });
		expect(r.groups.get('unavailable:weak-algorithm')).toMatchObject({ members: ['zeta'], selectable: false });
		expect(r.groups.get('all')!.members).not.toContain('epsilon');
	});

	it('keeps conditioned authorities selectable but out of the default group', () => {
		expect(r.authorities.has('eta')).toBe(true);
		expect(r.groups.get('default')!.members).toEqual(['alpha', 'alpha2', 'beta', 'gamma']);
		expect(r.groups.get('terms:conditioned')!.members).toEqual(['eta']);
	});

	it('rejects a selection of blocked authorities or blocked groups with the reason', async () => {
		await expect(w.container.stamps.create(request({ servers: ['epsilon'], quorum: 1 }))).rejects.toMatchObject({ status: 422, message: expect.stringContaining('terms and conditions') });
		await expect(w.container.stamps.create(request({ servers: ['zeta'], quorum: 1 }))).rejects.toMatchObject({ status: 422, message: expect.stringContaining('weak hashing algorithm') });
		await expect(w.container.stamps.create(request({ groups: ['unavailable:terms'], quorum: 1 }))).rejects.toMatchObject({ status: 422 });
	});

	it('never contacts blocked authorities: not for stamps, not for health probes', async () => {
		await w.container.stamps.create(request({ groups: ['all'] }));
		await w.container.health.probeAll();
		expect(w.tsas.epsilon.requests).toBe(0);
		expect(w.tsas.zeta.requests).toBe(0);
		expect(w.tsas.eta.requests).toBeGreaterThan(0);
		expect(w.container.health.of('epsilon').state).toBe('not_contacted');
	});

	it('still verifies tokens of blocked authorities in old receipts', () => {
		expect(r.trustList().has('epsilon')).toBe(true);
	});

	it('groups by algorithm and digest', () => {
		expect(r.groups.get('alg:ecdsa')!.members).toEqual(['alpha', 'alpha2', 'beta', 'delta', 'eta', 'gamma']);
		expect(r.groups.get('digest:sha256')!.selectable).toBe(true);
	});
});

describe('dedicated deployment', () => {
	it('uses the dedicated verdict', async () => {
		const w = makeWorld({ deploymentMode: 'dedicated' });
		expect(w.container.registry.authorities.has('epsilon')).toBe(true);
		expect(w.container.registry.groups.get('default')!.members).toContain('epsilon');
		expect(w.container.registry.authorities.has('zeta')).toBe(false); // technical blocks apply in every mode
		const receipt = await w.container.stamps.create(request({ servers: ['epsilon', 'beta'] }));
		expect(receipt.post.map((p) => p.authority)).toEqual(['beta', 'epsilon']);
	});
});

describe('SHA-1 signed tokens (NIST SP 800-131A Rev. 2)', () => {
	// A real token from timestamp.apple.com/ts01, retrieved 2026-11-26, which signs with SHA-1.
	// (openssl ts refuses to sign with SHA-1, so the fake TSA cannot produce one.)
	const fixture = (name: string) => new Uint8Array(readFileSync(`tests/fixtures/sha1/${name}`));

	it('are rejected before anything else is trusted', async () => {
		const p = verifyToken({ token: fixture('apple.tsr'), data: fixture('data.bin'), anchors: pemToDer(readFileSync('tests/fixtures/sha1/apple.pem', 'utf8')) });
		await expect(p).rejects.toBeInstanceOf(TokenError);
		await expect(p).rejects.toMatchObject({ code: 'weak_algorithm' });
	});
});

describe('config/authorities.json', () => {
	it('loads in both modes, every anchor parses, every reviewed entry has sources', () => {
		for (const mode of ['public', 'dedicated'] as const) {
			const r = loadRegistry('config', mode);
			expect(r.authorities.size).toBeGreaterThan(0);
			for (const a of r.listed.values()) {
				if (a.terms.status === 'reviewed') expect(a.terms.sources.length, a.id).toBeGreaterThan(0);
				if (a.trust_anchors.some((t) => t.source === 'first-use')) expect(a.quality, a.id).toBe('unknown');
			}
		}
	});

	it('has no SHA-1 authority usable', () => {
		const r = loadRegistry('config', 'dedicated');
		for (const a of r.authorities.values()) expect(a.algorithm.digest, a.id).not.toBe('SHA-1');
	});
});

describe('health probes respect published rate limits', () => {
	it('stretches the interval to a quarter of the allowance', async () => {
		const { probeIntervalMs } = await import('../src/lib/core/policy.ts');
		const base: Omit<Terms, 'conditions'> = { status: 'reviewed', public: 'conditioned', dedicated: 'conditioned', summary: null, contact: null, reviewed: null, sources: [], archive: null };
		const fifteen = 15 * 60_000;
		expect(probeIntervalMs({ ...base, conditions: [] }, fifteen)).toBe(fifteen);
		expect(probeIntervalMs({ ...base, conditions: [{ code: 'rate_limit', params: { count: 20, period: '20 min' } }] }, fifteen)).toBe(fifteen);
		expect(probeIntervalMs({ ...base, conditions: [{ code: 'rate_limit', params: { count: 20, period: '1 day' } }] }, fifteen)).toBe(4.8 * 3_600_000);
	});

	it('skips a rate-limited authority until its interval has passed', async () => {
		const w = makeWorld();
		await w.container.health.probeAll();
		const before = w.tsas.eta.requests;
		await w.container.health.probeAll();
		expect(w.tsas.beta.requests).toBeGreaterThan(0);
		// eta allows 20 per 20 min: interval 4 min < 15 min, so the second round (same minute) skips everyone
		expect(w.tsas.eta.requests).toBe(before);
	});
});

describe('time shift (MAX_TIME_SHIFT_SECONDS, default 3)', () => {
	it('counts only proven shift, never latency, resolution or stated accuracy', async () => {
		const { timeShifted } = await import('../src/lib/core/policy.ts');
		const tok = (time_ms: number, resolution_ms = 1000, accuracy_ms: number | null = null) => ({ time_ms, resolution_ms, accuracy_ms });
		const sent = 1_000_000;
		expect(timeShifted(tok(sent), sent, sent + 2_000, 3_000)).toBe(false); // slow answer, correct clock
		expect(timeShifted(tok(sent - 1_000), sent, sent + 100, 3_000)).toBe(false); // rounded down one second
		expect(timeShifted(tok(sent + 3_000), sent, sent + 100, 3_000)).toBe(false); // at the limit
		expect(timeShifted(tok(sent + 3_200), sent, sent + 100, 3_000)).toBe(true); // ahead
		expect(timeShifted(tok(sent - 4_100), sent, sent + 100, 3_000)).toBe(true); // behind
		expect(timeShifted(tok(sent - 3_500), sent, sent + 100, 3_000)).toBe(false); // could be rounding plus 2.5 s
		expect(timeShifted(tok(sent + 3_200, 1000, 500), sent, sent + 100, 3_000)).toBe(false); // within its stated accuracy
		expect(timeShifted(tok(sent - 3_002, 1, null), sent, sent + 1, 3_000)).toBe(true); // millisecond token, 3.002 s behind
	});

	it('bounds a token by its resolution and stated accuracy', async () => {
		const { tokenBounds } = await import('../src/lib/core/policy.ts');
		expect(tokenBounds({ time_ms: 831_000, resolution_ms: 1000, accuracy_ms: null })).toEqual({ earliest_ms: 831_000, latest_ms: 831_999 });
		expect(tokenBounds({ time_ms: 831_000, resolution_ms: 1000, accuracy_ms: 1000 })).toEqual({ earliest_ms: 830_000, latest_ms: 832_999 });
		expect(tokenBounds({ time_ms: 831_625, resolution_ms: 1, accuracy_ms: 0 })).toEqual({ earliest_ms: 831_625, latest_ms: 831_625 });
	});

	it('makes a shifted authority unavailable for stamps until a probe is back in range', async () => {
		const w = makeWorld();
		w.clock.offset = 10_000; // our view: every authority is 10 s behind
		await w.container.health.probeAll(true);
		expect(w.container.health.of('beta').time_shift).toBe(true);
		await expect(w.container.stamps.create(request({ servers: ['beta'], quorum: 1 }))).rejects.toMatchObject({ status: 422, message: expect.stringContaining('time shift') });
		await expect(w.container.stamps.create(request())).rejects.toMatchObject({ status: 422 });

		w.clock.offset = 0;
		await w.container.health.probeAll(true);
		expect(w.container.health.of('beta').time_shift).toBe(false);
		const receipt = await w.container.stamps.create(request({ servers: ['beta'], quorum: 1 }));
		expect(receipt.post.map((p) => p.authority)).toEqual(['beta']);
	});

	it('drops single answers that prove too much shift', async () => {
		const w = makeWorld();
		w.clock.offset = 10_000; // no probe data yet: the answers themselves are checked
		await expect(w.container.stamps.create(request({ servers: ['beta', 'gamma'], quorum: 1 }))).rejects.toMatchObject({ status: 503 });
	});
});
