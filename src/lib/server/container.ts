/** Composition root: the only place that knows which adapter implements which port. */
import { join } from 'node:path';
import { toHex } from '#lib/core/bytes.ts';
import type { ClockInfo, SignedTrustDocument } from '#lib/core/schemas.ts';
import { trustBytes } from '#lib/core/trust.ts';
import { OpenTimestampsAnchor } from './adapters/anchor-opentimestamps.ts';
import { SqliteHealthHistory } from './adapters/history-sqlite.ts';
import { SqliteSessionStore } from './adapters/sessions-sqlite.ts';
import { SqliteTicketStore } from './adapters/tickets-sqlite.ts';
import { HtpasswdUsers } from './adapters/users-htpasswd.ts';
import { DrandBeacon } from './adapters/beacon-drand.ts';
import { ReferenceClock } from './adapters/clock-reference.ts';
import { MemoryRateLimiter } from './adapters/ratelimit-memory.ts';
import { FileSigner } from './adapters/signer-file.ts';
import { HttpTimestampClient } from './adapters/tsa-http.ts';
import { loadConfig, type Config } from './config.ts';
import { VERSION } from './version.ts';
import type { AnchorService, BeaconSource, Clock, HealthHistory, PasswordProvider, RateLimiter, SessionStore, Signer, TicketStore, TimestampClient } from './ports.ts';
import { AuthService } from './services/auth.ts';
import { BatchQueue, type Timers } from './services/batch.ts';
import { BudgetedClient, RequestBudget } from './services/budget.ts';
import { HealthMonitor } from './services/health.ts';
import { loadRegistry, type Registry } from './services/registry.ts';
import { StampService } from './services/stamp.ts';

export interface Container {
	config: Config;
	clock: Clock;
	/** The reference clock, when this container uses it (not with an injected test clock). */
	referenceClock: ReferenceClock | null;
	clockInfo: () => ClockInfo;
	registry: Registry;
	signer: Signer;
	health: HealthMonitor;
	history: HealthHistory;
	tickets: TicketStore;
	batches: BatchQueue;
	limiter: RateLimiter;
	stamps: StampService;
	/** Authentication, when AUTH_MODE is not off. */
	auth: AuthService | null;
	/** The trust document, signed with the service key once and then cached. */
	signedTrust: () => Promise<SignedTrustDocument>;
	/** Number of stamp requests in flight, bounded by config.maxConcurrentStamps. */
	inFlight: { count: number };
}

export interface Overrides {
	config?: Config;
	registry?: Registry;
	signer?: Signer;
	client?: TimestampClient;
	clock?: Clock;
	beacons?: BeaconSource[];
	anchors?: AnchorService[];
	limiter?: RateLimiter;
	history?: HealthHistory;
	tickets?: TicketStore;
	timers?: Timers;
	passwords?: PasswordProvider;
	sessions?: SessionStore;
}

export function createContainer(overrides: Overrides = {}): Container {
	const config = overrides.config ?? loadConfig();
	const fetchFn = (url: string, init?: RequestInit) => fetch(url, init);
	const registry = overrides.registry ?? loadRegistry(config.configDir, config.deploymentMode);
	// Started by hooks.server.ts init; tests inject a fixed clock instead.
	const referenceClock = overrides.clock ? null : new ReferenceClock(registry.document.time, { intervalSeconds: config.timeCheckIntervalSeconds, timeoutMs: config.timeQueryTimeoutMs });
	const clock: Clock = overrides.clock ?? referenceClock!;
	const ots = registry.document.anchoring.opentimestamps;
	const signer = overrides.signer ?? new FileSigner(config.dataDir);
	// Every request to an authority, probe or stamp, counts against its budget (budget.ts).
	const budget = new RequestBudget(registry.authorities.values(), clock);
	const client = new BudgetedClient(overrides.client ?? new HttpTimestampClient(fetchFn, config.tsaTimeoutMs), budget);
	const history = overrides.history ?? new SqliteHealthHistory(join(config.dataDir, 'health.sqlite'));
	const health = new HealthMonitor(registry, client, clock, history, {
		intervalMinutes: config.healthIntervalMinutes,
		maxTimeShiftMs: config.maxTimeShiftMs,
		retentionDays: config.healthRetentionDays
	});
	const stamps = new StampService({
		registry,
		version: VERSION,
		client,
		signer,
		clock,
		beacons: overrides.beacons ?? [new DrandBeacon(registry.document.beacon.drand, fetchFn, clock)],
		anchors: overrides.anchors ?? [new OpenTimestampsAnchor(fetchFn, config.tsaTimeoutMs, ots.calendars, ots.allowed_calendar_domains)],
		lowerEdgePatienceMs: config.tsaTimeoutMs,
		upperEdgePatienceMs: config.upperEdgePatienceMs,
		maxTimeShiftMs: config.maxTimeShiftMs,
		maxHashesPerRequest: config.maxHashesPerRequest,
		pauseReason: health.pauseReason,
		budgetAvailable: (id: string) => budget.available(id)
	});
	let signedTrust: Promise<SignedTrustDocument> | null = null;
	const tickets = overrides.tickets ?? new SqliteTicketStore(join(config.dataDir, 'tickets.sqlite'));
	const batches = new BatchQueue(
		stamps,
		tickets,
		clock,
		{ atSeconds: config.batchAtSeconds, maxLeaves: config.batchMaxLeaves, ticketRetentionHours: config.ticketRetentionHours },
		overrides.timers
	);
	const time = registry.document.time;
	return {
		config,
		clock,
		referenceClock,
		clockInfo: () =>
			referenceClock?.info() ?? {
				...clock.status(),
				reason: clock.status().synced ? null : 'pending',
				max_uncertainty_ms: time.max_uncertainty_ms,
				min_agreeing: time.min_agreeing,
				min_roughtime_agreeing: time.min_roughtime_agreeing,
				interval_seconds: config.timeCheckIntervalSeconds,
				checked_ms: null,
				ntp: [],
				roughtime: []
			},
		tickets,
		batches,
		registry,
		signer,
		stamps,
		health,
		history,
		limiter: overrides.limiter ?? new MemoryRateLimiter(config.rateLimitPerMinute, config.rateLimitBurst, clock),
		auth:
			config.authMode === 'password'
				? new AuthService({
						// A missing, unreadable, empty or malformed users file stops the start (fail closed).
						passwords: overrides.passwords ?? new HtpasswdUsers(config.authUsersFile),
						sessions: overrides.sessions ?? new SqliteSessionStore(join(config.dataDir, 'sessions.sqlite')),
						sessionHours: config.authSessionHours,
						perAddress: new MemoryRateLimiter(10, 20, clock),
						perName: new MemoryRateLimiter(5, 10, clock),
						now: () => clock.now()
					})
				: null,
		signedTrust: () =>
			(signedTrust ??= signer.sign(trustBytes(registry.document)).then((signature) => ({
				format: 'timecassie-trust-signed-v1' as const,
				document: registry.document,
				digest: registry.digest,
				public_key: signer.publicKeyHex,
				signature: toHex(signature)
			}))),
		inFlight: { count: 0 }
	};
}

let current: Container | null = null;

export function getContainer(): Container {
	current ??= createContainer();
	return current;
}

/** For tests: install a container built from fakes. */
export function setContainer(container: Container | null): void {
	current?.health.stop();
	current?.batches.stop();
	current?.referenceClock?.stop();
	current = container;
}
