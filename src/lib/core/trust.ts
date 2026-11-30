/**
 * The trust document (config/services.json): every authority, anchor, beacon, calendar and
 * time source this instance trusts or contacts. Isomorphic, so the server, the CLI and the
 * in-browser verifier read the same document.
 *
 *   digest    = SHA-256( "timecassie/v1/trust\0" || canonical JSON of the document )
 *   signature = Ed25519( service key, same bytes )
 *
 * Canonical JSON makes the digest independent of formatting. Receipts record the digest.
 */
import { concat, fromBase64, fromHex, sha256, toHex, utf8, type Bytes } from './bytes.ts';
import { canonicalize } from './canonical.ts';
import type { DrandChain } from './external.ts';
import { SignedTrustDocument, TrustDocument, type ClockStatement, type RegistryEntry } from './schemas.ts';
import type { TrustList } from './verify.ts';

export const TRUST_FORMAT = 'timecassie-trust-v1';

export function trustBytes(doc: TrustDocument): Bytes {
	return concat(utf8('timecassie/v1/trust\0'), utf8(canonicalize(doc)));
}

export async function trustDigest(doc: TrustDocument): Promise<string> {
	return toHex(await sha256(trustBytes(doc)));
}

/**
 * Parse and check a trust document: schema, and every anchor against its recorded SHA-256.
 * Throws with the first problem (fail closed).
 */
export async function parseTrustDocument(input: unknown): Promise<TrustDocument> {
	const parsed = TrustDocument.safeParse(input);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		throw new Error(`trust document: ${issue.path.join('.')}: ${issue.message}`);
	}
	for (const a of parsed.data.authorities) {
		for (const anchor of a.trust_anchors) {
			if (toHex(await sha256(fromBase64(anchor.der))) !== anchor.sha256) throw new Error(`trust document: ${a.id}: anchor sha256 does not match its certificate`);
		}
	}
	return parsed.data;
}

/** A stated accuracy and where it was stated. */
export interface StatedAccuracy {
	accuracy_ms: number;
	source: ClockStatement['source'];
}

/**
 * The accuracy an authority states for its clock in its documents (policy or binding
 * regulation), the largest if several. null when it states none: nothing is assumed.
 */
export function documentedAccuracy(statements: readonly ClockStatement[]): StatedAccuracy | null {
	let best: StatedAccuracy | null = null;
	for (const s of statements) {
		if (s.source === 'token') continue;
		if (!best || s.accuracy_ms > best.accuracy_ms) best = { accuracy_ms: s.accuracy_ms, source: s.source };
	}
	return best;
}

/** Everything stated, observed token values included: what the authority lists show. */
export function statedAccuracy(statements: readonly ClockStatement[]): StatedAccuracy | null {
	let best: StatedAccuracy | null = null;
	for (const s of statements) if (!best || s.accuracy_ms > best.accuracy_ms) best = { accuracy_ms: s.accuracy_ms, source: s.source };
	return best;
}

/** The external sources a verifier consults. */
export interface VerifierSources {
	drand: DrandChain;
	block_explorers: readonly string[];
}

export function verifierSourcesOf(doc: TrustDocument): VerifierSources {
	return { drand: doc.beacon.drand, block_explorers: doc.anchoring.opentimestamps.block_explorers };
}

/** The verifier's view of the document: enabled authorities only. */
export function trustListOf(doc: TrustDocument): TrustList {
	return new Map(
		doc.authorities
			.filter((a) => a.enabled)
			.map((a: RegistryEntry) => [
				a.id,
				{
					operator: a.operator,
					anchors: a.trust_anchors.map((t) => fromBase64(t.der)),
					name: a.name,
					quality: a.quality,
					country: a.country,
					documented_accuracy: documentedAccuracy(a.clock.statements)
				}
			])
	);
}

/**
 * Check a published, signed trust document: schema, anchors, digest and signature. With
 * `publicKey` (hex), the document must be signed by that service key. Throws on any problem.
 */
export async function verifySignedTrust(input: unknown, publicKey?: string): Promise<TrustDocument> {
	const parsed = SignedTrustDocument.safeParse(input);
	if (!parsed.success) throw new Error('signed trust document: malformed');
	const signed = parsed.data;
	const document = await parseTrustDocument(signed.document);
	if (publicKey !== undefined && publicKey.toLowerCase() !== signed.public_key) throw new Error('signed trust document: other service key');
	const bytes = trustBytes(document);
	if (toHex(await sha256(bytes)) !== signed.digest) throw new Error('signed trust document: digest mismatch');
	let ok = false;
	try {
		const key = await crypto.subtle.importKey('raw', fromHex(signed.public_key), { name: 'Ed25519' }, false, ['verify']);
		ok = await crypto.subtle.verify({ name: 'Ed25519' }, key, fromHex(signed.signature), bytes);
	} catch {
		ok = false;
	}
	if (!ok) throw new Error('signed trust document: signature invalid');
	return document;
}
