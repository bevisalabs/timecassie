/**
 * Selection, quorum and window rules. Pure functions, shared by issuer and verifier.
 *
 * The quorum counts independent operators, not authorities: two services of one company
 * are one vote. If an operator answered through several services, its least helpful
 * answer is used (earliest on the lower edge, latest on the upper edge), so an operator
 * cannot improve its own vote by answering twice.
 */
import { iso } from './receipt.ts';
import type { Availability, DeploymentMode, Terms, TermsVerdict, Window } from './schemas.ts';

/** The verdict that applies to this deployment, or null when the terms were not reviewed. */
export function verdictFor(terms: Terms, mode: DeploymentMode): TermsVerdict | null {
	return terms.status === 'reviewed' ? terms[mode] : null;
}

/**
 * Static availability from the registry. Fail closed: prohibited by the terms for this
 * deployment, or signing with a weak hashing algorithm, means never contacted.
 * Time shift is measured at run time and added on top (see timeShifted).
 */
export function availabilityOf(entry: { terms: Terms; technical_block: string | null }, mode: DeploymentMode): Availability {
	if (entry.technical_block !== null) return 'weak_algorithm';
	if (verdictFor(entry.terms, mode) === 'prohibited') return 'terms';
	return 'usable';
}

export type AccuracySource = 'token' | 'policy' | 'regulation' | 'none';

/**
 * The accuracy to apply to one token: the larger of what the token itself states (signed)
 * and what the authority states in its documents. Nothing is assumed: with neither, it is
 * null ("none") and the token counts as exact within its time step, a risk the UI names.
 */
export function effectiveAccuracy(
	tokenAccuracyMs: number | null,
	documented: { accuracy_ms: number; source: 'policy' | 'regulation' | 'token' } | null
): { accuracy_ms: number | null; accuracy_source: AccuracySource } {
	if (documented && documented.source !== 'token' && (tokenAccuracyMs === null || documented.accuracy_ms > tokenAccuracyMs)) {
		return { accuracy_ms: documented.accuracy_ms, accuracy_source: documented.source };
	}
	return tokenAccuracyMs === null ? { accuracy_ms: null, accuracy_source: 'none' } : { accuracy_ms: tokenAccuracyMs, accuracy_source: 'token' };
}

/** What a token's time states: the signed time, its resolution and the accuracy that applies. */
export interface TokenTime {
	time_ms: number;
	resolution_ms: number;
	accuracy_ms: number | null;
}

/**
 * The range a token proves: genTime is truncated to its resolution and may be off by the
 * stated accuracy, so the real moment of signing lies in [earliest, latest] (inclusive, ms).
 */
export function tokenBounds(t: TokenTime): { earliest_ms: number; latest_ms: number } {
	const accuracy = t.accuracy_ms ?? 0;
	return { earliest_ms: t.time_ms - accuracy, latest_ms: t.time_ms + t.resolution_ms - 1 + accuracy };
}

/**
 * True only when a token proves the authority's clock is more than `limitMs` away from
 * ours. The token was signed between `sentMs` and `receivedMs` by our clock, and its time
 * covers [earliest, latest] by its own, so the offset lies in
 * [earliest - received, latest - sent]. Latency, resolution and accuracy never count as shift.
 */
export function timeShifted(t: TokenTime, sentMs: number, receivedMs: number, limitMs: number): boolean {
	const { earliest_ms, latest_ms } = tokenBounds(t);
	return earliest_ms - receivedMs > limitMs || latest_ms - sentMs < -limitMs;
}

/**
 * The default group: authorities the registry marks as default, usable, and whose terms
 * are not conditioned for this deployment. Conditioned authorities stay selectable.
 */
export function inDefault(entry: { default: boolean; terms: Terms; technical_block: string | null }, mode: DeploymentMode): boolean {
	const verdict = verdictFor(entry.terms, mode);
	return entry.default && availabilityOf(entry, mode) === 'usable' && verdict !== 'conditioned';
}

const PERIOD_UNITS: Record<string, number> = { s: 1000, min: 60_000, h: 3_600_000, day: 86_400_000 };

/** "20 min", "1 day", "1 s" to milliseconds; null if not understood. */
export function periodMs(period: string): number | null {
	const m = /^(\d+) (s|min|h|day)$/.exec(period.trim());
	return m ? Number(m[1]) * PERIOD_UNITS[m[2]] : null;
}

/**
 * Smallest interval between health probes that keeps probes within a quarter of every
 * published rate limit, so that most of the allowance stays available for stamps.
 */
export function probeIntervalMs(terms: Terms, configuredMs: number): number {
	let interval = configuredMs;
	for (const c of terms.conditions) {
		if (c.code !== 'rate_limit') continue;
		const count = Number(c.params?.count);
		const period = periodMs(String(c.params?.period ?? ''));
		if (!Number.isInteger(count) || count < 1 || period === null) continue;
		interval = Math.max(interval, Math.ceil((period * 4) / count));
	}
	return interval;
}

export interface Vote {
	authority: string;
	time_ms: number;
}

export type OperatorOf = (authority: string) => string | undefined;

export class SelectionError extends Error {}

export function operatorsOf(authorities: Iterable<string>, operatorOf: OperatorOf): Set<string> {
	const out = new Set<string>();
	for (const a of authorities) {
		const op = operatorOf(a);
		if (op !== undefined) out.add(op);
	}
	return out;
}

/** Union of named servers and group members. Falls back to the group "default". */
export function resolveSelection(
	request: { servers: string[]; groups: string[] },
	known: ReadonlySet<string>,
	groups: ReadonlyMap<string, readonly string[]>,
	blockedReason?: (id: string) => string | null
): string[] {
	const groupIds = request.servers.length === 0 && request.groups.length === 0 ? ['default'] : request.groups;
	const selected = new Set<string>();
	for (const id of request.servers) {
		const blocked = blockedReason?.(id);
		if (blocked) throw new SelectionError(`authority "${id}" is ${blocked} and is never contacted`);
		if (!known.has(id)) throw new SelectionError(`unknown or disabled authority "${id}"`);
		selected.add(id);
	}
	for (const id of groupIds) {
		const members = groups.get(id);
		if (!members) throw new SelectionError(id.startsWith('unavailable:') ? `group "${id}" lists authorities that are not used` : `unknown group "${id}"`);
		for (const m of members) selected.add(m);
	}
	if (selected.size === 0) throw new SelectionError('the selection contains no authority');
	return [...selected].sort();
}

function operatorTimes(votes: Vote[], operatorOf: OperatorOf, pick: (a: number, b: number) => number): number[] {
	const byOperator = new Map<string, number>();
	for (const v of votes) {
		const op = operatorOf(v.authority);
		if (op === undefined) continue;
		const seen = byOperator.get(op);
		byOperator.set(op, seen === undefined ? v.time_ms : pick(seen, v.time_ms));
	}
	return [...byOperator.values()];
}

/**
 * Lower edge: k-th latest operator time. Upper edge: k-th earliest operator time.
 * With at most k-1 dishonest operators, at least one honest operator stands behind each edge.
 */
export function computeWindow(
	pre: Vote[],
	post: Vote[],
	k: number,
	operatorOf: OperatorOf
): { not_before_ms: number; not_after_ms: number } | null {
	if (!Number.isInteger(k) || k < 1) return null;
	const lower = operatorTimes(pre, operatorOf, Math.min).sort((a, b) => b - a);
	const upper = operatorTimes(post, operatorOf, Math.max).sort((a, b) => a - b);
	if (lower.length < k || upper.length < k) return null;
	return { not_before_ms: lower[k - 1], not_after_ms: upper[k - 1] };
}

/** Highest quorum up to the requested one that both edges reach. */
export function bestWindow(pre: Vote[], post: Vote[], requested: number, operatorOf: OperatorOf): Window | null {
	for (let k = requested; k >= 1; k--) {
		const w = computeWindow(pre, post, k, operatorOf);
		if (w) {
			return {
				...w,
				not_before: iso(w.not_before_ms),
				not_after: iso(w.not_after_ms),
				quorum: k,
				quorum_requested: requested,
				quorum_met: k === requested
			};
		}
	}
	return null;
}

const DAY_MS = 86_400_000;

/**
 * Probe interval of one authority: its own setting in the trust document (probe.interval_minutes),
 * else the configured default, never below what keeps probes within a quarter of a
 * published rate limit.
 */
export function probeIntervalFor(entry: { terms: Terms; probe?: { interval_minutes: number } }, configuredMs: number): number {
	const base = entry.probe ? entry.probe.interval_minutes * 60_000 : configuredMs;
	return probeIntervalMs(entry.terms, base);
}

/**
 * Requests this service may send to one authority, probes and stamps together: the trust
 * document's `requests`, else a published rate limit, else no limit (null).
 */
export function requestBudgetOf(entry: { terms: Terms; requests?: { count: number; period: string } }): { count: number; periodMs: number } | null {
	if (entry.requests) {
		const ms = periodMs(entry.requests.period);
		if (ms !== null) return { count: entry.requests.count, periodMs: ms };
	}
	let tightest: { count: number; periodMs: number } | null = null;
	for (const c of entry.terms.conditions) {
		if (c.code !== 'rate_limit') continue;
		const count = Number(c.params?.count);
		const ms = periodMs(String(c.params?.period ?? ''));
		if (!Number.isInteger(count) || count < 1 || ms === null) continue;
		if (!tightest || count / ms < tightest.count / tightest.periodMs) tightest = { count, periodMs: ms };
	}
	return tightest;
}

/** Errors that mean "the authority refuses us for now" rather than "it is broken". */
export function isRefusal(code: string | null): boolean {
	return code === 'http_429' || code === 'token_not_granted';
}

/**
 * When to probe again. After `refusals` refusals in a row the wait doubles each time
 * (and is at least what Retry-After asked for), up to one day; otherwise the interval.
 */
export function nextProbeDelayMs(intervalMs: number, refusals: number, retryAfterMs: number | null = null): number {
	if (refusals <= 0) return intervalMs;
	return Math.min(DAY_MS, Math.max(retryAfterMs ?? 0, intervalMs * 2 ** refusals));
}

/** ±10 % random spread, so probes of many authorities never fire in the same second. */
export function jittered(ms: number, random: number = Math.random()): number {
	return Math.round(ms * (0.9 + 0.2 * random));
}
