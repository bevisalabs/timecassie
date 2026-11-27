/**
 * Roughtime client, IETF draft-ietf-ntp-roughtime-12 to -19 (version 0x8000000c). Pure
 * functions; the worker does the UDP. Section numbers refer to draft-19.
 *
 * Roughtime answers are signed: a delegated key signs the time, and the server's long-term
 * key (pinned in the trust document) signs the delegation. An attacker on the path can drop
 * answers but cannot forge one, which makes it the authenticated check of the SNTP time.
 */
import { createHash, createPublicKey, verify } from 'node:crypto';

export const VERSION = 0x8000000c;
const PACKET_MAGIC = Buffer.from('ROUGHTIM', 'latin1');
const REQUEST_BYTES = 1024; // section 5.1: requests SHOULD be at least 1024 bytes
const MAX_REPLY_BYTES = 4096;
const RESPONSE_CONTEXT = Buffer.from('RoughTime v1 response signature\0', 'latin1');
const DELEGATION_CONTEXT = Buffer.from('RoughTime v1 delegation signature\0', 'latin1');
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex');

export class RoughtimeError extends Error {
	readonly code: string;
	constructor(code: string, message: string) {
		super(message);
		this.code = code;
	}
}

/** Tag as the little-endian uint32 of its four bytes (section 4). */
function tagValue(tag: string): number {
	return Buffer.from(tag.padEnd(4, '\0'), 'latin1').readUInt32LE(0);
}

/** Encode a message: tags ascending by value, offsets multiple of 4 (section 4). */
export function encodeMessage(fields: [string, Buffer][]): Buffer {
	const sorted = [...fields].sort((a, b) => tagValue(a[0]) - tagValue(b[0]));
	const n = sorted.length;
	const header = Buffer.alloc(8 * n);
	header.writeUInt32LE(n, 0);
	let offset = 0;
	sorted.forEach(([tag, value], i) => {
		if (value.length % 4 !== 0) throw new Error(`roughtime: ${tag} length not a multiple of 4`);
		if (i > 0) header.writeUInt32LE(offset, 4 * i);
		header.writeUInt32LE(tagValue(tag), 4 * n + 4 * i);
		offset += value.length;
	});
	return Buffer.concat([header, ...sorted.map(([, v]) => v)]);
}

/** Decode a message, checking every structural rule of section 4. */
export function decodeMessage(buf: Buffer): Map<string, Buffer> {
	if (buf.length < 4) throw new RoughtimeError('malformed', 'message too short');
	const n = buf.readUInt32LE(0);
	if (n === 0 || n > 64 || buf.length < 8 * n) throw new RoughtimeError('malformed', 'bad tag count');
	const values = buf.subarray(8 * n);
	const offsets = [0];
	for (let i = 1; i < n; i++) offsets.push(buf.readUInt32LE(4 * i));
	const out = new Map<string, Buffer>();
	let previousTag = -1;
	for (let i = 0; i < n; i++) {
		const tag = buf.readUInt32LE(4 * n + 4 * i);
		if (tag <= previousTag) throw new RoughtimeError('malformed', 'tags not strictly ascending');
		previousTag = tag;
		const start = offsets[i];
		const end = i + 1 < n ? offsets[i + 1] : values.length;
		if (start % 4 !== 0 || end < start || end > values.length) throw new RoughtimeError('malformed', 'bad offset');
		const name = Buffer.alloc(4);
		name.writeUInt32LE(tag, 0);
		out.set(name.toString('latin1').replace(/\0+$/, ''), values.subarray(start, end));
	}
	return out;
}

function field(m: Map<string, Buffer>, tag: string, length?: number): Buffer {
	const v = m.get(tag);
	if (!v) throw new RoughtimeError('malformed', `missing ${tag}`);
	if (length !== undefined && v.length !== length) throw new RoughtimeError('malformed', `${tag} has wrong length`);
	return v;
}

const H = (...parts: Buffer[]) => createHash('sha512').update(Buffer.concat(parts)).digest().subarray(0, 32); // section 5.3

function ed25519(publicKey: Buffer, signature: Buffer, data: Buffer): boolean {
	try {
		return verify(null, data, createPublicKey({ key: Buffer.concat([ED25519_SPKI, publicKey]), format: 'der', type: 'spki' }), signature);
	} catch {
		return false;
	}
}

/** Request packet (section 5.1): VER, SRV, NONC, TYPE 0, padded to 1024 bytes. */
export function buildRequest(longTermKey: Buffer, nonce: Buffer): Buffer {
	if (longTermKey.length !== 32 || nonce.length !== 32) throw new Error('roughtime: key and nonce must be 32 bytes');
	const u32 = (v: number) => {
		const b = Buffer.alloc(4);
		b.writeUInt32LE(v, 0);
		return b;
	};
	const fields: [string, Buffer][] = [
		['VER', u32(VERSION)],
		['SRV', H(Buffer.from([0xff]), longTermKey)], // section 5.1.4
		['NONC', nonce],
		['TYPE', u32(0)]
	];
	const unpadded = encodeMessage([...fields, ['ZZZZ', Buffer.alloc(0)]]);
	const message = encodeMessage([...fields, ['ZZZZ', Buffer.alloc(REQUEST_BYTES - 12 - unpadded.length)]]);
	const length = Buffer.alloc(4);
	length.writeUInt32LE(message.length, 0);
	return Buffer.concat([PACKET_MAGIC, length, message]);
}

export interface RoughtimeTime {
	midpoint_ms: number;
	radius_ms: number;
}

/**
 * Verify a response against our request (section 5.4): framing, NONC echo, TYPE 1, the
 * delegation signed by the long-term key, MINT <= MIDP <= MAXT, the response signed by the
 * delegated key, VER, and the Merkle path from our request to ROOT.
 */
export function verifyResponse(packet: Buffer, request: Buffer, nonce: Buffer, longTermKey: Buffer): RoughtimeTime {
	if (packet.length > MAX_REPLY_BYTES || packet.length < 12 || !packet.subarray(0, 8).equals(PACKET_MAGIC)) throw new RoughtimeError('malformed', 'not a Roughtime packet');
	if (packet.readUInt32LE(8) !== packet.length - 12) throw new RoughtimeError('malformed', 'length mismatch');
	const top = decodeMessage(packet.subarray(12));
	if (!field(top, 'NONC', 32).equals(nonce)) throw new RoughtimeError('nonce', 'nonce not echoed');
	if (field(top, 'TYPE', 4).readUInt32LE(0) !== 1) throw new RoughtimeError('malformed', 'not a response');

	const cert = decodeMessage(field(top, 'CERT'));
	const deleRaw = field(cert, 'DELE');
	if (!ed25519(longTermKey, field(cert, 'SIG', 64), Buffer.concat([DELEGATION_CONTEXT, deleRaw]))) throw new RoughtimeError('signature', 'delegation not signed by the pinned key');
	const dele = decodeMessage(deleRaw);
	const delegated = field(dele, 'PUBK', 32);

	const srepRaw = field(top, 'SREP');
	if (!ed25519(delegated, field(top, 'SIG', 64), Buffer.concat([RESPONSE_CONTEXT, srepRaw]))) throw new RoughtimeError('signature', 'response not signed by the delegated key');
	const srep = decodeMessage(srepRaw);
	if (field(srep, 'VER', 4).readUInt32LE(0) !== VERSION) throw new RoughtimeError('version', 'unexpected version');
	const midp = field(srep, 'MIDP', 8).readBigUInt64LE(0);
	const radi = field(srep, 'RADI', 4).readUInt32LE(0);
	if (radi === 0) throw new RoughtimeError('malformed', 'zero radius');
	if (midp < field(dele, 'MINT', 8).readBigUInt64LE(0) || midp > field(dele, 'MAXT', 8).readBigUInt64LE(0)) throw new RoughtimeError('delegation', 'time outside the delegation window');

	// Section 5.3: leaf = H(0x00 || request packet); walk PATH by the bits of INDX.
	let hash = H(Buffer.from([0]), request);
	const path = field(top, 'PATH');
	if (path.length % 32 !== 0 || path.length > 32 * 32) throw new RoughtimeError('malformed', 'bad PATH');
	let index = field(top, 'INDX', 4).readUInt32LE(0);
	for (let at = 0; at < path.length; at += 32) {
		const node = path.subarray(at, at + 32);
		hash = (index & 1) === 0 ? H(Buffer.from([1]), hash, node) : H(Buffer.from([1]), node, hash);
		index >>>= 1;
	}
	if (index !== 0 || !hash.equals(field(srep, 'ROOT', 32))) throw new RoughtimeError('merkle', 'our request is not in the signed tree');
	if (midp > BigInt(Number.MAX_SAFE_INTEGER) / 1000n) throw new RoughtimeError('malformed', 'midpoint out of range');
	return { midpoint_ms: Number(midp) * 1000, radius_ms: radi * 1000 };
}
