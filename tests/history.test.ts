/** Health history: storage, aggregation, retention, restore after restart, API. */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TokenError } from '../src/lib/core/rfc3161.ts';
import { HistoryResponse } from '../src/lib/core/schemas.ts';
import { SqliteHealthHistory } from '../src/lib/server/adapters/history-sqlite.ts';
import { setContainer } from '../src/lib/server/container.ts';
import type { ProbeRecord } from '../src/lib/server/ports.ts';
import { HealthMonitor, errorCode } from '../src/lib/server/services/health.ts';
import { GET as getHistory } from '../src/routes/api/v1/authorities/[id]/history/+server.ts';
import { makeWorld, type World } from './helpers/world.ts';

const H = 3_600_000;
const probe = (checked_ms: number, extra: Partial<ProbeRecord> = {}): ProbeRecord => ({
	authority: 'a',
	checked_ms,
	ok: true,
	latency_ms: 100,
	offset_ms: -200,
	offset_low_ms: -700,
	offset_high_ms: 300,
	time_shift: false,
	observed_algorithm: 'RSA / SHA-256',
	error: null,
	...extra
});

describe('SQLite health history', () => {
	it('aggregates per bucket and leaves empty buckets out', () => {
		const h = new SqliteHealthHistory(':memory:');
		h.record(probe(0));
		h.record(probe(10 * 60_000, { latency_ms: 300, offset_ms: 400, offset_low_ms: -100, offset_high_ms: 900 }));
		h.record(probe(20 * 60_000, { ok: false, latency_ms: null, offset_ms: null, offset_low_ms: null, offset_high_ms: null, error: 'timeout' }));
		h.record(probe(3 * H, { time_shift: true }));
		h.record(probe(30 * 60_000, { authority: 'b' }));
		const buckets = h.buckets('a', 0, 4 * H, H);
		expect(buckets).toEqual([
			{ start_ms: 0, checks: 3, successes: 2, latency: { min: 100, avg: 200, max: 300 }, offset: { min: -200, avg: 100, max: 400, low: -700, high: 900 }, time_shifts: 0 },
			{ start_ms: 3 * H, checks: 1, successes: 1, latency: { min: 100, avg: 100, max: 100 }, offset: { min: -200, avg: -200, max: -200, low: -700, high: 300 }, time_shifts: 1 }
		]);
		expect(h.buckets('a', H, 2 * H, H)).toEqual([]);
		expect(h.failures('a', 0, 5)).toEqual([{ checked_ms: 20 * 60_000, error: 'timeout' }]);
	});

	it('summarises the latest state and when it began', () => {
		const h = new SqliteHealthHistory(':memory:');
		h.record(probe(1));
		h.record(probe(2, { ok: false, error: 'network' }));
		h.record(probe(3));
		h.record(probe(4));
		const [s] = h.summaries();
		expect(s).toMatchObject({ checks: 4, successes: 3, since_ms: 3, latest: { checked_ms: 4, ok: true } });
	});

	it('deletes probes older than the retention', () => {
		const h = new SqliteHealthHistory(':memory:');
		for (let i = 0; i < 10; i++) h.record(probe(i * H));
		expect(h.prune(5 * H)).toBe(5);
		expect(h.buckets('a', 0, 10 * H, H).map((b) => b.start_ms)).toEqual([5, 6, 7, 8, 9].map((i) => i * H));
	});

	it('survives closing and reopening the file', () => {
		const path = join(mkdtempSync(join(tmpdir(), 'timecassie-history-')), 'health.sqlite');
		const first = new SqliteHealthHistory(path);
		first.record(probe(42));
		first.close();
		const second = new SqliteHealthHistory(path);
		expect(second.summaries()[0].latest).toEqual(probe(42));
		second.close();
	});

	it('refuses a database written by a newer schema', async () => {
		const path = join(mkdtempSync(join(tmpdir(), 'timecassie-history-')), 'health.sqlite');
		const { DatabaseSync } = await import('node:sqlite');
		const db = new DatabaseSync(path);
		db.exec('PRAGMA user_version = 99');
		db.close();
		expect(() => new SqliteHealthHistory(path)).toThrow(/newer/);
	});
});

describe('health monitor and history', () => {
	it('records every probe and restores the state after a restart', async () => {
		const w = makeWorld();
		w.tsas.gamma.mode = 'down';
		await w.container.health.probeAll(true);
		const before = { beta: w.container.health.of('beta'), gamma: w.container.health.of('gamma') };
		expect(before.gamma).toMatchObject({ state: 'down', error: 'network' });

		const restarted = new HealthMonitor(w.container.registry, { stamp: async () => Promise.reject(new Error('unused')) }, { now: () => Date.now(), status: w.clock.status }, w.container.history, {
			intervalMinutes: 15,
			maxTimeShiftMs: 3000,
			retentionDays: 90
		});
		// Everything but the due time comes back as it was; the due time is one interval
		// (±10 % jitter) after the last check.
		expect({ ...restarted.of('beta'), next_check_ms: null }).toEqual({ ...before.beta, next_check_ms: null });
		const due = restarted.of('beta').next_check_ms! - before.beta.checked_ms!;
		expect(due).toBeGreaterThanOrEqual(0.9 * 15 * 60_000);
		expect(due).toBeLessThanOrEqual(1.1 * 15 * 60_000);
		expect(restarted.of('gamma')).toMatchObject({ state: 'down', error: 'network', checks: 1, successes: 0 });
		expect(restarted.of('epsilon').state).toBe('not_contacted');
	});

	it('stores the proven offset range around the estimate', async () => {
		const w = makeWorld();
		await w.container.health.probeAll(true);
		const [bucket] = w.container.history.buckets('beta', Date.now() - H, Date.now() + H, 2 * H);
		expect(bucket.offset!.low).toBeLessThanOrEqual(bucket.offset!.avg);
		expect(bucket.offset!.high).toBeGreaterThanOrEqual(bucket.offset!.avg);
		// whole-second tokens stating ±1 s: 1 s resolution + 2 × 1 s accuracy + latency
		expect(bucket.offset!.high - bucket.offset!.low).toBeGreaterThanOrEqual(2999);
		expect(bucket.offset!.high - bucket.offset!.low).toBeLessThan(4000);
	});

	it('classifies failures into codes, never keeping foreign text', () => {
		expect(errorCode(new TokenError('signature', 'x'))).toBe('token_signature');
		expect(errorCode(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }))).toBe('timeout');
		expect(errorCode(new Error('alpha: HTTP 503'))).toBe('http_503');
		expect(errorCode(new Error('<script>evil</script> from a server'))).toBe('network');
	});
});

describe('GET /api/v1/authorities/{id}/history', () => {
	let w: World;
	type Handler = (event: never) => Response | Promise<Response>;
	const call = async (path: string, id: string) => {
		const url = new URL(`http://localhost${path}`);
		const response = await (getHistory as Handler)({ request: new Request(url), url, params: { id }, getClientAddress: () => '192.0.2.1' } as never);
		return { status: response.status, json: await response.json() };
	};
	beforeAll(async () => {
		w = makeWorld();
		setContainer(w.container);
		await w.container.health.probeAll(true);
	});
	afterAll(() => setContainer(null));

	it.each(['24h', '7d', '30d', '90d'])('returns the %s range in the documented shape', async (range) => {
		const r = await call(`/api/v1/authorities/beta/history?range=${range}`, 'beta');
		expect(r.status).toBe(200);
		const body = HistoryResponse.parse(r.json);
		expect(body.buckets.length).toBe(1);
		expect(body.to_ms - body.from_ms).toBe({ '24h': 1, '7d': 7, '30d': 30, '90d': 90 }[range]! * 86_400_000);
		expect(body.max_time_shift_ms).toBe(3000);
	});

	it('defaults to 24h, has no history for authorities never contacted, rejects bad input', async () => {
		expect((await call('/api/v1/authorities/beta/history', 'beta')).json.range).toBe('24h');
		expect((await call('/api/v1/authorities/epsilon/history', 'epsilon')).json.buckets).toEqual([]);
		expect((await call('/api/v1/authorities/nobody/history', 'nobody')).status).toBe(404);
		expect((await call('/api/v1/authorities/beta/history?range=1y', 'beta')).status).toBe(400);
		expect((await call('/api/v1/authorities/beta/history?from=0', 'beta')).status).toBe(400);
	});
});
