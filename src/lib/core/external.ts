/**
 * Lookups at public third-party sources used by the optional evidence layers. Which sources
 * are used is defined by the trust document (core/trust.ts), never here. Network access is
 * injected, so this stays usable in any runtime.
 */
import { fromHex, sha256, toHex, type Bytes } from './bytes.ts';
import type { Beacon, TrustDocument } from './schemas.ts';

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** drand chain parameters, from the trust document. */
export type DrandChain = TrustDocument['beacon']['drand'];

export function drandRoundTimeMs(chain: DrandChain, round: number): number {
	return (chain.genesis_s + (round - 1) * chain.period_s) * 1000;
}

/** The parts of a beacon value that can be checked without the network. */
export async function drandConsistent(chain: DrandChain, beacon: Beacon): Promise<boolean> {
	return (
		beacon.chain === chain.chain &&
		beacon.time_ms === drandRoundTimeMs(chain, beacon.round) &&
		toHex(await sha256(fromHex(beacon.signature))) === beacon.randomness
	);
}

export async function drandFetch(chain: DrandChain, fetchFn: Fetch, round: number | 'latest', timeoutMs = 4000): Promise<Beacon> {
	let last: unknown = new Error('no endpoint');
	for (const api of chain.endpoints) {
		try {
			const res = await fetchFn(`${api}/${chain.chain}/public/${round}`, { signal: AbortSignal.timeout(timeoutMs) });
			if (!res.ok) throw new Error(`status ${res.status}`);
			const body = (await res.json()) as { round: number; signature: string; randomness: string };
			const beacon: Beacon = {
				type: 'drand',
				chain: chain.chain,
				round: Number(body.round),
				signature: String(body.signature).toLowerCase(),
				randomness: String(body.randomness).toLowerCase(),
				time_ms: drandRoundTimeMs(chain, Number(body.round))
			};
			if (!Number.isSafeInteger(beacon.round) || !(await drandConsistent(chain, beacon))) throw new Error('inconsistent beacon value');
			return beacon;
		} catch (e) {
			last = e;
		}
	}
	throw new Error(`drand unreachable: ${(last as Error).message}`);
}

export interface BlockHeader {
	/** Merkle root in block-header byte order. */
	merkleRoot: Bytes;
	time_ms: number;
}

/**
 * Ask every explorer for the block at `height`. All that answer must agree, and at least
 * one must answer. This trusts the explorers; a full node would remove that trust.
 */
export async function bitcoinBlockHeader(fetchFn: Fetch, height: number, explorers: readonly string[]): Promise<BlockHeader> {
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

/** Upgrade requests are only sent to calendars under the allowed domains, whatever a proof names. */
export function isKnownCalendar(url: string, allowedSuffixes: readonly string[]): boolean {
	try {
		const u = new URL(url);
		return u.protocol === 'https:' && allowedSuffixes.some((s) => u.hostname.endsWith(s));
	} catch {
		return false;
	}
}
