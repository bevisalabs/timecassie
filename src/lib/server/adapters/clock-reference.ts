/**
 * The service's clock: monotonic time plus the offset the clock thread measured (SNTP,
 * agreed by independent operators, confirmed by Roughtime). A jump of the host's system
 * clock does not move it. `status().synced` is false until a round succeeded, after sources
 * disagreed, or when the uncertainty grew past the limit; stamping then refuses (fail closed).
 */
import { Worker } from 'node:worker_threads';
import type { ClockInfo } from '#lib/core/schemas.ts';
import type { Clock, ClockStatus } from '../ports.ts';
import { monotonicMs, type ClockReason, type RoundResult, type TimeSources } from '../time/discipline.ts';

/** Frequency tolerance assumed for the monotonic clock between rounds (crystal, not disciplined). */
const DRIFT_PPM = 100;
const RESTART_MS = 30_000;

export interface ReferenceClockOptions {
	intervalSeconds: number;
	timeoutMs: number;
}

export class ReferenceClock implements Clock {
	private readonly sources: TimeSources;
	private readonly options: ReferenceClockOptions;
	private worker: Worker | null = null;
	private stopped = false;
	/** The last estimate that was confirmed. */
	private estimate: { offset_ms: number; uncertainty_ms: number; measured_mono_ms: number; ntp_operators: number; roughtime_operators: number } | null = null;
	private revoked: ClockReason | null = null;
	private last: RoundResult | null = null;
	private lastRoundMs: number | null = null;
	private waiters: (() => void)[] = [];

	constructor(sources: TimeSources, options: ReferenceClockOptions) {
		this.sources = sources;
		this.options = options;
	}

	start(): void {
		if (this.worker || this.stopped) return;
		const worker = new Worker(new URL('../time/clock.worker.ts', import.meta.url), {
			workerData: { sources: this.sources, intervalMs: this.options.intervalSeconds * 1000, timeoutMs: this.options.timeoutMs }
		});
		worker.unref();
		worker.on('message', (m: { type: string; result?: RoundResult; message?: string }) => {
			if (m.type === 'round' && m.result) this.accept(m.result);
			if (m.type === 'error') console.error('reference clock: round failed:', m.message);
		});
		worker.on('error', (e) => console.error('reference clock: worker error', e));
		worker.on('exit', () => {
			this.worker = null;
			if (!this.stopped) setTimeout(() => this.start(), RESTART_MS).unref();
		});
		this.worker = worker;
	}

	stop(): void {
		this.stopped = true;
		void this.worker?.terminate();
		this.worker = null;
	}

	/** Ask for a round now (for example after start-up problems). */
	check(): void {
		this.worker?.postMessage({ type: 'check' });
	}

	/** Resolves when the clock is synced, or false after `timeoutMs`. */
	whenSynced(timeoutMs: number): Promise<boolean> {
		if (this.status().synced) return Promise.resolve(true);
		return new Promise((resolve) => {
			const timer = setTimeout(() => resolve(false), timeoutMs);
			this.waiters.push(() => {
				clearTimeout(timer);
				resolve(true);
			});
		});
	}

	private accept(r: RoundResult): void {
		this.last = r;
		this.log(r);
		this.lastRoundMs = monotonicMs();
		if (r.synced && r.offset_ms !== null && r.uncertainty_ms !== null) {
			this.estimate = { offset_ms: r.offset_ms, uncertainty_ms: r.uncertainty_ms, measured_mono_ms: r.measured_mono_ms, ntp_operators: r.ntp_operators, roughtime_operators: r.roughtime_operators };
			this.revoked = null;
			if (this.waiters.length) for (const w of this.waiters.splice(0)) w();
		} else if (r.reason === 'ntp_disagree' || r.reason === 'roughtime_disagree' || r.reason === 'uncertainty') {
			// Sources contradict the estimate or each other: stop trusting it at once.
			this.revoked = r.reason;
		}
		// Unreachable sources keep the last estimate; its uncertainty grows with time (status()).
	}

	/** Whole Unix milliseconds, truncated (receipts and timestamps carry integers). */
	/** One line per round. The host clock's offset is reported here only: it is never used. */
	private log(r: RoundResult): void {
		const hosts = r.ntp.filter((n) => n.system_offset_ms !== null).map((n) => n.system_offset_ms!);
		const host = hosts.length ? hosts.sort((a, b) => a - b)[Math.floor(hosts.length / 2)] : null;
		const state = r.synced ? 'confirmed' : `NOT confirmed (${r.reason})`;
		const u = r.uncertainty_ms === null ? '' : ` ±${Math.ceil(r.uncertainty_ms)} ms,`;
		console.log(`reference clock: ${state},${u} ${r.ntp_operators} NTP / ${r.roughtime_operators} Roughtime operators agree; host clock ${host === null ? 'unknown' : `${host > 0 ? '+' : ''}${host} ms`} (not used)`);
	}

	now(): number {
		return this.estimate ? Math.floor(monotonicMs() + this.estimate.offset_ms) : Date.now();
	}

	private uncertaintyNow(): number | null {
		if (!this.estimate) return null;
		return this.estimate.uncertainty_ms + ((monotonicMs() - this.estimate.measured_mono_ms) * DRIFT_PPM) / 1e6;
	}

	status(): ClockStatus {
		const u = this.uncertaintyNow();
		return {
			synced: this.estimate !== null && this.revoked === null && u !== null && u <= this.sources.max_uncertainty_ms,
			uncertainty_ms: u === null ? null : Math.ceil(u),
			ntp_operators: this.estimate?.ntp_operators ?? 0,
			roughtime_operators: this.estimate?.roughtime_operators ?? 0
		};
	}

	/** Public description for GET /api/v1/service. */
	info(): ClockInfo {
		const s = this.status();
		const last = this.last;
		const reason = !s.synced ? (this.revoked ?? last?.reason ?? (this.estimate ? 'uncertainty' : 'pending')) : null;
		return {
			...s,
			reason,
			max_uncertainty_ms: this.sources.max_uncertainty_ms,
			min_agreeing: this.sources.min_agreeing,
			min_roughtime_agreeing: this.sources.min_roughtime_agreeing,
			interval_seconds: this.options.intervalSeconds,
			checked_ms: this.lastRoundMs === null ? null : Math.round(this.now() - (monotonicMs() - this.lastRoundMs)),
			// The host clock's offset is not part of the published status: it is not a reference.
			ntp: (last?.ntp ?? []).map(({ system_offset_ms: _host, ...n }) => n),
			roughtime: last?.roughtime ?? []
		};
	}
}
