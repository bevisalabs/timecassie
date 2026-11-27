/**
 * Public third-party sources used by optional evidence layers, and the read-only lookups
 * a verifier needs. Network access is injected, so this stays usable in any runtime.
 */
import { fromHex, sha256, toHex, type Bytes } from './bytes.ts';
import type { Beacon } from './schemas.ts';

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** drand "quicknet": one publicly verifiable random value every 3 seconds. */
export const DRAND = {
	chain: '52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971',
	genesis_s: 1692803367,
	period_s: 3,
	apis: ['https://api.drand.sh', 'https://api2.drand.sh', 'https://drand.cloudflare.com']
} as const;

export function drandRoundTimeMs(round: number): number {
	return (DRAND.genesis_s + (round - 1) * DRAND.period_s) * 1000;
}

/** The parts of a beacon value that can be checked without the network. */
export async function drandConsistent(beacon: Beacon): Promise<boolean> {
	return (
		beacon.chain === DRAND.chain &&
		beacon.time_ms === drandRoundTimeMs(beacon.round) &&
		toHex(await sha256(fromHex(beacon.signature))) === beacon.randomness
	);
}

export async function drandFetch(fetchFn: Fetch, round: number | 'latest', timeoutMs = 4000): Promise<Beacon> {
	let last: unknown = new Error('no endpoint');
	for (const api of DRAND.apis) {
		try {
			const res = await fetchFn(`${api}/${DRAND.chain}/public/${round}`, { signal: AbortSignal.timeout(timeoutMs) });
			if (!res.ok) throw new Error(`status ${res.status}`);
			const body = (await res.json()) as { round: number; signature: string; randomness: string };
			const beacon: Beacon = {
				type: 'drand',
				chain: DRAND.chain,
				round: Number(body.round),
				signature: String(body.signature).toLowerCase(),
				randomness: String(body.randomness).toLowerCase(),
				time_ms: drandRoundTimeMs(Number(body.round))
			};
			if (!Number.isSafeInteger(beacon.round) || !(await drandConsistent(beacon))) throw new Error('inconsistent beacon value');
			return beacon;
		} catch (e) {
			last = e;
		}
	}
	throw new Error(`drand unreachable: ${(last as Error).message}`);
}

export const BITCOIN_EXPLORERS = ['https://blockstream.info/api', 'https://mempool.space/api'] as const;

export interface BlockHeader {
	/** Merkle root in block-header byte order. */
	merkleRoot: Bytes;
	time_ms: number;
}

/**
 * Ask every explorer for the block at `height`. All that answer must agree, and at least
 * one must answer. This trusts the explorers; a full node would remove that trust.
 */
export async function bitcoinBlockHeader(fetchFn: Fetch, height: number, explorers: readonly string[] = BITCOIN_EXPLORERS): Promise<BlockHeader> {
	const seen = new Map<string, BlockHeader>();
	for (const api of explorers) {
		try {
			const hashRes = await fetchFn(`${api}/block-height/${height}`, { signal: AbortSignal.timeout(10_000) });
			if (!hashRes.ok) continue;
			const blockHash = (await hashRes.text()).trim();
			if (!/^[0-9a-f]{64}$/.test(blockHash)) continue;
			const blockRes = await fetchFn(`${api}/block/${blockHash}`, { signal: AbortSignal.timeout(10_000) });
			if (!blockRes.ok) continue;
			const block = (await blockRes.json()) as { merkle_root: string; timestamp: number };
			if (!/^[0-9a-f]{64}$/.test(block.merkle_root) || !Number.isSafeInteger(block.timestamp)) continue;
			seen.set(`${block.merkle_root}:${block.timestamp}`, {
				merkleRoot: fromHex(block.merkle_root).reverse() as Bytes,
				time_ms: block.timestamp * 1000
			});
		} catch {
			// unreachable explorer: the others decide
		}
	}
	if (seen.size === 0) throw new Error('no block explorer reachable');
	if (seen.size > 1) throw new Error('block explorers disagree');
	return [...seen.values()][0];
}

export const OTS_CALENDARS = ['https://a.pool.opentimestamps.org', 'https://b.pool.opentimestamps.org', 'https://a.pool.eternitywall.com'] as const;

/** Upgrade requests are only sent to calendars under these domains, whatever a proof names. */
export const OTS_CALENDAR_SUFFIXES = ['.opentimestamps.org', '.eternitywall.com', '.catallaxy.com'] as const;

export function isKnownCalendar(url: string): boolean {
	try {
		const u = new URL(url);
		return u.protocol === 'https:' && OTS_CALENDAR_SUFFIXES.some((s) => u.hostname.endsWith(s));
	} catch {
		return false;
	}
}
