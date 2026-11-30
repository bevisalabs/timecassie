import { fromBase64, fromHex, randomBytes, toBase64, toHex, type Bytes } from '#lib/core/bytes.ts';
import { isKnownCalendar, type Fetch } from '#lib/core/external.ts';
import { bitcoinAttestations, dumpProof, loadProof, mergeNode, newProof, parseTimestamp, pendingAttestations, type OtsNode } from '#lib/core/ots.ts';
import type { Anchor } from '#lib/core/schemas.ts';
import type { AnchorService } from '../ports.ts';

const HEADERS = { Accept: 'application/vnd.opentimestamps.v1', 'User-Agent': 'timecassie/1' };
const MAX_RESPONSE_BYTES = 10_000;

/** Bitcoin anchoring through the public OpenTimestamps calendar servers. */
export class OpenTimestampsAnchor implements AnchorService {
	readonly kind = 'anchor.bitcoin' as const;
	private readonly fetchFn: Fetch;
	private readonly timeoutMs: number;
	private readonly calendars: readonly string[];

	private readonly allowedDomains: readonly string[];

	constructor(fetchFn: Fetch, timeoutMs: number, calendars: readonly string[], allowedDomains: readonly string[]) {
		this.allowedDomains = allowedDomains;
		this.fetchFn = fetchFn;
		this.timeoutMs = timeoutMs;
		this.calendars = calendars;
	}

	private async read(response: Response): Promise<Bytes> {
		if (!response.ok) throw new Error(`calendar answered ${response.status}`);
		const bytes = new Uint8Array(await response.arrayBuffer());
		if (bytes.length > MAX_RESPONSE_BYTES) throw new Error('calendar answer too large');
		return bytes;
	}

	async submit(digest: Bytes): Promise<Anchor> {
		const proof = await newProof(digest, randomBytes(16), async (commitment) => {
			const answers = await Promise.allSettled(
				this.calendars.map(async (calendar) => {
					const response = await this.fetchFn(`${calendar}/digest`, {
						method: 'POST',
						body: commitment,
						headers: HEADERS,
						signal: AbortSignal.timeout(this.timeoutMs)
					});
					return parseTimestamp(await this.read(response), commitment);
				})
			);
			return answers.filter((a): a is PromiseFulfilledResult<OtsNode> => a.status === 'fulfilled').map((a) => a.value);
		});
		return { type: 'opentimestamps', digest: toHex(digest), proof: toBase64(dumpProof(proof)) };
	}

	async upgrade(anchor: Anchor): Promise<{ anchor: Anchor; changed: boolean; anchored: boolean }> {
		const proof = await loadProof(fromBase64(anchor.proof));
		if (toHex(proof.digest) !== anchor.digest) throw new Error('proof does not belong to this digest');
		let changed = false;
		for (const pending of pendingAttestations(proof.root)) {
			if (!isKnownCalendar(pending.calendar, this.allowedDomains)) continue;
			try {
				const url = `${pending.calendar.replace(/\/+$/, '')}/timestamp/${toHex(pending.node.message)}`;
				const response = await this.fetchFn(url, { headers: HEADERS, signal: AbortSignal.timeout(this.timeoutMs * 2) });
				if (response.status === 404) continue; // not in a block yet
				changed = mergeNode(pending.node, await parseTimestamp(await this.read(response), pending.node.message)) || changed;
			} catch {
				// one unreachable calendar must not block the others
			}
		}
		return {
			anchor: changed ? { type: 'opentimestamps', digest: anchor.digest, proof: toBase64(dumpProof(proof)) } : anchor,
			changed,
			anchored: bitcoinAttestations(proof.root).length > 0
		};
	}
}

export function digestOf(anchor: Anchor): Bytes {
	return fromHex(anchor.digest);
}
