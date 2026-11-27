/**
 * Batched mode: requests wait in a queue and are attested together at fixed seconds of
 * each minute. The requester gets a ticket and fetches the receipt after the batch closed.
 */
import { randomBytes, toHex } from '#lib/core/bytes.ts';
import type { Clock, TicketStore } from '../ports.ts';
import { StampError, type Prepared, type StampService } from './stamp.ts';

const HOUR_MS = 3_600_000;

/** The next moment strictly after `nowMs` whose second of the minute is in `seconds`, at .000. */
export function nextClose(nowMs: number, seconds: number[]): number {
	const minute = Math.floor(nowMs / 60_000) * 60_000;
	for (const offset of [0, 60_000]) {
		for (const s of seconds) {
			const at = minute + offset + s * 1000;
			if (at > nowMs) return at;
		}
	}
	throw new Error('no batch second configured');
}

export interface Timers {
	setTimeout(fn: () => void, ms: number): unknown;
	clearTimeout(handle: unknown): void;
}

export interface BatchOptions {
	atSeconds: number[];
	maxLeaves: number;
	ticketRetentionHours: number;
}

interface Waiting {
	ticket: string;
	prepared: Prepared;
}

export class BatchQueue {
	private queue: Waiting[] = [];
	private leaves = 0;
	private closing: number;
	private timer: unknown = null;
	private running: Promise<void> | null = null;
	private readonly stamps: StampService;
	private readonly tickets: TicketStore;
	private readonly clock: Clock;
	private readonly timers: Timers;
	readonly options: BatchOptions;

	constructor(stamps: StampService, tickets: TicketStore, clock: Clock, options: BatchOptions, timers: Timers = globalThis) {
		this.stamps = stamps;
		this.tickets = tickets;
		this.clock = clock;
		this.options = options;
		this.timers = timers;
		this.closing = nextClose(clock.now(), options.atSeconds);
	}

	/** When the batch that a request made now would join closes. */
	get nextCloseMs(): number {
		return this.closing;
	}

	get waitingHashes(): number {
		return this.leaves;
	}

	start(): void {
		if (this.timer !== null) return;
		this.schedule();
	}

	stop(): void {
		if (this.timer !== null) this.timers.clearTimeout(this.timer);
		this.timer = null;
	}

	private schedule(): void {
		const delay = Math.max(0, this.closing - this.clock.now());
		this.timer = this.timers.setTimeout(() => {
			this.timer = null;
			void this.close().finally(() => this.schedule());
		}, delay);
		(this.timer as { unref?: () => void }).unref?.();
	}

	submit(prepared: Prepared): { ticket: string; readyMs: number } {
		if (this.leaves + prepared.hashes.length > this.options.maxLeaves) {
			throw new StampError(503, 'the current batch is full; try again after it closed');
		}
		const ticket = toHex(randomBytes(16));
		this.tickets.create({ id: ticket, created_ms: this.clock.now(), ready_ms: this.closing, hashes: prepared.hashes.length });
		this.queue.push({ ticket, prepared });
		this.leaves += prepared.hashes.length;
		return { ticket, readyMs: this.closing };
	}

	/** Close the current batch now: attest everything queued, record the outcomes. */
	close(): Promise<void> {
		const closedMs = this.closing;
		const batch = this.queue;
		this.queue = [];
		this.leaves = 0;
		this.closing = nextClose(Math.max(this.clock.now(), closedMs), this.options.atSeconds);
		const work = async () => {
			this.tickets.prune(this.clock.now() - this.options.ticketRetentionHours * HOUR_MS);
			if (batch.length === 0) return;
			let outcomes;
			try {
				outcomes = await this.stamps.issue(
					batch.map((w) => w.prepared),
					closedMs
				);
			} catch (e) {
				console.error('batch failed', e);
				for (const w of batch) this.tickets.fail(w.ticket, { status: 503, detail: 'the batch could not be attested' });
				return;
			}
			outcomes.forEach((o, i) => {
				if ('receipt' in o) this.tickets.complete(batch[i].ticket, JSON.stringify(o.receipt));
				else this.tickets.fail(batch[i].ticket, { status: o.error.status, detail: o.error.message });
			});
		};
		// Batches never overlap: a slow batch delays the next one instead of running beside it.
		this.running = (this.running ?? Promise.resolve()).then(work);
		return this.running;
	}
}
