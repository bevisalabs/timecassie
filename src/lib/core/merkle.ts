/**
 * Merkle tree hashing and inclusion proofs as defined in RFC 9162 (Certificate
 * Transparency 2.0), section 2.1:
 *
 *   MTH({})       = SHA-256()
 *   MTH({d0})     = SHA-256(0x00 || d0)                      leaf hash
 *   MTH(D[n])     = SHA-256(0x01 || MTH(D[0:k]) || MTH(D[k:n])), k = largest power of 2 < n
 *
 * Inclusion paths follow section 2.1.3.1 (generation) and 2.1.3.2 (verification).
 * The 0x00 / 0x01 prefixes keep leaves and inner nodes from being confused.
 */
import { concat, equal, sha256, type Bytes } from './bytes.ts';

const LEAF = new Uint8Array([0x00]);
const NODE = new Uint8Array([0x01]);

export function leafHash(data: Uint8Array): Promise<Bytes> {
	return sha256(concat(LEAF, data));
}

export function nodeHash(left: Uint8Array, right: Uint8Array): Promise<Bytes> {
	return sha256(concat(NODE, left, right));
}

/** Largest power of two strictly smaller than n (n >= 2). */
function split(n: number): number {
	let k = 1;
	while (k * 2 < n) k *= 2;
	return k;
}

/** MTH over already computed leaf hashes. */
export async function rootOf(leaves: Bytes[]): Promise<Bytes> {
	if (leaves.length === 0) return sha256(new Uint8Array(0));
	if (leaves.length === 1) return leaves[0];
	const k = split(leaves.length);
	return nodeHash(await rootOf(leaves.slice(0, k)), await rootOf(leaves.slice(k)));
}

/** PATH(m, D[n]) over leaf hashes: the sibling hashes from leaf m up to the root. */
export async function pathOf(index: number, leaves: Bytes[]): Promise<Bytes[]> {
	if (!Number.isInteger(index) || index < 0 || index >= leaves.length) throw new Error('leaf index out of range');
	if (leaves.length === 1) return [];
	const k = split(leaves.length);
	if (index < k) return [...(await pathOf(index, leaves.slice(0, k))), await rootOf(leaves.slice(k))];
	return [...(await pathOf(index - k, leaves.slice(k))), await rootOf(leaves.slice(0, k))];
}

/** All paths at once, sharing the subtree hashes (one pass instead of one per leaf). */
export async function treeOf(leaves: Bytes[]): Promise<{ root: Bytes; paths: Bytes[][] }> {
	if (leaves.length === 0) throw new Error('a tree needs at least one leaf');
	const build = async (part: Bytes[]): Promise<{ root: Bytes; paths: Bytes[][] }> => {
		if (part.length === 1) return { root: part[0], paths: [[]] };
		const k = split(part.length);
		const [left, right] = await Promise.all([build(part.slice(0, k)), build(part.slice(k))]);
		return {
			root: await nodeHash(left.root, right.root),
			paths: [...left.paths.map((p) => [...p, right.root]), ...right.paths.map((p) => [...p, left.root])]
		};
	};
	return build(leaves);
}

/** RFC 9162 section 2.1.3.2: does `path` prove `leaf` at `index` in a tree of `size` with `root`? */
export async function verifyPath(index: number, size: number, leaf: Uint8Array, path: Uint8Array[], root: Uint8Array): Promise<boolean> {
	if (!Number.isInteger(index) || !Number.isInteger(size) || index < 0 || index >= size) return false;
	let fn = index;
	let sn = size - 1;
	let r: Uint8Array = leaf;
	for (const p of path) {
		if (sn === 0) return false;
		if (fn % 2 === 1 || fn === sn) {
			r = await nodeHash(p, r);
			if (fn % 2 === 0) {
				while (fn % 2 === 0 && fn !== 0) {
					fn = Math.floor(fn / 2);
					sn = Math.floor(sn / 2);
				}
			}
		} else {
			r = await nodeHash(r, p);
		}
		fn = Math.floor(fn / 2);
		sn = Math.floor(sn / 2);
	}
	return sn === 0 && equal(r, root);
}
