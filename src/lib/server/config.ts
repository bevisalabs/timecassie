/**
 * Runtime configuration from environment variables. Validated once at startup; any
 * invalid value stops the process instead of falling back to a guess.
 */
import { existsSync } from 'node:fs';
import { z } from 'zod';
import { DeploymentMode } from '#lib/core/schemas.ts';

const int = (min: number, max: number, fallback: number) => z.coerce.number().int().min(min).max(max).default(fallback);

const Env = z.object({
	CONFIG_DIR: z.string().min(1).default('./config'),
	DATA_DIR: z.string().min(1).default('./data'),
	HEALTH_INTERVAL_MINUTES: int(1, 1440, 15),
	HEALTH_RETENTION_DAYS: int(1, 3650, 90),
	DEFAULT_QUORUM: int(1, 16, 2),
	RATE_LIMIT_PER_MINUTE: int(1, 6000, 12),
	RATE_LIMIT_BURST: int(1, 1000, 6),
	MAX_CONCURRENT_STAMPS: int(1, 256, 8),
	TSA_TIMEOUT_MS: int(500, 30_000, 4000),
	UPPER_EDGE_PATIENCE_MS: int(200, 30_000, 2000),
	MAX_TIME_SHIFT_SECONDS: int(1, 3600, 3),
	TIME_CHECK_INTERVAL_SECONDS: int(64, 3600, 300),
	TIME_QUERY_TIMEOUT_MS: int(200, 10_000, 2000),
	CORS_ALLOW_ORIGINS: z.string().default(''),
	DEPLOYMENT_MODE: DeploymentMode.default('public'),
	STAMP_MODE: z.enum(['instant', 'batched']).default('instant'),
	BATCH_AT_SECONDS: z
		.string()
		.default('0,15,30,45')
		.transform((v, ctx) => {
			const seconds = v.split(',').map((x) => x.trim()).filter(Boolean).map(Number);
			if (seconds.length === 0 || seconds.some((n) => !Number.isInteger(n) || n < 0 || n > 59) || new Set(seconds).size !== seconds.length) {
				ctx.addIssue({ code: 'custom', message: 'a comma-separated list of distinct seconds 0-59' });
				return z.NEVER;
			}
			return seconds.sort((a, b) => a - b);
		}),
	MAX_HASHES_PER_REQUEST: int(1, 100, 100),
	AUTH_MODE: z.enum(['off', 'password']).default('off'),
	AUTH_USERS_FILE: z.string().min(1).default('/run/timecassie/users'),
	AUTH_SESSION_HOURS: int(1, 720, 12),
	// AGPL-3.0 section 13: users of a modified version must be offered its source. A fork
	// that runs changed code points this to its own repository.
	SOURCE_URL: z.url({ protocol: /^https$/ }).default('https://github.com/bevisalabs/timecassie'),
	BATCH_MAX_LEAVES: int(1, 100_000, 10_000),
	TICKET_RETENTION_HOURS: int(1, 720, 24)
});

export interface Config {
	configDir: string;
	dataDir: string;
	healthIntervalMinutes: number;
	/** Probes older than this are deleted from the health history. */
	healthRetentionDays: number;
	defaultQuorum: number;
	rateLimitPerMinute: number;
	rateLimitBurst: number;
	maxConcurrentStamps: number;
	tsaTimeoutMs: number;
	upperEdgePatienceMs: number;
	/** Authorities whose clock is proven further off than this are not used. */
	maxTimeShiftMs: number;
	/** Reference clock: seconds between rounds, and the timeout of one query. */
	timeCheckIntervalSeconds: number;
	timeQueryTimeoutMs: number;
	/** Exact origins allowed to call the API from a browser, or ['*']. Empty: same origin only. */
	corsAllowOrigins: string[];
	/** Which terms verdict applies: a public service or a dedicated own-use instance. */
	deploymentMode: DeploymentMode;
	/** instant: each request is attested at once. batched: requests are collected and attested together. */
	stampMode: 'instant' | 'batched';
	/** Batched mode: the seconds of each minute at which a batch closes. */
	batchAtSeconds: number[];
	maxHashesPerRequest: number;
	/** Batched mode: hashes per batch; requests beyond it are refused. */
	batchMaxLeaves: number;
	ticketRetentionHours: number;
	/** off: open to everyone. password: every request needs a user of the users file (htpasswd, bcrypt). */
	authMode: 'off' | 'password';
	authUsersFile: string;
	authSessionHours: number;
	/** Public repository of the code this instance runs (AGPL-3.0 section 13). */
	sourceUrl: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
	if (env === process.env && existsSync('.env')) process.loadEnvFile('.env');
	const parsed = Env.safeParse(env);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		throw new Error(`invalid configuration: ${issue.path.join('.')}: ${issue.message}`);
	}
	const e = parsed.data;
	return {
		configDir: e.CONFIG_DIR,
		dataDir: e.DATA_DIR,
		healthIntervalMinutes: e.HEALTH_INTERVAL_MINUTES,
		healthRetentionDays: e.HEALTH_RETENTION_DAYS,
		defaultQuorum: e.DEFAULT_QUORUM,
		rateLimitPerMinute: e.RATE_LIMIT_PER_MINUTE,
		rateLimitBurst: e.RATE_LIMIT_BURST,
		maxConcurrentStamps: e.MAX_CONCURRENT_STAMPS,
		tsaTimeoutMs: e.TSA_TIMEOUT_MS,
		upperEdgePatienceMs: e.UPPER_EDGE_PATIENCE_MS,
		maxTimeShiftMs: e.MAX_TIME_SHIFT_SECONDS * 1000,
		timeCheckIntervalSeconds: e.TIME_CHECK_INTERVAL_SECONDS,
		timeQueryTimeoutMs: e.TIME_QUERY_TIMEOUT_MS,
		corsAllowOrigins: e.CORS_ALLOW_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),
		deploymentMode: e.DEPLOYMENT_MODE,
		stampMode: e.STAMP_MODE,
		batchAtSeconds: e.BATCH_AT_SECONDS,
		maxHashesPerRequest: e.MAX_HASHES_PER_REQUEST,
		batchMaxLeaves: e.BATCH_MAX_LEAVES,
		ticketRetentionHours: e.TICKET_RETENTION_HOURS,
		authMode: e.AUTH_MODE,
		authUsersFile: e.AUTH_USERS_FILE,
		authSessionHours: e.AUTH_SESSION_HOURS,
		sourceUrl: e.SOURCE_URL
	};
}
