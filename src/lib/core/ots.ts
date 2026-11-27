/**
 * OpenTimestamps proofs (the .ots file format): read, write, merge, and find attestations.
 *
 * A proof is a tree. Each node holds a message, attestations about that message, and
 * operations that lead to further nodes. Following operations from the file digest ends
 * at a Bitcoin block's merkle root (a finished proof) or at a calendar's promise to
 * provide that path later (a pending proof).
 *
 * Supported operations are the ones Bitcoin proofs use: sha256, append, prepend.
 * Anything else is rejected.
 */
import { concat, equal, sha256, type Bytes } from './bytes.ts';

const MAGIC = new Uint8Array([
	0x00, 0x4f, 0x70, 0x65, 0x6e, 0x54, 0x69, 0x6d, 0x65, 0x73, 0x74, 0x61, 0x6d, 0x70, 0x73, 0x00, 0x00, 0x50, 0x72, 0x6f, 0x6f, 0x66,
	0x00, 0xbf, 0x89, 0xe2, 0xe8, 0x84, 0xe8, 0x92, 0x94
]);
const TAG_BITCOIN = new Uint8Array([0x05, 0x88, 0x96, 0x0d, 0x73, 0xd7, 0x19, 0x01]);
const TAG_PENDING = new Uint8Array([0x83, 0xdf, 0xe3, 0x0d, 0x2e, 0xf9, 0x0c, 0x8e]);
const OP_SHA256 = 0x08;
const OP_APPEND = 0xf0;
const OP_PREPEND = 0xf1;
const MAX_DEPTH = 300;
const MAX_MESSAGE = 4096;

export interface OtsAttestation {
	tag: Bytes;
	payload: Bytes;
}
export interface OtsOperation {
	tag: number;
	arg: Bytes;
	next: OtsNode;
}
export interface OtsNode {
	message: Bytes;
	attestations: OtsAttestation[];
	operations: OtsOperation[];
}
export interface OtsProof {
	digest: Bytes;
	root: OtsNode;
}

export class OtsError extends Error {}

class Reader {
	private offset = 0;
	private readonly data: Uint8Array;
	constructor(data: Uint8Array) {
		this.data = data;
	}
	get done(): boolean {
		return this.offset === this.data.length;
	}
	take(n: number): Bytes {
		if (this.offset + n > this.data.length) throw new OtsError('truncated proof');
		this.offset += n;
		return this.data.slice(this.offset - n, this.offset) as Bytes;
	}
	varint(): number {
		let value = 0;
		for (let shift = 0; shift <= 28; shift += 7) {
			const b = this.take(1)[0];
			value |= (b & 0x7f) << shift;
			if (!(b & 0x80)) return value >>> 0;
		}
		throw new OtsError('number too large');
	}
	varbytes(limit: number): Bytes {
		const n = this.varint();
		if (n > limit) throw new OtsError('field too long');
		return this.take(n);
	}
}

function varint(n: number): Bytes {
	const out: number[] = [];
	do {
		out.push((n & 0x7f) | (n > 0x7f ? 0x80 : 0));
		n >>>= 7;
	} while (n > 0);
	return new Uint8Array(out);
}

function varbytes(b: Uint8Array): Bytes {
	return concat(varint(b.length), b);
}

async function apply(tag: number, arg: Uint8Array, message: Uint8Array): Promise<Bytes> {
	if (tag === OP_SHA256) return sha256(message);
	if (tag === OP_APPEND) return concat(message, arg);
	if (tag === OP_PREPEND) return concat(arg, message);
	throw new OtsError(`unsupported operation 0x${tag.toString(16)}`);
}

async function parseNode(r: Reader, message: Bytes, depth: number): Promise<OtsNode> {
	if (depth > MAX_DEPTH || message.length > MAX_MESSAGE) throw new OtsError('proof too deep or message too long');
	const node: OtsNode = { message, attestations: [], operations: [] };
	const item = async (tag: number) => {
		if (tag === 0x00) {
			const kind = r.take(8);
			node.attestations.push({ tag: kind, payload: r.varbytes(8192) });
		} else {
			const arg = tag === OP_APPEND || tag === OP_PREPEND ? r.varbytes(MAX_MESSAGE) : new Uint8Array(0);
			node.operations.push({ tag, arg, next: await parseNode(r, await apply(tag, arg, message), depth + 1) });
		}
	};
	let tag = r.take(1)[0];
	while (tag === 0xff) {
		await item(r.take(1)[0]);
		tag = r.take(1)[0];
	}
	await item(tag);
	return node;
}

function serializeNode(node: OtsNode): Bytes {
	const items: Bytes[] = [
		...node.attestations.map((a) => concat(new Uint8Array([0x00]), a.tag, varbytes(a.payload))),
		...node.operations.map((o) =>
			concat(new Uint8Array([o.tag]), o.tag === OP_APPEND || o.tag === OP_PREPEND ? varbytes(o.arg) : new Uint8Array(0), serializeNode(o.next))
		)
	];
	if (items.length === 0) throw new OtsError('empty proof node');
	return concat(...items.slice(0, -1).map((i) => concat(new Uint8Array([0xff]), i)), items[items.length - 1]);
}

/** Parse the continuation a calendar returns for a message it was given. */
export async function parseTimestamp(data: Uint8Array, message: Bytes): Promise<OtsNode> {
	const r = new Reader(data);
	const node = await parseNode(r, message, 0);
	if (!r.done) throw new OtsError('trailing bytes after proof');
	return node;
}

export async function loadProof(data: Uint8Array): Promise<OtsProof> {
	const r = new Reader(data);
	if (!equal(r.take(MAGIC.length), MAGIC) || r.varint() !== 1 || r.take(1)[0] !== OP_SHA256) {
		throw new OtsError('not a SHA-256 OpenTimestamps proof');
	}
	const digest = r.take(32);
	const root = await parseNode(r, digest, 0);
	if (!r.done) throw new OtsError('trailing bytes after proof');
	return { digest, root };
}

export function dumpProof(proof: OtsProof): Bytes {
	return concat(MAGIC, new Uint8Array([0x01, OP_SHA256]), proof.digest, serializeNode(proof.root));
}

/** Add what `other` knows about the same message. Returns true if anything was new. */
export function mergeNode(node: OtsNode, other: OtsNode): boolean {
	if (!equal(node.message, other.message)) throw new OtsError('cannot merge proofs of different messages');
	let changed = false;
	for (const a of other.attestations) {
		if (!node.attestations.some((x) => equal(x.tag, a.tag) && equal(x.payload, a.payload))) {
			node.attestations.push(a);
			changed = true;
		}
	}
	for (const o of other.operations) {
		const mine = node.operations.find((x) => x.tag === o.tag && equal(x.arg, o.arg));
		if (mine) changed = mergeNode(mine.next, o.next) || changed;
		else {
			node.operations.push(o);
			changed = true;
		}
	}
	return changed;
}

function* walk(node: OtsNode): Generator<OtsNode> {
	yield node;
	for (const o of node.operations) yield* walk(o.next);
}

export interface BitcoinAttestation {
	/** Expected merkle root of the block, in the byte order of the block header. */
	merkleRoot: Bytes;
	height: number;
}

export function bitcoinAttestations(root: OtsNode): BitcoinAttestation[] {
	const out: BitcoinAttestation[] = [];
	for (const node of walk(root)) {
		for (const a of node.attestations) {
			if (equal(a.tag, TAG_BITCOIN)) out.push({ merkleRoot: node.message, height: new Reader(a.payload).varint() });
		}
	}
	return out;
}

export interface PendingAttestation {
	node: OtsNode;
	calendar: string;
}

/** Calendar promises that have not yet been replaced by a path into a block. */
export function pendingAttestations(root: OtsNode): PendingAttestation[] {
	const out: PendingAttestation[] = [];
	for (const node of walk(root)) {
		if (bitcoinAttestations(node).length > 0) continue;
		for (const a of node.attestations) {
			if (equal(a.tag, TAG_PENDING)) {
				const url = new TextDecoder('ascii').decode(new Reader(a.payload).varbytes(1000));
				out.push({ node, calendar: url });
			}
		}
	}
	return out;
}

/**
 * Wrap the calendars' answers into a proof for `digest`. The calendars only ever see
 * SHA-256(digest || nonce), so they cannot recognise the receipt.
 */
export async function newProof(digest: Bytes, nonce: Bytes, submit: (commitment: Bytes) => Promise<OtsNode[]>): Promise<OtsProof> {
	const blinded = concat(digest, nonce);
	const commitment = await sha256(blinded);
	const leaf: OtsNode = { message: commitment, attestations: [], operations: [] };
	for (const answer of await submit(commitment)) mergeNode(leaf, answer);
	if (leaf.attestations.length === 0 && leaf.operations.length === 0) throw new OtsError('no calendar answered');
	return {
		digest,
		root: {
			message: digest,
			attestations: [],
			operations: [
				{ tag: OP_APPEND, arg: nonce, next: { message: blinded, attestations: [], operations: [{ tag: OP_SHA256, arg: new Uint8Array(0), next: leaf }] } }
			]
		}
	};
}
