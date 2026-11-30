/**
 * One request budget per authority, for health probes and stamps together (token bucket).
 * The size comes from the trust document (`requests`) or a published rate limit
 * (core/policy.ts requestBudgetOf); authorities without either are not limited here.
 */
import { requestBudgetOf } from '#lib/core/policy.ts';
import type { Authority, Clock, Stamped, TimestampClient } from '../ports.ts';
import type { Bytes } from '#lib/core/bytes.ts';

export class BudgetExhausted extends Error {
	constructor(authority: string) {
		super(`${authority}: request budget used up for now`);
	}
}

export class RequestBudget {
	private readonly buckets = new Map<string, { tokens: number; updated: number }>();
	private readonly clock: Clock;
	private readonly limits: ReadonlyMap<string, { count: number; periodMs: number }>;

	constructor(authorities: Iterable<Authority>, clock: Clock) {
		this.clock = clock;
		const limits = new Map<string, { count: number; periodMs: number }>();
		for (const a of authorities) {
			const limit = requestBudgetOf(a);
			// A pacing rule shorter than a minute ("1 per second") may still see one stamp's two
			// edges back to back: room for two, refilled at the published rate.
			if (limit) limits.set(a.id, limit.periodMs < 60_000 ? { count: Math.max(limit.count, 2), periodMs: (limit.periodMs * Math.max(limit.count, 2)) / limit.count } : limit);
		}
		this.limits = limits;
	}

	private bucket(id: string): { tokens: number; updated: number } | null {
		const limit = this.limits.get(id);
		if (!limit) return null;
		const now = this.clock.now();
		const b = this.buckets.get(id) ?? { tokens: limit.count, updated: now };
		b.tokens = Math.min(limit.count, b.tokens + ((now - b.updated) * limit.count) / limit.periodMs);
		b.updated = now;
		this.buckets.set(id, b);
		return b;
	}

	/** Requests that may be sent now; Infinity for authorities without a budget. */
	available(id: string): number {
		return Math.floor(this.bucket(id)?.tokens ?? Infinity);
	}

	take(id: string): boolean {
		const b = this.bucket(id);
		if (!b) return true;
		if (b.tokens < 1) return false;
		b.tokens -= 1;
		return true;
	}
}

/** Every request to an authority goes through its budget. */
export class BudgetedClient implements TimestampClient {
	private readonly inner: TimestampClient;
	private readonly budget: RequestBudget;

	constructor(inner: TimestampClient, budget: RequestBudget) {
		this.inner = inner;
		this.budget = budget;
	}

	stamp(authority: Authority, data: Bytes): Promise<Stamped> {
		if (!this.budget.take(authority.id)) return Promise.reject(new BudgetExhausted(authority.id));
		return this.inner.stamp(authority, data);
	}
}
