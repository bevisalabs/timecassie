/** A complete service wired to fake authorities, for integration tests. */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { concat, fromHex, randomBytes, sha256, toHex, type Bytes } from '../../src/lib/core/bytes.ts';
import { DRAND, drandRoundTimeMs } from '../../src/lib/core/external.ts';
import type { Beacon, DeploymentMode, Terms } from '../../src/lib/core/schemas.ts';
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

export interface World {
	dir: string;
	tsas: Record<string, FakeTsa>;
	container: Container;
	clock: { now: () => number; offset: number };
	calendar: { confirmed: boolean; commitments: Bytes[] };
	/** fetch for a verifier that goes online: serves the fake explorer and the fake beacon. */
	onlineFetch: (url: string, init?: RequestInit) => Promise<Response>;
	beaconValue: Beacon;
}

export const PERMITTED: Terms = { status: 'reviewed', public: 'permitted', dedicated: 'permitted', conditions: [], summary: null, contact: null, reviewed: '2026-11-26', sources: [], archive: null };

function authority(id: string, operator: string, tsa: FakeTsa, quality: Authority['quality'], isDefault = true, terms: Terms = PERMITTED, technical_block: Authority['technical_block'] = null): Authority {
	return {
		id, name: id, operator, url: tsa.url, country: 'DE', region: 'eu', quality, quality_evidence: null,
		algorithm: { signature: 'ECDSA', key: 'P-256', digest: 'SHA-256' }, anchor_source: 'operator', aliases: [], terms, technical_block,
		trust_anchor: `${id}.pem`, default: isDefault, enabled: true,
		anchors: tsa.anchors, anchorSha256: tsa.anchors.map((a) => createHash('sha256').update(a).digest('hex'))
	};
}

/**
 * Operators: Alpha (alpha, alpha2), Beta (beta), Gamma (gamma), Delta (delta, not in default),
 * Epsilon (prohibited for public), Zeta (technical block), Eta (conditioned for public).
 */
export function makeWorld(overrides: Partial<Config> = {}, options: { timers?: Timers } = {}): World {
	const mode: DeploymentMode = overrides.deploymentMode ?? 'public';
	const dir = mkdtempSync(join(tmpdir(), 'timething-test-'));
	const tsas = Object.fromEntries(['alpha', 'alpha2', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta'].map((n) => [n, new FakeTsa(dir, n)]));
	const clock = { offset: 0, now: () => Date.now() + clock.offset };
	const calendar = { confirmed: false, commitments: [] as Bytes[] };

	const round = 1000;
	const signature = '5a'.repeat(48);
	const beaconValue: Beacon = { type: 'drand', chain: DRAND.chain, round, signature, randomness: createHash('sha256').update(fromHex(signature)).digest('hex'), time_ms: drandRoundTimeMs(round) };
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
		maxConcurrentStamps: 8, healthRetentionDays: 90, stampMode: 'instant', batchAtSeconds: [0, 15, 30, 45], maxHashesPerRequest: 100, batchMaxLeaves: 10_000, ticketRetentionHours: 24, tsaTimeoutMs: 3000, upperEdgePatienceMs: 3000, maxTimeShiftMs: 3000, corsAllowOrigins: [], deploymentMode: mode, ...overrides
	};
	const registry = new Registry([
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
	], mode);
	const container = createContainer({
		config, registry, clock,
		signer: new FileSigner(config.dataDir),
		client: new HttpTimestampClient(fetchFn, config.tsaTimeoutMs),
		beacons: [beacon],
		anchors: [new OpenTimestampsAnchor(fetchFn, 1000, [CALENDAR])],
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
