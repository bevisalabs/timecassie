/**
 * Receipt verification. Runs offline by default; network lookups (beacon round, Bitcoin
 * block) are opt-in through `online`, each separately. The result is a list of checks, each saying which part of the
 * receipt was examined and what that part attests, so a UI or CLI can explain it.
 *
 * The verifier trusts only what it is given in `trust`: the authorities it accepts, their
 * operators and pinned anchors. Nothing the receipt says about itself is taken on faith.
 */
import { equal, fromBase64, fromHex, toHex, type Bytes } from './bytes.ts';
import { bitcoinBlockHeader, drandConsistent, drandFetch, type Fetch } from './external.ts';
import { bitcoinAttestations, loadProof, pendingAttestations } from './ots.ts';
import { bestWindow, computeWindow, effectiveAccuracy, tokenBounds, type Vote } from './policy.ts';
import type { StatedAccuracy, VerifierSources } from './trust.ts';
import { verifyPath } from './merkle.ts';
import { blindHash } from './blind.ts';
import { anchorDigest, anchorLeaf, bodyOf, documentLeaf, hashesOf, imagesOf, signedData } from './receipt.ts';
import { TokenError, verifyToken, type VerifiedToken } from './rfc3161.ts';
import { Receipt, type Quality } from './schemas.ts';

export interface TrustedAuthority {
	operator: string;
	anchors: Uint8Array[];
	name?: string;
	quality?: Quality;
	country?: string;
	/** Accuracy the authority states in its documents (trust document); none: null. */
	documented_accuracy?: StatedAccuracy | null;
}
export type TrustList = ReadonlyMap<string, TrustedAuthority>;

export type Part = 'format' | 'document' | 'batch' | 'lower' | 'upper' | 'window' | 'beacon' | 'anchor' | 'service';
export type CheckStatus = 'ok' | 'fail' | 'info';

export interface Check {
	part: Part;
	status: CheckStatus;
	/** Translation key suffix, see i18n catalogs under "check.". */
	code: string;
	params?: Record<string, string | number>;
	authority?: string;
	token?: VerifiedToken;
	/** The salt step for one file: its SHA-256, the salt, and the blinded hash it gives. */
	blinding?: { file_hash: string; salt: string; blinded: string };
}

export interface Report {
	valid: boolean;
	checks: Check[];
	receipt: Receipt | null;
	window: { not_before_ms: number; not_after_ms: number; quorum: number } | null;
	imprints: { pre: string; bind: string } | null;
	operators: { lower: number; upper: number };
	qualified: { lower: number; upper: number };
	anchor: { state: 'none' | 'pending' | 'unchecked' | 'confirmed' | 'invalid'; height?: number; block_time_ms?: number };
}

export interface VerifyOptions {
	trust: TrustList;
	/** Beacon chain and block explorers, from the verifier's trust document (core/trust.ts verifierSourcesOf). */
	sources: VerifierSources;
	/** The verifier's own quorum. Defaults to the quorum the receipt was requested with. */
	quorum?: number;
	/** SHA-256 of the document, hex, to confirm the receipt covers it. */
	documentHash?: string;
	/** Several documents at once; each must be covered by the receipt. */
	documentHashes?: string[];
	/**
	 * Blinding salt (hex) from the receipt file. With it, the document hashes are the files'
	 * plain SHA-256 values; the verifier computes the blinded hashes itself and reports the step.
	 */
	salt?: string;
	/** Ed25519 public key the verifier expects the service to have, hex. */
	serviceKey?: string;
	/**
	 * Network lookups, each one separately: compare the beacon round with the drand network,
	 * and the Bitcoin attestation with block explorers. Both default to true when given.
	 */
	online?: { fetch: Fetch; beacon?: boolean; anchor?: boolean };
	/**
	 * Called with the results so far whenever a part starts (`running`) and once at the end
	 * (`running: null`), so a UI can show each result as soon as it is known.
	 */
	onProgress?: (report: Report, running: Part | null) => void;
}

async function verifyEd25519(publicKey: Bytes, signature: Bytes, data: Bytes): Promise<boolean> {
	try {
		const key = await crypto.subtle.importKey('raw', publicKey, { name: 'Ed25519' }, false, ['verify']);
		return await crypto.subtle.verify({ name: 'Ed25519' }, key, signature, data);
	} catch {
		return false;
	}
}

export async function verifyReceipt(input: unknown, options: VerifyOptions): Promise<Report> {
	const checks: Check[] = [];
	const report: Report = {
		valid: false,
		checks,
		receipt: null,
		window: null,
		imprints: null,
		operators: { lower: 0, upper: 0 },
		qualified: { lower: 0, upper: 0 },
		anchor: { state: 'none' }
	};

	const progress = (running: Part | null) => options.onProgress?.({ ...report, checks: [...checks] }, running);
	const beaconOnline = options.online && options.online.beacon !== false ? options.online.fetch : null;
	const anchorOnline = options.online && options.online.anchor !== false ? options.online.fetch : null;

	const parsed = Receipt.safeParse(input);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		checks.push({ part: 'format', status: 'fail', code: 'format_invalid', params: { where: issue.path.join('.') || '(root)', why: issue.message } });
		progress(null);
		return report;
	}
	const receipt = parsed.data;
	report.receipt = receipt;
	checks.push({ part: 'format', status: 'ok', code: 'format_ok', params: { version: receipt.version } });

	// Documents: every given one must be among the receipt's hashes.
	progress('document');
	const covered = hashesOf(receipt);
	const files = [...(options.documentHashes ?? []), ...(options.documentHash === undefined ? [] : [options.documentHash])].map((h) => h.toLowerCase());
	const salt = options.salt?.toLowerCase();
	const given: string[] = [];
	if (salt !== undefined && !/^[0-9a-f]{64}$/.test(salt)) {
		checks.push({ part: 'document', status: 'fail', code: 'blinding_salt_invalid' });
	} else if (salt !== undefined) {
		// Salt step (core/blind.ts): the receipt holds SHA-256("timecassie/v1/blind\0" || salt || file hash).
		for (const file_hash of files) {
			const blinded = await blindHash(salt, file_hash);
			given.push(blinded);
			checks.push({ part: 'document', status: 'ok', code: 'document_blinded', params: { file_hash, blinded }, blinding: { file_hash, salt, blinded } });
		}
		if (files.length === 0) checks.push({ part: 'document', status: 'info', code: 'document_salted', params: { count: covered.length } });
	} else {
		given.push(...files);
	}
	if (files.length === 0) {
		checks.push({ part: 'document', status: 'info', code: 'document_not_given', params: { hash: covered.join(', '), count: covered.length } });
	}
	for (const hash of given) {
		const at = covered.indexOf(hash);
		if (at >= 0) checks.push({ part: 'document', status: 'ok', code: 'document_match', params: { hash, position: at + 1, count: covered.length } });
		else checks.push({ part: 'document', status: 'fail', code: 'document_mismatch', params: { hash: covered.join(', '), actual: hash } });
	}

	// Batch: every hash of the receipt must lead to the root the authorities attested.
	progress('batch');
	const root = fromHex(receipt.tree.root);
	for (const leaf of receipt.hashes) {
		const ok = await verifyPath(leaf.index, receipt.tree.size, await documentLeaf(fromHex(leaf.nonce), fromHex(leaf.hash)), leaf.path.map(fromHex), root);
		checks.push({
			part: 'batch',
			status: ok ? 'ok' : 'fail',
			code: ok ? (receipt.tree.size === 1 ? 'batch_single' : 'batch_path_ok') : 'batch_path_bad',
			params: { hash: leaf.hash, position: leaf.index + 1, size: receipt.tree.size }
		});
	}

	// Tokens on both edges
	const images = await imagesOf(receipt);
	report.imprints = { pre: toHex(images.preImprint), bind: toHex(images.bindImprint) };
	const operatorOf = (id: string) => options.trust.get(id)?.operator;
	const votes: Record<'lower' | 'upper', Vote[]> = { lower: [], upper: [] };
	for (const [part, entries, data] of [
		['lower', receipt.pre, images.pre],
		['upper', receipt.post, images.bind]
	] as const) {
		const seen = new Set<string>();
		const qualifiedOperators = new Set<string>();
		for (const entry of entries) {
			progress(part);
			const authority = options.trust.get(entry.authority);
			if (!authority) {
				checks.push({ part, status: 'info', code: 'token_untrusted', authority: entry.authority });
				continue;
			}
			if (seen.has(entry.authority)) {
				checks.push({ part, status: 'fail', code: 'token_duplicate', authority: entry.authority });
				continue;
			}
			seen.add(entry.authority);
			try {
				const token = await verifyToken({ token: fromBase64(entry.token), data, anchors: authority.anchors });
				// Time and step are read from the token; the accuracy may never be narrower than the token states.
				const narrower = token.accuracy_ms !== null && (entry.accuracy_ms === null || entry.accuracy_ms < token.accuracy_ms);
				if (token.time_ms !== entry.time_ms || token.resolution_ms !== entry.resolution_ms || narrower) {
					checks.push({ part, status: 'fail', code: 'token_time_mismatch', authority: entry.authority, token });
					continue;
				}
				// The verifier applies the accuracy of its own trust document, not the issuer's claim.
				const own = effectiveAccuracy(token.accuracy_ms, authority.documented_accuracy ?? null);
				if (own.accuracy_ms !== entry.accuracy_ms || own.accuracy_source !== entry.accuracy_source) {
					checks.push({ part, status: 'info', code: 'token_accuracy_differs', authority: entry.authority, params: { stated: entry.accuracy_ms ?? 'none', own: own.accuracy_ms ?? 'none' } });
				}
				// The lower edge counts each token's earliest possible moment, the upper edge its latest.
				const bounds = tokenBounds({ ...token, ...own });
				votes[part].push({ authority: entry.authority, time_ms: part === 'lower' ? bounds.earliest_ms : bounds.latest_ms });
				if (authority.quality === 'qualified') qualifiedOperators.add(authority.operator);
				checks.push({ part, status: 'ok', code: part === 'lower' ? 'token_lower_ok' : 'token_upper_ok', authority: entry.authority, token, params: { time_ms: token.time_ms, accuracy_ms: own.accuracy_ms ?? 'none', accuracy_source: own.accuracy_source } });
			} catch (e) {
				const code = e instanceof TokenError ? e.code : 'malformed';
				checks.push({ part, status: 'fail', code: 'token_bad', authority: entry.authority, params: { reason: code } });
			}
		}
		report.operators[part] = new Set(votes[part].map((v) => operatorOf(v.authority))).size;
		report.qualified[part] = qualifiedOperators.size;
	}

	// Window under the verifier's quorum
	progress('window');
	const quorum = options.quorum ?? receipt.request.quorum;
	const window = computeWindow(votes.lower, votes.upper, quorum, operatorOf);
	if (!window) {
		checks.push({ part: 'window', status: 'fail', code: 'quorum_not_reached', params: { quorum, lower: report.operators.lower, upper: report.operators.upper } });
	} else {
		report.window = { ...window, quorum };
		const ordered = window.not_before_ms <= window.not_after_ms;
		checks.push({ part: 'window', status: ordered ? 'ok' : 'fail', code: ordered ? 'window_ok' : 'window_out_of_order', params: { quorum, not_before_ms: window.not_before_ms, not_after_ms: window.not_after_ms } });
	}
	// What the service wrote into the receipt must follow from the tokens it contains.
	const stated = bestWindow(votes.lower, votes.upper, receipt.request.quorum, operatorOf);
	const statedOk =
		stated !== null &&
		stated.not_before_ms === receipt.window.not_before_ms &&
		stated.not_after_ms === receipt.window.not_after_ms &&
		stated.quorum === receipt.window.quorum &&
		stated.quorum_met === receipt.window.quorum_met;
	checks.push({ part: 'window', status: statedOk ? 'ok' : 'info', code: statedOk ? 'window_claim_ok' : 'window_claim_differs' });

	// Beacon (optional)
	progress('beacon');
	if (!receipt.beacon) {
		checks.push({ part: 'beacon', status: 'info', code: 'beacon_absent' });
	} else if (!(await drandConsistent(options.sources.drand, receipt.beacon))) {
		checks.push({ part: 'beacon', status: 'fail', code: 'beacon_inconsistent' });
	} else if (window && receipt.beacon.time_ms > window.not_after_ms) {
		checks.push({ part: 'beacon', status: 'fail', code: 'beacon_after_window', params: { round: receipt.beacon.round } });
	} else if (!beaconOnline) {
		checks.push({ part: 'beacon', status: 'info', code: 'beacon_unchecked', params: { round: receipt.beacon.round, time_ms: receipt.beacon.time_ms } });
	} else {
		try {
			const live = await drandFetch(options.sources.drand, beaconOnline, receipt.beacon.round);
			const same = live.signature === receipt.beacon.signature;
			checks.push({ part: 'beacon', status: same ? 'ok' : 'fail', code: same ? 'beacon_online_ok' : 'beacon_online_mismatch', params: { round: receipt.beacon.round, time_ms: receipt.beacon.time_ms } });
		} catch {
			checks.push({ part: 'beacon', status: 'info', code: 'beacon_unreachable', params: { round: receipt.beacon.round } });
		}
	}

	progress('anchor');
	// Bitcoin anchor (optional): the proof commits to the root of all anchored receipts of
	// the batch, and a path leads from this receipt's digest there.
	if (!receipt.anchor) {
		checks.push({ part: 'anchor', status: 'info', code: 'anchor_absent' });
	} else {
		try {
			const proof = await loadProof(fromBase64(receipt.anchor.proof));
			const digest = await anchorDigest(receipt);
			const a = receipt.anchor;
			const committed =
				a.digest === toHex(digest) && equal(proof.digest, fromHex(a.root)) && (await verifyPath(a.index, a.size, await anchorLeaf(digest), a.path.map(fromHex), fromHex(a.root)));
			if (!committed) {
				report.anchor = { state: 'invalid' };
				checks.push({ part: 'anchor', status: 'fail', code: 'anchor_commit_bad' });
			} else {
				checks.push({ part: 'anchor', status: 'ok', code: 'anchor_commit_ok' });
				const blocks = bitcoinAttestations(proof.root);
				if (blocks.length === 0) {
					report.anchor = { state: 'pending' };
					checks.push({ part: 'anchor', status: 'info', code: 'anchor_pending', params: { calendars: pendingAttestations(proof.root).length } });
				} else if (!anchorOnline) {
					report.anchor = { state: 'unchecked', height: blocks[0].height };
					checks.push({ part: 'anchor', status: 'info', code: 'anchor_unchecked', params: { height: blocks[0].height } });
				} else {
					for (const block of blocks) {
						try {
							const header = await bitcoinBlockHeader(anchorOnline, block.height, options.sources.block_explorers);
							const match = equal(header.merkleRoot, block.merkleRoot);
							if (match && (report.anchor.state !== 'confirmed' || header.time_ms < (report.anchor.block_time_ms ?? Infinity))) {
								report.anchor = { state: 'confirmed', height: block.height, block_time_ms: header.time_ms };
							}
							if (!match && report.anchor.state !== 'confirmed') report.anchor = { state: 'invalid', height: block.height };
							checks.push({ part: 'anchor', status: match ? 'ok' : 'fail', code: match ? 'anchor_block_ok' : 'anchor_block_bad', params: { height: block.height, time_ms: header.time_ms } });
						} catch {
							if (report.anchor.state === 'none') report.anchor = { state: 'unchecked', height: block.height };
							checks.push({ part: 'anchor', status: 'info', code: 'anchor_explorer_error', params: { height: block.height } });
						}
					}
				}
			}
		} catch {
			report.anchor = { state: 'invalid' };
			checks.push({ part: 'anchor', status: 'fail', code: 'anchor_unreadable' });
		}
	}

	// Service acknowledgement: who issued the receipt. Last, because it is not time evidence.
	progress('service');
	const signatureOk = await verifyEd25519(fromHex(receipt.service.public_key), fromHex(receipt.signature), signedData(bodyOf(receipt)));
	checks.push({ part: 'service', status: signatureOk ? 'ok' : 'fail', code: signatureOk ? 'service_signature_ok' : 'service_signature_bad', params: { key: receipt.service.public_key } });
	checks.push({ part: 'service', status: 'info', code: 'service_software', params: { version: receipt.service.software.version } });
	if (options.serviceKey === undefined) {
		checks.push({ part: 'service', status: 'info', code: 'service_key_unpinned' });
	} else {
		const pinned = options.serviceKey.toLowerCase() === receipt.service.public_key;
		checks.push({ part: 'service', status: pinned ? 'ok' : 'fail', code: pinned ? 'service_key_pinned' : 'service_key_mismatch' });
	}

	report.valid = checks.every((c) => c.status !== 'fail') && report.window !== null;
	progress(null);
	return report;
}
