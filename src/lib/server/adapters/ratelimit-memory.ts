import type { Clock, RateLimiter } from '../ports.ts';

const MAX_KEYS = 100_000;

/** Token bucket per key, kept in process memory. Replace with a shared store when running several instances. */
export class MemoryRateLimiter implements RateLimiter {
	private readonly buckets = new Map<string, { tokens: number; updated: number }>();
	private readonly perMs: number;
	private readonly burst: number;
	private readonly clock: Clock;

	constructor(perMinute: number, burst: number, clock: Clock) {
		this.perMs = perMinute / 60_000;
		this.burst = burst;
		this.clock = clock;
	}

	take(key: string): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
		const now = this.clock.now();
		let bucket = this.buckets.get(key);
		if (!bucket) {
			if (this.buckets.size >= MAX_KEYS) this.evict(now);
			bucket = { tokens: this.burst, updated: now };
		} else {
			this.buckets.delete(key); // re-insert below: keeps the map ordered by last use
			bucket.tokens = Math.min(this.burst, bucket.tokens + (now - bucket.updated) * this.perMs);
			bucket.updated = now;
		}
		this.buckets.set(key, bucket);
		if (bucket.tokens >= 1) {
			bucket.tokens -= 1;
			return { allowed: true };
		}
		return { allowed: false, retryAfterSeconds: Math.ceil((1 - bucket.tokens) / this.perMs / 1000) };
	}

	private evict(now: number): void {
		const refillMs = this.burst / this.perMs;
		for (const [key, bucket] of this.buckets) {
			if (now - bucket.updated > refillMs || this.buckets.size >= MAX_KEYS) this.buckets.delete(key);
			else break;
		}
	}
}
