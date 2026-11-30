/** A complete service wired to fake authorities, for integration tests. */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { hashSync } from 'bcryptjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { concat, fromHex, randomBytes, sha256, toBase64, toHex, type Bytes } from '../../src/lib/core/bytes.ts';
import { drandRoundTimeMs } from '../../src/lib/core/external.ts';
import type { Beacon, ClockStatement, DeploymentMode, RegistryEntry, Terms, TrustDocument } from '../../src/lib/core/schemas.ts';
import { OpenTimestampsAnchor } from '../../src/lib/server/adapters/anchor-opentimestamps.ts';
import { SqliteHealthHistory } from '../../src/lib/server/adapters/history-sqlite.ts';
import { SqliteTicketStore } from '../../src/lib/server/adapters/tickets-sqlite.ts';
import { MemoryRateLimiter } from '../../src/lib/server/adapters/ratelimit-memory.ts';
import { FileSigner } from '../../src/lib/server/adapters/signer-file.ts';
import { HttpTimestampClient } from '../../src/lib/server/adapters/tsa-http.ts';
import type { Config } from '../../src/lib/server/config.ts';
import { createContainer, type Container } from '../../src/lib/server/container.ts';
import type { Timers } from '../../src/lib/server/services/batch.ts';
import type { Authority, BeaconSource } from '../../src/lib/server/ports.ts';
import { Registry } from '../../src/lib/server/services/registry.ts';
import { FakeTsa, fakeFetch } from './fake-tsa.ts';

export const HASH = 'ab'.repeat(32);
const TAG_PENDING = fromHex('83dfe30d2ef90c8e');
const TAG_BITCOIN = fromHex('0588960d73d71901');
export const CALENDAR = 'https://cal.opentimestamps.org';
export const BLOCK_HEIGHT = 123;

/** Temporary folders of the worlds made so far; tests/helpers/cleanup.ts removes them. */
export const createdDirs: string[] = [];

export interface World {
	dir: string;
	tsas: Record<string, FakeTsa>;
	container: Container;
	clock: { now: () => number; offset: number; synced: boolean; status: () => { synced: boolean; uncertainty_ms: number | null; ntp_operators: number; roughtime_operators: number } };
	calendar: { confirmed: boolean; commitments: Bytes[] };
	/** fetch for a verifier that goes online: serves the fake explorer and the fake beacon. */
	onlineFetch: (url: string, init?: RequestInit) => Promise<Response>;
	beaconValue: Beacon;
}

export const PERMITTED: Terms = { status: 'reviewed', public: 'permitted', dedicated: 'permitted', conditions: [], summary: null, contact: null, reviewed: '2026-11-26', sources: [], archive: null };

function authority(id: string, operator: string, tsa: FakeTsa, quality: RegistryEntry['quality'], isDefault = true, terms: Terms = PERMITTED, technical_block: RegistryEntry['technical_block'] = null, statements: ClockStatement[] = []): RegistryEntry {
	return {
		id, name: id, operator, url: tsa.url, country: 'DE', region: 'eu', quality, quality_evidence: null,
		algorithm: { signature: 'ECDSA', key: 'P-256', digest: 'SHA-256' },
		trust_anchors: tsa.anchors.map((der) => ({ der: toBase64(der), sha256: createHash('sha256').update(der).digest('hex'), source: 'operator' as const, subject: `CN=${id}` })),
		clock: { statements }, aliases: [], terms, technical_block, default: isDefault, enabled: true
	};
}

export const DRAND_CHAIN: TrustDocument['beacon']['drand'] = {
	chain: '52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971',
	genesis_s: 1692803367,
	period_s: 3,
	endpoints: ['https://api.drand.sh']
};

/** A trust document around test authorities. */
export function trustDocument(authorities: RegistryEntry[]): TrustDocument {
	return {
		format: 'timecassie-trust-v1',
		updated: '2026-11-27',
		authorities,
		beacon: { drand: DRAND_CHAIN },
		anchoring: { opentimestamps: { calendars: [CALENDAR], allowed_calendar_domains: ['.opentimestamps.org'], block_explorers: ['https://blockstream.info/api'] } },
		time: {
			ntp: [
				{ host: 'ntp1.example.org', operator: 'One', note: '' },
				{ host: 'ntp2.example.org', operator: 'Two', note: '' },
				{ host: 'ntp3.example.org', operator: 'Three', note: '' }
			],
			roughtime: [],
			min_agreeing: 3,
			min_roughtime_agreeing: 0,
			max_uncertainty_ms: 250
		}
	};
}

/**
 * Operators: Alpha (alpha, alpha2), Beta (beta), Gamma (gamma), Delta (delta, not in default),
 * Epsilon (prohibited for public), Zeta (technical block), Eta (conditioned for public).
 */
export function makeWorld(overrides: Partial<Config> = {}, options: { timers?: Timers; adjust?: (doc: TrustDocument) => void; /** Turns authentication on with these users (bcrypt cost 10). */ users?: Record<string, string> } = {}): World {
	const mode: DeploymentMode = overrides.deploymentMode ?? 'public';
	const dir = mkdtempSync(join(tmpdir(), 'timecassie-test-'));
	createdDirs.push(dir);
	const tsas = Object.fromEntries(['alpha', 'alpha2', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta'].map((n) => [n, new FakeTsa(dir, n)]));
	const clock = { offset: 0, synced: true, now: () => Date.now() + clock.offset, status: () => ({ synced: clock.synced, uncertainty_ms: clock.synced ? 5 : null, ntp_operators: 3, roughtime_operators: 2 }) };
	const calendar = { confirmed: false, commitments: [] as Bytes[] };

	const round = 1000;
	const signature = '5a'.repeat(48);
	const beaconValue: Beacon = { type: 'drand', chain: DRAND_CHAIN.chain, round, signature, randomness: createHash('sha256').update(fromHex(signature)).digest('hex'), time_ms: drandRoundTimeMs(DRAND_CHAIN, round) };
	const beacon: BeaconSource = { kind: 'beacon.drand', current: async () => beaconValue };

	const varbytes = (b: Uint8Array) => concat(new Uint8Array([b.length]), b);
	const pending = concat(new Uint8Array([0x00]), TAG_PENDING, varbytes(varbytes(new TextEncoder().encode(CALENDAR))));
	const extra = (url: string, init?: RequestInit): Response | undefined => {
		if (url === `${CALENDAR}/digest`) {
			calendar.commitments.push(new Uint8Array(init!.body as Uint8Array));
			return new Response(pending);
		}
		if (url.startsWith(`${CALENDAR}/timestamp/`)) {
			if (!calendar.confirmed) return new Response('Pending confirmation in Bitcoin blockchain', { status: 404 });
			// path: sha256(commitment) is the "merkle root" of the fake block
			return new Response(concat(new Uint8Array([0x08, 0x00]), TAG_BITCOIN, varbytes(new Uint8Array([BLOCK_HEIGHT]))));
		}
		return undefined;
	};
	const fetchFn = fakeFetch(Object.values(tsas), extra);

	const config: Config = {
		configDir: dir, dataDir: join(dir, 'data'), healthIntervalMinutes: 15, defaultQuorum: 2, rateLimitPerMinute: 600, rateLimitBurst: 100,
		maxConcurrentStamps: 8, healthRetentionDays: 90, stampMode: 'instant', batchAtSeconds: [0, 15, 30, 45], maxHashesPerRequest: 100, batchMaxLeaves: 10_000, ticketRetentionHours: 24, tsaTimeoutMs: 3000, upperEdgePatienceMs: 3000, maxTimeShiftMs: 3000, timeCheckIntervalSeconds: 300, timeQueryTimeoutMs: 500, corsAllowOrigins: [], deploymentMode: mode, authMode: 'off', authUsersFile: join(dir, 'users'), authSessionHours: 12, sourceUrl: 'https://github.com/bevisalabs/timecassie', ...overrides
	};
	const doc = trustDocument([
		authority('alpha', 'Alpha', tsas.alpha, 'qualified'),
		authority('alpha2', 'Alpha', tsas.alpha2, 'public-ca'),
		authority('beta', 'Beta', tsas.beta, 'public-ca'),
		authority('gamma', 'Gamma', tsas.gamma, 'community'),
		authority('delta', 'Delta', tsas.delta, 'qualified', false),
		// Prohibited for a public service, permitted for a dedicated instance.
		authority('epsilon', 'Epsilon', tsas.epsilon, 'public-ca', true, { ...PERMITTED, public: 'prohibited', conditions: [{ code: 'contract_required' }] }),
		// Signs with an unacceptable algorithm.
		authority('zeta', 'Zeta', tsas.zeta, 'public-ca', true, PERMITTED, 'weak_algorithm'),
		// Conditioned: selectable, never in the default group.
		authority('eta', 'Eta', tsas.eta, 'community', true, { ...PERMITTED, public: 'conditioned', conditions: [{ code: 'rate_limit', params: { count: 20, period: '20 min' } }] })
	]);
	options.adjust?.(doc);
	if (options.users) {
		writeFileSync(config.authUsersFile, Object.entries(options.users).map(([n, p]) => `${n}:${hashSync(p, 10)}\n`).join(''));
		config.authMode = 'password';
	}
	const registry = new Registry(doc, mode);
	const container = createContainer({
		config, registry, clock,
		signer: new FileSigner(config.dataDir),
		client: new HttpTimestampClient(fetchFn, config.tsaTimeoutMs),
		beacons: [beacon],
		anchors: [new OpenTimestampsAnchor(fetchFn, 1000, [CALENDAR], ['.opentimestamps.org'])],
		limiter: new MemoryRateLimiter(config.rateLimitPerMinute, config.rateLimitBurst, clock),
		history: new SqliteHealthHistory(':memory:'),
		tickets: new SqliteTicketStore(':memory:'),
		timers: options.timers
	});

	const onlineFetch = async (url: string): Promise<Response> => {
		if (url.includes('/block-height/')) return new Response('00'.repeat(31) + '01');
		if (url.includes('/block/')) {
			const root = await sha256(calendar.commitments[calendar.commitments.length - 1]);
			return new Response(JSON.stringify({ merkle_root: toHex(Uint8Array.from(root).reverse()), timestamp: Math.floor(Date.now() / 1000) }));
		}
		if (url.includes(`/public/${round}`)) return new Response(JSON.stringify({ round, signature, randomness: beaconValue.randomness }));
		throw new TypeError('fetch failed');
	};
	return { dir, tsas, container, clock, calendar, onlineFetch, beaconValue };
}

export function randomHash(): string {
	return toHex(randomBytes(32));
}
