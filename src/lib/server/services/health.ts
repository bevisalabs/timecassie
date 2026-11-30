/**
 * Asks every usable authority for one token now and then, keeps the latest outcome in
 * memory and every outcome in the health history (time series). The latest outcome decides
 * the run-time availability (time shift, rate limited); the history feeds the statistics
 * page and restores the state after a restart.
 *
 * Each authority has its own schedule: its interval (core/policy.ts probeIntervalFor),
 * ±10 % jitter, and after refusals (HTTP 429, "not granted") a doubling backoff up to a
 * day, at least as long as Retry-After asks. First probes after a start are spread over
 * two minutes. Every request also counts against the authority's budget (budget.ts).
 */
import { randomBytes } from '#lib/core/bytes.ts';
import { isRefusal, jittered, nextProbeDelayMs, probeIntervalFor, timeShifted, tokenBounds } from '#lib/core/policy.ts';
import { TokenError } from '#lib/core/rfc3161.ts';
import type { Health } from '#lib/core/schemas.ts';
import type { Clock, HealthHistory, ProbeRecord, TimestampClient } from '../ports.ts';
import type { Registry } from './registry.ts';
import { TsaHttpError } from '../adapters/tsa-http.ts';
import { BudgetExhausted } from './budget.ts';

const PROBE_CONCURRENCY = 3;
const TICK_MS = 15_000;
const START_SPREAD_MS = 120_000;
/** When the budget is used up, look again after at most this long (the bucket refills). */
const BUDGET_RETRY_MS = 10 * 60_000;
const DAY_MS = 86_400_000;
const UNKNOWN: Health = {
	state: 'unknown',
	checked_ms: null,
	latency_ms: null,
	clock_offset_ms: null,
	since_ms: null,
	checks: 0,
	successes: 0,
	error: null,
	observed_algorithm: null,
	algorithm_mismatch: false,
	time_shift: false,
	next_check_ms: null
};
const NOT_CONTACTED: Health = { ...UNKNOWN, state: 'not_contacted' };

/** A short, stable code for a failed probe. Never text from the authority. */
export function errorCode(e: unknown): string {
	if (e instanceof TokenError) return `token_${e.code}`;
	if (e instanceof BudgetExhausted) return 'budget';
	if (e instanceof TsaHttpError) return `http_${e.status}`;
	const message = e instanceof Error ? e.message : String(e);
	const name = e instanceof Error ? e.name : '';
	if (name === 'TimeoutError' || name === 'AbortError' || /timeout|timed out/i.test(message)) return 'timeout';
	const status = /HTTP (\d{3})/.exec(message);
	if (status) return `http_${status[1]}`;
	if (/too large/.test(message)) return 'too_large';
	return 'network';
}

export interface HealthOptions {
	intervalMinutes: number;
	maxTimeShiftMs: number;
	retentionDays: number;
}

export class HealthMonitor {
	private readonly state = new Map<string, Health>();
	private timer: ReturnType<typeof setInterval> | null = null;
	/** Per authority: when it is due next, and how many refusals in a row it gave. */
	private readonly schedule = new Map<string, { next: number | null; refusals: number }>();
	/** First probe after a start, spread so the authorities are not all asked in one second. */
	private readonly startAt = new Map<string, number>();
	private running: Promise<void> | null = null;
	private lastPrune = 0;
	private readonly registry: Registry;
	private readonly client: TimestampClient;
	private readonly clock: Clock;
	private readonly history: HealthHistory;
	private readonly options: HealthOptions;

	constructor(registry: Registry, client: TimestampClient, clock: Clock, history: HealthHistory, options: HealthOptions) {
		this.registry = registry;
		this.client = client;
		this.clock = clock;
		this.history = history;
		this.options = options;
		this.restore();
	}

	get intervalMinutes(): number {
		return this.options.intervalMinutes;
	}

	get retentionDays(): number {
		return this.options.retentionDays;
	}

	/** The latest stored probe of every usable authority becomes its current state. */
	/** The probe interval of one authority (trust document, published limits, configuration). */
	private intervalOf(id: string): number {
		return probeIntervalFor(this.registry.authorities.get(id)!, this.options.intervalMinutes * 60_000);
	}

	/**
	 * The latest stored probe of every usable authority becomes its current state, and sets
	 * when it is due again: a refusal counts as one, so a restart never shortens a backoff.
	 */
	private restore(): void {
		for (const s of this.history.summaries()) {
			const authority = this.registry.authorities.get(s.latest.authority);
			if (!authority) continue;
			const refused = !s.latest.ok && isRefusal(s.latest.error);
			const refusals = refused ? 1 : 0;
			// Jittered like a live schedule, so authorities checked together drift apart.
			const next = s.latest.checked_ms + jittered(nextProbeDelayMs(this.intervalOf(authority.id), refusals));
			this.schedule.set(authority.id, { next, refusals });
			this.state.set(s.latest.authority, {
				state: s.latest.ok ? 'up' : refused ? 'rate_limited' : 'down',
				checked_ms: s.latest.checked_ms,
				latency_ms: s.latest.latency_ms,
				clock_offset_ms: s.latest.offset_ms,
				since_ms: s.since_ms,
				checks: s.checks,
				successes: s.successes,
				error: s.latest.error,
				observed_algorithm: s.latest.observed_algorithm,
				algorithm_mismatch: this.mismatch(s.latest.observed_algorithm, authority.algorithm),
				time_shift: s.latest.time_shift,
				next_check_ms: next
			});
		}
	}

	private mismatch(observed: string | null, declared: { signature: string; digest: string }): boolean {
		if (observed === null) return false;
		const [family, digest] = observed.split(' / ');
		return family !== declared.signature || digest !== declared.digest;
	}

	/** Background schedule: a tick every 15 s probes the authorities that are due. */
	start(): void {
		if (this.timer) return;
		const now = this.clock.now();
		// Never probed or already overdue: a random slot in the first two minutes, never all at once.
		for (const id of this.registry.authorities.keys()) {
			const planned = this.schedule.get(id);
			const slot = now + Math.floor(Math.random() * START_SPREAD_MS);
			if (planned?.next == null) this.startAt.set(id, slot);
			else if (planned.next <= now) planned.next = slot;
		}
		this.timer = setInterval(() => void this.tick(), TICK_MS);
		this.timer.unref();
		void this.tick();
	}

	stop(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
	}

	private tick(): Promise<void> {
		// Offsets are measured against the service clock: without a confirmed clock, wait.
		if (this.running || !this.clock.status().synced) return Promise.resolve();
		const now = this.clock.now();
		const due = [...this.registry.authorities.keys()].filter((id) => (this.schedule.get(id)?.next ?? this.startAt.get(id) ?? now) <= now);
		if (due.length === 0) return Promise.resolve();
		this.running = this.round(due).finally(() => (this.running = null));
		return this.running;
	}

	/** Proven too far off in the latest successful probe. Recovers with the next good probe. */
	isTimeShifted = (id: string): boolean => this.state.get(id)?.time_shift === true;

	/** Why an authority is left out of stamps right now, if it is. */
	pauseReason = (id: string): 'time_shift' | 'rate_limited' | null => {
		const h = this.state.get(id);
		if (h?.state === 'rate_limited') return 'rate_limited';
		return h?.time_shift === true ? 'time_shift' : null;
	};

	of(id: string): Health {
		if (!this.registry.authorities.has(id)) return NOT_CONTACTED;
		return this.state.get(id) ?? UNKNOWN;
	}

	/**
	 * One round over all authorities that are due (all with `force`); never-probed ones are
	 * due. Concurrent calls share the running round.
	 */
	probeAll(force = false): Promise<void> {
		if (!this.clock.status().synced) return Promise.resolve();
		const now = this.clock.now();
		const due = [...this.registry.authorities.keys()].filter((id) => {
			const next = this.schedule.get(id)?.next;
			return force || next == null || now >= next - 5_000;
		});
		this.running ??= this.round(due).finally(() => (this.running = null));
		return this.running;
	}

	/** A few at a time, so that verifying one answer does not distort the timing of another. */
	private async round(ids: string[]): Promise<void> {
		const now = this.clock.now();
		if (now - this.lastPrune >= DAY_MS) {
			this.history.prune(now - this.options.retentionDays * DAY_MS);
			this.lastPrune = now;
		}
		const queue = [...ids];
		const worker = async () => {
			for (let id = queue.shift(); id !== undefined; id = queue.shift()) await this.probe(id);
		};
		await Promise.all(Array.from({ length: PROBE_CONCURRENCY }, worker));
	}

	private async probe(id: string): Promise<void> {
		const authority = this.registry.authorities.get(id)!;
		const previous = this.of(id);
		const interval = this.intervalOf(id);
		const sent = this.clock.now();
		const u = this.clock.status().uncertainty_ms ?? 0;
		const before = this.schedule.get(id) ?? { next: null, refusals: 0 };
		this.startAt.delete(id);
		let record: ProbeRecord;
		let retryAfter: number | null = null;
		try {
			const stamped = await this.client.stamp(authority, randomBytes(32));
			const received = sent + stamped.latency_ms;
			// The token covers [earliest, latest] by its own clock and was signed between sent and
			// received by ours: the authority's clock minus ours lies in [earliest - received, latest - sent].
			const { earliest_ms, latest_ms } = tokenBounds(stamped.entry);
			const low = earliest_ms - received - u;
			const high = latest_ms - sent + u;
			record = {
				authority: id,
				checked_ms: sent,
				ok: true,
				latency_ms: stamped.latency_ms,
				offset_ms: Math.round((low + high) / 2),
				offset_low_ms: low,
				offset_high_ms: high,
				time_shift: timeShifted(stamped.entry, sent - u, received + u, this.options.maxTimeShiftMs),
				observed_algorithm: stamped.verified.algorithm,
				error: null
			};
		} catch (e) {
			if (e instanceof BudgetExhausted) {
				// Not a probe: nothing was sent. Look again when the budget has refilled a little.
				this.schedule.set(id, { next: sent + Math.min(interval, BUDGET_RETRY_MS), refusals: before.refusals });
				return;
			}
			if (e instanceof TsaHttpError) retryAfter = e.retryAfterMs;
			record = {
				authority: id,
				checked_ms: sent,
				ok: false,
				latency_ms: null,
				offset_ms: null,
				offset_low_ms: null,
				offset_high_ms: null,
				// A failed probe proves nothing about the clock: keep what the last good one showed.
				time_shift: previous.time_shift,
				observed_algorithm: null,
				error: errorCode(e)
			};
		}
		try {
			this.history.record(record);
		} catch (e) {
			console.error('health history: cannot record probe', e);
		}
		const refused = !record.ok && isRefusal(record.error);
		const refusals = refused ? before.refusals + 1 : 0;
		const next = sent + (refused ? nextProbeDelayMs(interval, refusals, retryAfter) : jittered(interval));
		this.schedule.set(id, { next, refusals });
		const state: Health['state'] = record.ok ? 'up' : refused ? 'rate_limited' : 'down';
		this.state.set(id, {
			state,
			checked_ms: record.checked_ms,
			latency_ms: record.latency_ms,
			clock_offset_ms: record.offset_ms,
			since_ms: previous.state === state ? previous.since_ms : record.checked_ms,
			checks: previous.checks + 1,
			successes: previous.successes + (record.ok ? 1 : 0),
			error: record.error,
			observed_algorithm: record.observed_algorithm ?? previous.observed_algorithm,
			algorithm_mismatch: record.ok ? this.mismatch(record.observed_algorithm, authority.algorithm) : previous.algorithm_mismatch,
			time_shift: record.time_shift,
			next_check_ms: next
		});
	}
}
