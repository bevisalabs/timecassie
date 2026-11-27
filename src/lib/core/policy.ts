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

/**
 * True only when a token proves the authority's clock is more than `limitMs` away from
 * ours. The token states whole seconds (rounded down) and arrived between `sentMs` and
 * `receivedMs`, so the true offset lies in [token - received, token + 1000 - sent].
 * Latency therefore never counts as time shift.
 */
export function timeShifted(tokenMs: number, sentMs: number, receivedMs: number, limitMs: number): boolean {
	return tokenMs - receivedMs > limitMs || tokenMs + 1000 - sentMs < -limitMs;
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
