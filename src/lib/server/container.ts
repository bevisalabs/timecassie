/** Composition root: the only place that knows which adapter implements which port. */
import { join } from 'node:path';
import { OpenTimestampsAnchor } from './adapters/anchor-opentimestamps.ts';
import { SqliteHealthHistory } from './adapters/history-sqlite.ts';
import { SqliteTicketStore } from './adapters/tickets-sqlite.ts';
import { DrandBeacon } from './adapters/beacon-drand.ts';
import { MemoryRateLimiter } from './adapters/ratelimit-memory.ts';
import { FileSigner } from './adapters/signer-file.ts';
import { HttpTimestampClient } from './adapters/tsa-http.ts';
import { loadConfig, type Config } from './config.ts';
import type { AnchorService, BeaconSource, Clock, HealthHistory, RateLimiter, Signer, TicketStore, TimestampClient } from './ports.ts';
import { BatchQueue, type Timers } from './services/batch.ts';
import { HealthMonitor } from './services/health.ts';
import { loadRegistry, type Registry } from './services/registry.ts';
import { StampService } from './services/stamp.ts';

export interface Container {
	config: Config;
	registry: Registry;
	signer: Signer;
	health: HealthMonitor;
	history: HealthHistory;
	tickets: TicketStore;
	batches: BatchQueue;
	limiter: RateLimiter;
	stamps: StampService;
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
}

export function createContainer(overrides: Overrides = {}): Container {
	const config = overrides.config ?? loadConfig();
	const clock = overrides.clock ?? { now: () => Date.now() };
	const fetchFn = (url: string, init?: RequestInit) => fetch(url, init);
	const registry = overrides.registry ?? loadRegistry(config.configDir, config.deploymentMode);
	const signer = overrides.signer ?? new FileSigner(config.dataDir);
	const client = overrides.client ?? new HttpTimestampClient(fetchFn, config.tsaTimeoutMs);
	const history = overrides.history ?? new SqliteHealthHistory(join(config.dataDir, 'health.sqlite'));
	const health = new HealthMonitor(registry, client, clock, history, {
		intervalMinutes: config.healthIntervalMinutes,
		maxTimeShiftMs: config.maxTimeShiftMs,
		retentionDays: config.healthRetentionDays
	});
	const stamps = new StampService({
		registry,
		client,
		signer,
		clock,
		beacons: overrides.beacons ?? [new DrandBeacon(fetchFn, clock)],
		anchors: overrides.anchors ?? [new OpenTimestampsAnchor(fetchFn, config.tsaTimeoutMs)],
		lowerEdgePatienceMs: config.tsaTimeoutMs,
		upperEdgePatienceMs: config.upperEdgePatienceMs,
		maxTimeShiftMs: config.maxTimeShiftMs,
		maxHashesPerRequest: config.maxHashesPerRequest,
		isTimeShifted: health.isTimeShifted
	});
	const tickets = overrides.tickets ?? new SqliteTicketStore(join(config.dataDir, 'tickets.sqlite'));
	const batches = new BatchQueue(
		stamps,
		tickets,
		clock,
		{ atSeconds: config.batchAtSeconds, maxLeaves: config.batchMaxLeaves, ticketRetentionHours: config.ticketRetentionHours },
		overrides.timers
	);
	return {
		config,
		tickets,
		batches,
		registry,
		signer,
		stamps,
		health,
		history,
		limiter: overrides.limiter ?? new MemoryRateLimiter(config.rateLimitPerMinute, config.rateLimitBurst, clock),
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
	current = container;
}
