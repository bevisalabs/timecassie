/**
 * Issues receipts. One code path for both modes: a batch is a set of requests attested
 * together (in instant mode, a batch of one request). Orchestration only: every rule lives
 * in core, every outside system behind a port.
 *
 * Per batch:
 *   1. every submitted hash becomes a leaf (fresh random nonce each) of one Merkle tree;
 *   2. the authorities selected by any request sign the lower edge (a fresh random value);
 *   3. they sign the upper edge over the tree root bound to all lower-edge tokens;
 *   4. each request gets its own receipt: its leaves with their paths, all lower-edge
 *      tokens (they are part of what the upper edge signed), the upper-edge tokens of its
 *      own selection, its own window and quorum, signed by the service;
 *   5. optional evidence is taken once per batch: one drand round, one Bitcoin anchor over
 *      a second tree of the anchored receipts.
 */
import { fromHex, randomBytes, sha256, toHex, type Bytes } from '#lib/core/bytes.ts';
import { treeOf, verifyPath } from '#lib/core/merkle.ts';
import { SelectionError, bestWindow, operatorsOf, resolveSelection, timeShifted, tokenBounds, type Vote } from '#lib/core/policy.ts';
import { anchorDigest, anchorLeaf, bindImage, bodyOf, documentLeaf, preImage, signedData } from '#lib/core/receipt.ts';
import {
	RECEIPT_VERSION,
	type Beacon,
	type EvidenceKind,
	type Receipt,
	type ReceiptBody,
	type StampRequest,
	type TokenEntry
} from '#lib/core/schemas.ts';
import type { AnchorService, Authority, BeaconSource, Clock, Signer, Stamped, TimestampClient } from '../ports.ts';
import type { Registry } from './registry.ts';

export class StampError extends Error {
	readonly status: 422 | 503;
	constructor(status: 422 | 503, message: string) {
		super(message);
		this.status = status;
	}
}

export interface StampDeps {
	registry: Registry;
	/** Program version, recorded in every receipt (signed). */
	version: string;
	client: TimestampClient;
	signer: Signer;
	clock: Clock;
	beacons: BeaconSource[];
	anchors: AnchorService[];
	upperEdgePatienceMs: number;
	lowerEdgePatienceMs: number;
	maxTimeShiftMs: number;
	maxHashesPerRequest: number;
	/** Run-time availability: proven too far off in the latest probe. */
	/** Why an authority is left out right now (health.ts pauseReason), if it is. */
	pauseReason: (id: string) => 'time_shift' | 'rate_limited' | null;
	/** Requests an authority's budget still allows now (budget.ts); a stamp needs two. */
	budgetAvailable: (id: string) => number;
}

/** A validated request, ready to join a batch. */
export interface Prepared {
	hashes: string[];
	selection: string[];
	quorum: number;
	onShortfall: StampRequest['on_shortfall'];
	evidence: EvidenceKind[];
	receivedMs: number;
}

export type Outcome = { receipt: Receipt } | { error: StampError };

/** Why the service clock cannot be used for stamping, or null (fail closed). */
function clockProblem(clock: Clock): string | null {
	return clock.status().synced ? null : 'the service clock is not confirmed by its time sources; stamping is paused';
}

export class StampService {
	private readonly deps: StampDeps;

	constructor(deps: StampDeps) {
		this.deps = deps;
	}

	get evidenceAvailable(): EvidenceKind[] {
		return [...this.deps.beacons.map((b) => b.kind), ...this.deps.anchors.map((a) => a.kind)];
	}

	/** Check a request without doing any outside work. Throws StampError (422) when it cannot be served. */
	prepare(request: StampRequest): Prepared {
		const { registry, clock } = this.deps;
		const unsynced = clockProblem(clock);
		if (unsynced) throw new StampError(503, unsynced);
		const hashes = request.hashes ?? (request.hash === undefined ? [] : [request.hash]);
		if (hashes.length === 0) throw new StampError(422, 'send either hash or hashes');
		if (hashes.length > this.deps.maxHashesPerRequest) throw new StampError(422, `at most ${this.deps.maxHashesPerRequest} hashes per request`);
		let selection: string[];
		try {
			selection = resolveSelection(request, new Set(registry.authorities.keys()), registry.memberMap(), (id) => {
				const availability = registry.availabilityOf(id);
				if (availability === 'terms') return 'unavailable: its terms and conditions do not allow this use';
				if (availability === 'weak_algorithm') return 'unavailable: weak hashing algorithm';
				const paused = this.deps.pauseReason(id);
				if (paused === 'time_shift') return `unavailable: too much time shift (>${this.deps.maxTimeShiftMs / 1000} s)`;
				if (paused === 'rate_limited') return 'unavailable: it refused our requests (rate limited); it is used again after a successful check';
				if (this.deps.budgetAvailable(id) < 2) return 'unavailable: the request budget for this authority is used up for now';
				return null;
			});
			// Members of groups that are paused (time shift, rate limited, budget) are left out.
			selection = selection.filter((id) => this.deps.pauseReason(id) === null && this.deps.budgetAvailable(id) >= 2);
			if (selection.length === 0) throw new SelectionError('every selected authority is currently unavailable (time shift, rate limit or request budget)');
		} catch (e) {
			throw new StampError(422, (e as Error).message);
		}
		const independent = operatorsOf(selection, registry.operatorOf).size;
		if (request.quorum > independent) {
			throw new StampError(422, `quorum ${request.quorum} cannot be reached: the selection has ${independent} independent operator(s)`);
		}
		const evidence = [...new Set(request.evidence)].sort();
		for (const kind of evidence) {
			if (!this.evidenceAvailable.includes(kind)) throw new StampError(422, `evidence "${kind}" is not available on this server`);
		}
		return { hashes, selection, quorum: request.quorum, onShortfall: request.on_shortfall, evidence, receivedMs: clock.now() };
	}

	/** Instant mode: a batch of one request. */
	async create(request: StampRequest): Promise<Receipt> {
		const [outcome] = await this.issue([this.prepare(request)], this.deps.clock.now());
		if ('error' in outcome) throw outcome.error;
		return outcome.receipt;
	}

	/**
	 * Ask authorities in parallel. Resolves when `enoughOperators` independent operators have
	 * answered, when all are done, or when patience runs out.
	 */
	private gather(authorities: Authority[], data: Bytes, patienceMs: number, enoughOperators: number | null): Promise<Stamped[]> {
		const { client, clock, maxTimeShiftMs, registry } = this.deps;
		return new Promise((resolve) => {
			const results: Stamped[] = [];
			let settled = 0;
			const finish = () => {
				clearTimeout(timer);
				resolve([...results].sort((a, b) => a.entry.authority.localeCompare(b.entry.authority)));
			};
			const timer = setTimeout(finish, patienceMs);
			if (authorities.length === 0) finish();
			for (const authority of authorities) {
				const sent = clock.now();
				const u = clock.status().uncertainty_ms ?? 0;
				client
					.stamp(authority, data)
					.then((stamped) => {
						// An answer that proves the authority's clock too far from ours is left out.
						// Our own clock's uncertainty widens the range, so it never counts as the authority's shift.
						if (!timeShifted(stamped.entry, sent - u, clock.now() + u, maxTimeShiftMs)) results.push(stamped);
					})
					.catch(() => undefined)
					.finally(() => {
						settled++;
						const answered = operatorsOf(results.map((r) => r.entry.authority), registry.operatorOf).size;
						if (settled === authorities.length || (enoughOperators !== null && answered >= enoughOperators)) finish();
					});
			}
		});
	}

	/** Attest a batch. Returns one outcome per request, in the same order. */
	async issue(batch: Prepared[], closedMs: number): Promise<Outcome[]> {
		const { registry, signer, clock } = this.deps;
		if (batch.length === 0) return [];
		// The clock is checked again at issue time: in batched mode it may have changed since prepare.
		const unsynced = clockProblem(clock);
		if (unsynced) return batch.map(() => ({ error: new StampError(503, unsynced) }));
		const clockAtIssue = clock.status();

		// 1. Leaves in random order, so a leaf's position says nothing about arrival order.
		const leaves = batch.flatMap((p, request) => p.hashes.map((hash) => ({ request, hash, nonce: randomBytes(32) })));
		for (let i = leaves.length - 1; i > 0; i--) {
			const j = randomBytes(4).reduce((n, b) => n * 256 + b, 0) % (i + 1);
			[leaves[i], leaves[j]] = [leaves[j], leaves[i]];
		}
		const tree = await treeOf(await Promise.all(leaves.map((l) => documentLeaf(l.nonce, fromHex(l.hash)))));

		// 2. Lower edge, from every authority any request selected.
		const union = [...new Set(batch.flatMap((p) => p.selection))].sort();
		const authorities = union.map((id) => registry.authorities.get(id)!);
		let beacon: Beacon | undefined;
		const beaconSource = this.deps.beacons.find((b) => batch.some((p) => p.evidence.includes(b.kind)));
		if (beaconSource) {
			try {
				beacon = await beaconSource.current();
			} catch {
				beacon = undefined; // requests that asked for it fail below
			}
		}
		const seed = randomBytes(32);
		const pre = preImage(seed, beacon ? fromHex(beacon.randomness) : null);
		const single = batch.length === 1 ? batch[0] : null;
		const enough = single ? Math.min(operatorsOf(single.selection, registry.operatorOf).size, single.quorum + 1) : null;
		const lower = await this.gather(authorities, pre, this.deps.lowerEdgePatienceMs, enough);
		const preEntries: TokenEntry[] = lower.map((s) => s.entry);

		// 3. Upper edge over the root.
		const bind = await bindImage(tree.root, await sha256(pre), preEntries);
		const upper = await this.gather(authorities, bind, this.deps.upperEdgePatienceMs, null);
		// The lower edge counts each token's earliest possible moment, the upper edge its latest.
		const lowerVotes = (entries: TokenEntry[]): Vote[] => entries.map((e) => ({ authority: e.authority, time_ms: tokenBounds(e).earliest_ms }));
		const upperVotes = (entries: TokenEntry[]): Vote[] => entries.map((e) => ({ authority: e.authority, time_ms: tokenBounds(e).latest_ms }));

		// 4. One receipt per request.
		const outcomes: Outcome[] = [];
		for (const [index, p] of batch.entries()) {
			if (p.evidence.includes('beacon.drand') && !beacon) {
				outcomes.push({ error: new StampError(503, 'the requested beacon is not reachable') });
				continue;
			}
			const postEntries = upper.map((s) => s.entry).filter((e) => p.selection.includes(e.authority));
			const window = bestWindow(lowerVotes(preEntries), upperVotes(postEntries), p.quorum, registry.operatorOf);
			if (!window || preEntries.length === 0 || postEntries.length === 0) {
				outcomes.push({ error: new StampError(503, 'no selected timestamp authority answered on at least one edge') });
				continue;
			}
			if (!window.quorum_met && p.onShortfall === 'fail') {
				outcomes.push({ error: new StampError(503, `only ${window.quorum} of the requested ${p.quorum} independent operators answered`) });
				continue;
			}
			const own = leaves.map((l, i) => ({ l, i })).filter(({ l }) => l.request === index);
			const body: ReceiptBody = {
				version: RECEIPT_VERSION,
				hash_alg: 'sha256',
				hashes: own.map(({ l, i }) => ({ hash: l.hash, nonce: toHex(l.nonce), index: i, path: tree.paths[i].map(toHex) })),
				tree: { size: leaves.length, root: toHex(tree.root), closed_ms: closedMs },
				request: { quorum: p.quorum, authorities: p.selection, on_shortfall: p.onShortfall, evidence: p.evidence },
				seed: toHex(seed),
				...(beacon ? { beacon } : {}),
				pre: preEntries,
				post: postEntries,
				window,
				service: {
					public_key: signer.publicKeyHex,
					software: { name: 'timecassie', version: this.deps.version },
					trust_document: registry.digest,
					clock: { uncertainty_ms: clockAtIssue.uncertainty_ms ?? 0, ntp_operators: clockAtIssue.ntp_operators, roughtime_operators: clockAtIssue.roughtime_operators },
					received_ms: p.receivedMs,
					responded_ms: clock.now()
				}
			};
			outcomes.push({ receipt: { ...body, signature: toHex(await signer.sign(signedData(body))) } });
		}

		// 5. One Bitcoin anchor for all receipts of the batch that asked for it.
		const anchorService = this.deps.anchors[0];
		const anchored = outcomes.map((o, i) => ({ o, p: batch[i] })).filter((x): x is { o: { receipt: Receipt }; p: Prepared } => 'receipt' in x.o && x.p.evidence.includes('anchor.bitcoin'));
		if (anchored.length > 0 && anchorService) {
			const digests = await Promise.all(anchored.map(({ o }) => anchorDigest(o.receipt)));
			const anchorTree = await treeOf(await Promise.all(digests.map(anchorLeaf)));
			try {
				const proof = await anchorService.submit(anchorTree.root);
				anchored.forEach(({ o }, i) => {
					o.receipt.anchor = { type: 'opentimestamps', digest: toHex(digests[i]), index: i, size: anchored.length, path: anchorTree.paths[i].map(toHex), root: toHex(anchorTree.root), proof: proof.proof };
				});
			} catch {
				for (const { o } of anchored) {
					const at = outcomes.indexOf(o);
					outcomes[at] = { error: new StampError(503, 'the requested anchor could not be submitted') };
				}
			}
		}
		return outcomes;
	}

	/** Complete a pending anchor. Stateless: works on any receipt whose anchor commits to it. */
	async upgrade(receipt: Receipt): Promise<{ receipt: Receipt; changed: boolean; anchored: boolean }> {
		const anchor = receipt.anchor;
		if (!anchor) throw new StampError(422, 'this receipt has no anchor');
		const digest = await anchorDigest(receipt);
		const commits = anchor.digest === toHex(digest) && (await verifyPath(anchor.index, anchor.size, await anchorLeaf(digest), anchor.path.map(fromHex), fromHex(anchor.root)));
		if (!commits) throw new StampError(422, 'the anchor does not commit to this receipt');
		const service = this.deps.anchors[0];
		if (!service) throw new StampError(503, 'anchoring is not available on this server');
		let result;
		try {
			result = await service.upgrade({ type: 'opentimestamps', digest: anchor.root, proof: anchor.proof });
		} catch {
			throw new StampError(422, 'the anchor proof cannot be read');
		}
		const upgraded = { ...anchor, proof: result.anchor.proof };
		return { receipt: { ...bodyOf(receipt), signature: receipt.signature, anchor: upgraded }, changed: result.changed, anchored: result.anchored };
	}
}
