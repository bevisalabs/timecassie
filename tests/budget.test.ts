/** Probe intervals per authority, backoff after refusals, and request budgets. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isRefusal, jittered, nextProbeDelayMs, probeIntervalFor, requestBudgetOf } from '../src/lib/core/policy.ts';
import { StampRequest } from '../src/lib/core/schemas.ts';
import { retryAfterMs } from '../src/lib/server/adapters/tsa-http.ts';
import { BudgetedClient, BudgetExhausted, RequestBudget } from '../src/lib/server/services/budget.ts';
import { HASH, makeWorld, PERMITTED } from './helpers/world.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe('probe schedule rules', () => {
	it('backoff doubles after each refusal, honours Retry-After, stops at a day', () => {
		expect(nextProbeDelayMs(15 * MIN, 0)).toBe(15 * MIN);
		expect(nextProbeDelayMs(15 * MIN, 1)).toBe(30 * MIN);
		expect(nextProbeDelayMs(15 * MIN, 3)).toBe(120 * MIN);
		expect(nextProbeDelayMs(15 * MIN, 1, 5 * HOUR)).toBe(5 * HOUR);
		expect(nextProbeDelayMs(6 * HOUR, 5)).toBe(DAY);
		expect(nextProbeDelayMs(15 * MIN, 1, 3 * DAY)).toBe(DAY);
	});

	it('jitter stays within ±10 %', () => {
		expect(jittered(1000, 0)).toBe(900);
		expect(jittered(1000, 1)).toBe(1100);
		expect(jittered(1000, 0.5)).toBe(1000);
	});

	it('interval per authority: own setting, never below the published-limit rule', () => {
		expect(probeIntervalFor({ terms: PERMITTED }, 15 * MIN)).toBe(15 * MIN);
		expect(probeIntervalFor({ terms: PERMITTED, probe: { interval_minutes: 360 } }, 15 * MIN)).toBe(6 * HOUR);
		const limited = { ...PERMITTED, conditions: [{ code: 'rate_limit' as const, params: { count: 20, period: '1 day' } }] };
		// a quarter of 20 per day: one probe every 4.8 hours at most
		expect(probeIntervalFor({ terms: limited, probe: { interval_minutes: 60 } }, 15 * MIN)).toBe(Math.ceil((DAY * 4) / 20));
	});

	it('request budget: from the trust document, else the tightest published limit, else none', () => {
		expect(requestBudgetOf({ terms: PERMITTED })).toBeNull();
		expect(requestBudgetOf({ terms: PERMITTED, requests: { count: 48, period: '1 day' } })).toEqual({ count: 48, periodMs: DAY });
		const two = { ...PERMITTED, conditions: [{ code: 'rate_limit' as const, params: { count: 1, period: '1 s' } }, { code: 'rate_limit' as const, params: { count: 20, period: '20 min' } }] };
		expect(requestBudgetOf({ terms: two })).toEqual({ count: 20, periodMs: 20 * MIN });
	});

	it('refusals are 429 and "not granted"; Retry-After as seconds or HTTP date', () => {
		expect(isRefusal('http_429')).toBe(true);
		expect(isRefusal('token_not_granted')).toBe(true);
		expect(isRefusal('timeout')).toBe(false);
		expect(retryAfterMs('120', 0)).toBe(120_000);
		expect(retryAfterMs(new Date(10_000).toUTCString(), 0)).toBe(10_000);
		expect(retryAfterMs('soon', 0)).toBeNull();
		expect(retryAfterMs(null, 0)).toBeNull();
		expect(retryAfterMs('9999999', 0)).toBe(DAY);
	});
});

describe('health monitor with refusals', () => {
	afterEach(() => vi.restoreAllMocks());

	it('a refusing authority becomes rate limited, waits longer each time, and recovers', async () => {
		const w = makeWorld();
		const gamma = w.tsas.gamma;
		gamma.mode = 'rate-limited';
		await w.container.health.probeAll(true);
		const first = w.container.health.of('gamma');
		expect(first).toMatchObject({ state: 'rate_limited', error: 'http_429' });
		expect(first.next_check_ms! - first.checked_ms!).toBe(30 * MIN);

		// Not due yet: a normal round leaves it alone (no request reaches it).
		const before = gamma.requests;
		await w.container.health.probeAll();
		expect(gamma.requests).toBe(before);

		w.clock.offset += 31 * MIN;
		gamma.retryAfter = String(5 * 3600);
		await w.container.health.probeAll();
		const second = w.container.health.of('gamma');
		expect(second.next_check_ms! - second.checked_ms!).toBe(5 * HOUR); // Retry-After beats 60 min

		w.clock.offset += 5 * HOUR + MIN;
		gamma.mode = 'ok';
		await w.container.health.probeAll();
		const back = w.container.health.of('gamma');
		expect(back.state).toBe('up');
		expect(back.next_check_ms! - back.checked_ms!).toBeGreaterThanOrEqual(0.9 * 15 * MIN);
		expect(back.next_check_ms! - back.checked_ms!).toBeLessThanOrEqual(1.1 * 15 * MIN);
	});

	it('a rate-limited authority is left out of stamps and named when selected', async () => {
		const w = makeWorld();
		w.tsas.gamma.mode = 'rate-limited';
		await w.container.health.probeAll(true);
		const groupStamp = await w.container.stamps.create(StampRequest.parse({ hash: HASH, groups: ['all'], quorum: 2 }));
		expect([...groupStamp.request.authorities]).not.toContain('gamma');
		await expect(w.container.stamps.create(StampRequest.parse({ hash: HASH, servers: ['gamma'], quorum: 1 }))).rejects.toThrow(/rate limited/);
	});

	it('a restart keeps the backoff', async () => {
		const w = makeWorld();
		w.tsas.gamma.mode = 'rate-limited';
		await w.container.health.probeAll(true);
		const { HealthMonitor } = await import('../src/lib/server/services/health.ts');
		const restarted = new HealthMonitor(w.container.registry, { stamp: async () => Promise.reject(new Error('unused')) }, w.clock, w.container.history, { intervalMinutes: 15, maxTimeShiftMs: 3000, retentionDays: 90 });
		const h = restarted.of('gamma');
		expect(h.state).toBe('rate_limited');
		// doubled interval, with ±10 % jitter
		expect(h.next_check_ms! - h.checked_ms!).toBeGreaterThanOrEqual(0.9 * 30 * MIN);
		expect(h.next_check_ms! - h.checked_ms!).toBeLessThanOrEqual(1.1 * 30 * MIN);
	});

	it('overdue authorities after a restart are spread too', async () => {
		const w = makeWorld();
		await w.container.health.probeAll(true);
		w.clock.offset += 20 * MIN; // everything is overdue now
		vi.spyOn(Math, 'random').mockReturnValue(0.99);
		const before = Object.values(w.tsas).reduce((n, t) => n + t.requests, 0);
		w.container.health.start();
		await new Promise((r) => setTimeout(r, 50));
		w.container.health.stop();
		expect(Object.values(w.tsas).reduce((n, t) => n + t.requests, 0)).toBe(before);
		w.clock.offset = 0;
	});

	it('first probes after a start are spread, not fired at once', async () => {
		const w = makeWorld();
		vi.spyOn(Math, 'random').mockReturnValue(0.99);
		const before = Object.values(w.tsas).reduce((n, t) => n + t.requests, 0);
		w.container.health.start();
		await new Promise((r) => setTimeout(r, 50));
		w.container.health.stop();
		expect(Object.values(w.tsas).reduce((n, t) => n + t.requests, 0)).toBe(before);
	});
});

describe('request budget for probes and stamps together', () => {
	it('allows the budget, then refuses without sending, and refills over time', async () => {
		let now = 0;
		const clock = { now: () => now, status: () => ({ synced: true, uncertainty_ms: 0, ntp_operators: 3, roughtime_operators: 2 }) };
		const w = makeWorld();
		const authority = { ...w.container.registry.authorities.get('beta')!, requests: { count: 2, period: '1 h', note: '' } };
		const budget = new RequestBudget([authority], clock);
		let sent = 0;
		const client = new BudgetedClient({ stamp: async () => (sent++, Promise.reject(new Error('fake'))) }, budget);
		await expect(client.stamp(authority, new Uint8Array(32))).rejects.toThrow('fake');
		await expect(client.stamp(authority, new Uint8Array(32))).rejects.toThrow('fake');
		await expect(client.stamp(authority, new Uint8Array(32))).rejects.toBeInstanceOf(BudgetExhausted);
		expect(sent).toBe(2);
		now += 30 * MIN; // half the period refills one request
		expect(budget.available('beta')).toBe(1);
		expect(budget.available('alpha')).toBe(Infinity);
	});

	it('a per-second pacing rule leaves room for one stamp (two edges), refilled at the published rate', () => {
		let now = 0;
		const clock = { now: () => now, status: () => ({ synced: true, uncertainty_ms: 0, ntp_operators: 3, roughtime_operators: 2 }) };
		const w = makeWorld();
		const paced = { ...w.container.registry.authorities.get('beta')!, terms: { ...PERMITTED, conditions: [{ code: 'rate_limit' as const, params: { count: 1, period: '1 s' } }] } };
		const budget = new RequestBudget([paced], clock);
		expect(budget.available('beta')).toBe(2);
		expect(budget.take('beta') && budget.take('beta')).toBe(true);
		expect(budget.take('beta')).toBe(false);
		now += 1000;
		expect(budget.available('beta')).toBe(1);
	});

	it('stamps and probes respect the budget from the trust document', async () => {
		const w = makeWorld({}, { adjust: (doc) => (doc.authorities.find((a) => a.id === 'gamma')!.requests = { count: 2, period: '1 day', note: 'test' }) });
		await w.container.health.probeAll(true); // gamma: one request used, one left
		expect(w.container.health.of('gamma').state).toBe('up');
		// A stamp needs two requests: gamma is left out of the selection.
		const r = await w.container.stamps.create(StampRequest.parse({ hash: HASH, groups: ['all'], quorum: 2 }));
		expect([...r.request.authorities]).not.toContain('gamma');
		await expect(w.container.stamps.create(StampRequest.parse({ hash: HASH, servers: ['gamma'], quorum: 1 }))).rejects.toThrow(/budget/);
		// The second probe uses the last request; the third is not sent and not recorded.
		w.clock.offset += 20 * MIN; // beyond 15 min + 10 % jitter
		await w.container.health.probeAll();
		const sent = w.tsas.gamma.requests;
		w.clock.offset += 20 * MIN; // beyond 15 min + 10 % jitter
		await w.container.health.probeAll();
		expect(w.tsas.gamma.requests).toBe(sent);
		expect(w.container.health.of('gamma').checks).toBe(2);
	});
});
