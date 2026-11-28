/**
 * The values that are hashed and signed, for both receipt formats.
 *
 * Every hashed or signed input starts with a versioned, NUL-terminated domain tag, so a
 * value produced for one purpose or format can never be mistaken for another.
 *
 * Format "timecassie-receipt-v1":
 *   leaf          = MTH leaf ( "timecassie/v1/leaf\0" || nonce(32) || hash(32) )      RFC 9162 2.1
 *   tree.root     = MTH over all leaves of the batch
 *   pre image     = "timecassie/v1/pre\0"  || seed(32) || 0x00
 *                 | "timecassie/v1/pre\0"  || seed(32) || 0x01 || beacon randomness(32)
 *   bind image    = "timecassie/v1/bind\0" || tree.root(32) || SHA-256(pre image)(32)
 *                   || count(u16 BE) || SHA-256(pre token 1) || ... in receipt order
 *   signed data   = "timecassie/v1/receipt\0" || canonical JSON of the receipt body
 *   anchor leaf   = MTH leaf ( "timecassie/v1/anchor\0" || SHA-256(canonical JSON without "anchor") )
 *
 * The authorities stamp SHA-256(pre image) for the lower edge and SHA-256(bind image)
 * for the upper edge.
 */
import { concat, fromBase64, fromHex, sha256, u16be, utf8, type Bytes } from './bytes.ts';
import { canonicalize } from './canonical.ts';
import { leafHash } from './merkle.ts';
import type { Receipt, ReceiptBody, TokenEntry } from './schemas.ts';

const tag = (name: string) => utf8(`timecassie/v1/${name}\0`);

export function preImage(seed: Uint8Array, beaconRandomness: Uint8Array | null): Bytes {
	if (seed.length !== 32) throw new Error('seed must be 32 bytes');
	if (beaconRandomness === null) return concat(tag('pre'), seed, new Uint8Array([0]));
	if (beaconRandomness.length !== 32) throw new Error('beacon randomness must be 32 bytes');
	return concat(tag('pre'), seed, new Uint8Array([1]), beaconRandomness);
}

export async function bindImage(root: Uint8Array, preImprint: Uint8Array, pre: TokenEntry[]): Promise<Bytes> {
	if (root.length !== 32 || preImprint.length !== 32) throw new Error('root and pre imprint must be 32 bytes');
	const tokenHashes = await Promise.all(pre.map((p) => sha256(fromBase64(p.token))));
	return concat(tag('bind'), root, preImprint, u16be(pre.length), ...tokenHashes);
}

/** The leaf hash of one submitted hash. */
export function documentLeaf(nonce: Uint8Array, hash: Uint8Array): Promise<Bytes> {
	if (nonce.length !== 32 || hash.length !== 32) throw new Error('nonce and hash must be 32 bytes');
	return leafHash(concat(tag('leaf'), nonce, hash));
}

export function signedData(body: ReceiptBody): Bytes {
	return concat(tag('receipt'), utf8(canonicalize(body)));
}

export function bodyOf(receipt: Receipt): ReceiptBody {
	const { signature: _signature, anchor: _anchor, ...body } = receipt;
	return body;
}

/** SHA-256 of the receipt without its anchor: what the Bitcoin anchor commits to. */
export async function anchorDigest(receipt: Receipt): Promise<Bytes> {
	const { anchor: _anchor, ...rest } = receipt;
	return sha256(utf8(canonicalize(rest)));
}

/** The leaf of one receipt in the tree of all anchored receipts of a batch. */
export function anchorLeaf(digest: Uint8Array): Promise<Bytes> {
	if (digest.length !== 32) throw new Error('digest must be 32 bytes');
	return leafHash(concat(tag('anchor'), digest));
}

/** Both images of a receipt, recomputed from its content. */
export async function imagesOf(receipt: Receipt): Promise<{ pre: Bytes; preImprint: Bytes; bind: Bytes; bindImprint: Bytes }> {
	const pre = preImage(fromHex(receipt.seed), receipt.beacon ? fromHex(receipt.beacon.randomness) : null);
	const preImprint = await sha256(pre);
	const bind = await bindImage(fromHex(receipt.tree.root), preImprint, receipt.pre);
	return { pre, preImprint, bind, bindImprint: await sha256(bind) };
}

/** The submitted hashes of a receipt. */
export function hashesOf(receipt: Receipt): string[] {
	return receipt.hashes.map((h) => h.hash);
}

export function iso(ms: number): string {
	return new Date(ms).toISOString();
}
