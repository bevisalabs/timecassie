/**
 * Interfaces to everything outside the process. Services depend on these, never on a
 * concrete adapter, so each can be replaced (HSM signer, shared rate limiter, another
 * anchoring system) without touching the services.
 */
import type { Bytes } from '#lib/core/bytes.ts';
import type { VerifiedToken } from '#lib/core/rfc3161.ts';
import type { Anchor, Beacon, EvidenceKind, RegistryEntry, TokenEntry } from '#lib/core/schemas.ts';

export interface Authority extends RegistryEntry {
	/** Pinned trust anchors, DER. */
	anchors: Bytes[];
	anchorSha256: string[];
}

export interface Stamped {
	entry: TokenEntry;
	verified: VerifiedToken;
	latency_ms: number;
}

/** Obtains a verified RFC 3161 token for SHA-256(data) from one authority. */
export interface TimestampClient {
	stamp(authority: Authority, data: Bytes): Promise<Stamped>;
}

/** Signs receipts. One key, one purpose. */
export interface Signer {
	readonly publicKeyHex: string;
	sign(data: Bytes): Promise<Bytes>;
}

/** Supplies a public, unpredictable value that is mixed into the lower edge. */
export interface BeaconSource {
	readonly kind: EvidenceKind;
	current(): Promise<Beacon>;
}

/** Commits a digest to an external, append-only system. */
export interface AnchorService {
	readonly kind: EvidenceKind;
	submit(digest: Bytes): Promise<Anchor>;
	/** Try to complete a pending proof. */
	upgrade(anchor: Anchor): Promise<{ anchor: Anchor; changed: boolean; anchored: boolean }>;
}

export interface RateLimiter {
	/** Take one unit for `key`. */
	take(key: string): { allowed: true } | { allowed: false; retryAfterSeconds: number };
}

export interface TicketRecord {
	id: string;
	created_ms: number;
	ready_ms: number;
	hashes: number;
	state: 'pending' | 'done' | 'failed';
	/** The receipt as JSON, when done. */
	receipt: string | null;
	error: { status: number; detail: string } | null;
}

/** Tickets of batched requests and their outcome. */
export interface TicketStore {
	create(ticket: Pick<TicketRecord, 'id' | 'created_ms' | 'ready_ms' | 'hashes'>): void;
	complete(id: string, receipt: string): void;
	fail(id: string, error: { status: number; detail: string }): void;
	get(id: string): TicketRecord | null;
	/** Delete tickets created before `beforeMs`; returns how many. */
	prune(beforeMs: number): number;
	close(): void;
}

/** Whether the service's time is confirmed (see adapters/clock-reference.ts). */
export interface ClockStatus {
	synced: boolean;
	/** Maximum error of now(), ms, including drift since the last measurement; null when unknown. */
	uncertainty_ms: number | null;
	ntp_operators: number;
	roughtime_operators: number;
}

export interface Clock {
	/** Unix ms. The reference time once measured; before that the system clock. */
	now(): number;
	status(): ClockStatus;
}

/** One health probe, as stored. `error` is a short code, never text from the authority. */
export interface ProbeRecord {
	authority: string;
	checked_ms: number;
	ok: boolean;
	latency_ms: number | null;
	/** Best estimate of the authority's clock minus ours. */
	offset_ms: number | null;
	/** Proven range of that offset (token resolution and latency). */
	offset_low_ms: number | null;
	offset_high_ms: number | null;
	time_shift: boolean;
	observed_algorithm: string | null;
	error: string | null;
}

export interface HistoryBucket {
	start_ms: number;
	checks: number;
	successes: number;
	latency: { min: number; avg: number; max: number } | null;
	offset: { min: number; avg: number; max: number; low: number; high: number } | null;
	time_shifts: number;
}

export interface ProbeSummary {
	latest: ProbeRecord;
	checks: number;
	successes: number;
	/** First probe of the current up/down state. */
	since_ms: number;
}

/** Time series of health probes. */
export interface HealthHistory {
	record(probe: ProbeRecord): void;
	buckets(authority: string, fromMs: number, toMs: number, bucketMs: number): HistoryBucket[];
	failures(authority: string, fromMs: number, limit: number): Pick<ProbeRecord, 'checked_ms' | 'error'>[];
	/** Latest probe and counters per authority, to restore the state after a restart. */
	summaries(): ProbeSummary[];
	/** Delete probes older than `beforeMs`; returns the number deleted. */
	prune(beforeMs: number): number;
	close(): void;
}

/** Who made a request, once authenticated. `method` names the provider that confirmed it. */
export interface Principal {
	name: string;
	method: 'password' | 'oidc';
}

/**
 * Checks a name and password: the users file now (adapters/users-htpasswd.ts), a database
 * later. Must spend the same time on unknown names as on wrong passwords.
 */
export interface PasswordProvider {
	verify(name: string, password: string): Promise<Principal | null>;
	/** Whether the name is still a user; sessions of removed users end at once. */
	knows(name: string): boolean;
}

/** Browser sessions after a login. Only a hash of the token is stored. */
export interface SessionStore {
	/** A new random token for `principal`, valid until `expires_ms`. */
	create(principal: Principal, expires_ms: number): string;
	/** The principal of a valid token at `now_ms`, or null. */
	get(token: string, now_ms: number): Principal | null;
	delete(token: string): void;
	prune(now_ms: number): void;
}
