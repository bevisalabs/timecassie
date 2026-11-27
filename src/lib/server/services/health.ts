/**
 * Periodically asks every usable authority for one token, keeps the latest outcome in
 * memory and every outcome in the health history (time series). The latest outcome decides
 * the run-time availability (time shift); the history feeds the statistics page and
 * restores the state after a restart.
 */
import { randomBytes } from '#lib/core/bytes.ts';
import { probeIntervalMs, timeShifted, tokenBounds } from '#lib/core/policy.ts';
import { TokenError } from '#lib/core/rfc3161.ts';
import type { Health } from '#lib/core/schemas.ts';
import type { Clock, HealthHistory, ProbeRecord, TimestampClient } from '../ports.ts';
import type { Registry } from './registry.ts';

const PROBE_CONCURRENCY = 3;
const CLOCK_RETRY_MS = 5_000;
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
	time_shift: false
};
const NOT_CONTACTED: Health = { ...UNKNOWN, state: 'not_contacted' };

/** A short, stable code for a failed probe. Never text from the authority. */
export function errorCode(e: unknown): string {
	if (e instanceof TokenError) return `token_${e.code}`;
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
	private retry: ReturnType<typeof setTimeout> | null = null;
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
	private restore(): void {
		for (const s of this.history.summaries()) {
			const authority = this.registry.authorities.get(s.latest.authority);
			if (!authority) continue;
			this.state.set(s.latest.authority, {
				state: s.latest.ok ? 'up' : 'down',
				checked_ms: s.latest.checked_ms,
				latency_ms: s.latest.latency_ms,
				clock_offset_ms: s.latest.offset_ms,
				since_ms: s.since_ms,
				checks: s.checks,
				successes: s.successes,
				error: s.latest.error,
				observed_algorithm: s.latest.observed_algorithm,
				algorithm_mismatch: this.mismatch(s.latest.observed_algorithm, authority.algorithm),
				time_shift: s.latest.time_shift
			});
		}
	}

	private mismatch(observed: string | null, declared: { signature: string; digest: string }): boolean {
		if (observed === null) return false;
		const [family, digest] = observed.split(' / ');
		return family !== declared.signature || digest !== declared.digest;
	}

	start(): void {
		if (this.timer) return;
		this.timer = setInterval(() => void this.probeAll(), this.options.intervalMinutes * 60_000);
		this.timer.unref();
		void this.probeAll();
	}

	stop(): void {
		if (this.timer) clearInterval(this.timer);
		if (this.retry) clearTimeout(this.retry);
		this.timer = this.retry = null;
	}

	/** Proven too far off in the latest successful probe. Recovers with the next good probe. */
	isTimeShifted = (id: string): boolean => this.state.get(id)?.time_shift === true;

	of(id: string): Health {
		if (!this.registry.authorities.has(id)) return NOT_CONTACTED;
		return this.state.get(id) ?? UNKNOWN;
	}

	/** One round over all authorities that are due (all with `force`). Concurrent calls share the running round. */
	probeAll(force = false): Promise<void> {
		// Offsets are measured against the service clock: without a confirmed clock, wait.
		if (!this.clock.status().synced) {
			if (this.timer && !this.retry) {
				this.retry = setTimeout(() => {
					this.retry = null;
					void this.probeAll(force);
				}, CLOCK_RETRY_MS);
				this.retry.unref();
			}
			return Promise.resolve();
		}
		this.running ??= this.round(force).finally(() => (this.running = null));
		return this.running;
	}

	/** A few at a time, so that verifying one answer does not distort the timing of another. */
	private async round(force: boolean): Promise<void> {
		const now = this.clock.now();
		if (now - this.lastPrune >= DAY_MS) {
			this.history.prune(now - this.options.retentionDays * DAY_MS);
			this.lastPrune = now;
		}
		// Authorities with a published rate limit are probed less often (core/policy.ts probeIntervalMs).
		const queue = [...this.registry.authorities.values()]
			.filter((a) => {
				const last = this.state.get(a.id)?.checked_ms;
				return force || last == null || now - last >= probeIntervalMs(a.terms, this.options.intervalMinutes * 60_000) - 5_000;
			})
			.map((a) => a.id);
		const worker = async () => {
			for (let id = queue.shift(); id !== undefined; id = queue.shift()) await this.probe(id);
		};
		await Promise.all(Array.from({ length: PROBE_CONCURRENCY }, worker));
	}

	private async probe(id: string): Promise<void> {
		const authority = this.registry.authorities.get(id)!;
		const previous = this.of(id);
		const sent = this.clock.now();
		const u = this.clock.status().uncertainty_ms ?? 0;
		let record: ProbeRecord;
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
		const up = record.ok;
		this.state.set(id, {
			state: up ? 'up' : 'down',
			checked_ms: record.checked_ms,
			latency_ms: record.latency_ms,
			clock_offset_ms: record.offset_ms,
			since_ms: previous.state === (up ? 'up' : 'down') ? previous.since_ms : record.checked_ms,
			checks: previous.checks + 1,
			successes: previous.successes + (up ? 1 : 0),
			error: record.error,
			observed_algorithm: record.observed_algorithm ?? previous.observed_algorithm,
			algorithm_mismatch: up ? this.mismatch(record.observed_algorithm, authority.algorithm) : previous.algorithm_mismatch,
			time_shift: record.time_shift
		});
	}
}
