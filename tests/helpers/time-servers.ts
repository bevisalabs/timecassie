/** Local NTP and Roughtime servers over real UDP, with an adjustable clock offset. */
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { createSocket, type Socket } from 'node:dgram';
import { encodeMessage, VERSION } from '../../src/lib/server/time/roughtime.ts';

const NTP_UNIX_OFFSET_S = 2_208_988_800;

function ntpTime(ms: number): Buffer {
	const b = Buffer.alloc(8);
	const seconds = Math.floor(ms / 1000);
	b.writeUInt32BE((seconds + NTP_UNIX_OFFSET_S) >>> 0, 0);
	b.writeUInt32BE(Math.floor(((ms % 1000) / 1000) * 2 ** 32), 4);
	return b;
}

function listen(handler: (msg: Buffer) => Buffer | null): Promise<{ socket: Socket; port: number }> {
	const socket = createSocket('udp4');
	socket.on('message', (msg, rinfo) => {
		const reply = handler(msg);
		if (reply) socket.send(reply, rinfo.port, rinfo.address);
	});
	return new Promise((resolve) => socket.bind(0, '127.0.0.1', () => resolve({ socket, port: socket.address().port })));
}

export interface FakeNtp {
	port: number;
	offsetMs: number;
	/** Override the reply: 'kod' (stratum 0), 'origin' (wrong echo), 'unsynced' (LI 3), 'silent'. */
	fault: null | 'kod' | 'origin' | 'unsynced' | 'silent';
	close(): void;
}

export async function fakeNtp(offsetMs = 0): Promise<FakeNtp> {
	const state: FakeNtp = { port: 0, offsetMs, fault: null, close: () => socket.close() };
	const { socket, port } = await listen((req) => {
		if (req.length < 48 || state.fault === 'silent') return null;
		const r = Buffer.alloc(48);
		r[0] = ((state.fault === 'unsynced' ? 3 : 0) << 6) | (4 << 3) | 4;
		r[1] = state.fault === 'kod' ? 0 : 1;
		r.writeUInt16BE(0, 4); // root delay
		r.writeUInt16BE(1, 10); // root dispersion: 1/65536 s (16.16 format)
		Buffer.from('GPS\0').copy(r, 12);
		(state.fault === 'origin' ? Buffer.alloc(8, 7) : req.subarray(40, 48)).copy(r, 24);
		const now = performance.timeOrigin + performance.now() + state.offsetMs; // sub-millisecond, like a real server
		ntpTime(now).copy(r, 32);
		ntpTime(now).copy(r, 40);
		return r;
	});
	state.port = port;
	return state;
}

const H = (...parts: Buffer[]) => createHash('sha512').update(Buffer.concat(parts)).digest().subarray(0, 32);
const u32 = (v: number) => {
	const b = Buffer.alloc(4);
	b.writeUInt32LE(v, 0);
	return b;
};
const u64 = (v: bigint) => {
	const b = Buffer.alloc(8);
	b.writeBigUInt64LE(v, 0);
	return b;
};

export interface FakeRoughtime {
	port: number;
	offsetMs: number;
	/** base64 Ed25519 long-term key, as in the trust document. */
	publicKey: string;
	/** 'forge': sign the delegation with another key. 'tamper': change MIDP after signing. */
	fault: null | 'forge' | 'tamper';
	close(): void;
}

function rawPublic(key: KeyObject): Buffer {
	return key.export({ format: 'der', type: 'spki' }).subarray(-32);
}

/** A Roughtime server (draft-12+): one leaf per response, so ROOT = H(0x00 || request). */
export async function fakeRoughtime(offsetMs = 0): Promise<FakeRoughtime> {
	const longTerm = generateKeyPairSync('ed25519');
	const other = generateKeyPairSync('ed25519');
	const delegated = generateKeyPairSync('ed25519');
	const state: FakeRoughtime = { port: 0, offsetMs, publicKey: rawPublic(longTerm.publicKey).toString('base64'), fault: null, close: () => socket.close() };
	const { socket, port } = await listen((req) => {
		if (req.length < 1024) return null;
		const nonce = decodeNonce(req);
		const dele = encodeMessage([
			['PUBK', rawPublic(delegated.publicKey)],
			['MINT', u64(0n)],
			['MAXT', u64(2n ** 63n)]
		]);
		const certKey = state.fault === 'forge' ? other.privateKey : longTerm.privateKey;
		const cert = encodeMessage([
			['SIG', sign(null, Buffer.concat([Buffer.from('RoughTime v1 delegation signature\0', 'latin1'), dele]), certKey)],
			['DELE', dele]
		]);
		const midp = BigInt(Math.round((Date.now() + state.offsetMs) / 1000));
		const srepOf = (m: bigint) =>
			encodeMessage([
				['VER', u32(VERSION)],
				['RADI', u32(1)],
				['MIDP', u64(m)],
				['VERS', u32(VERSION)],
				['ROOT', H(Buffer.from([0]), req)]
			]);
		const srep = srepOf(midp);
		const sig = sign(null, Buffer.concat([Buffer.from('RoughTime v1 response signature\0', 'latin1'), srep]), delegated.privateKey);
		const top = encodeMessage([
			['SIG', sig],
			['NONC', nonce],
			['TYPE', u32(1)],
			['PATH', Buffer.alloc(0)],
			['SREP', state.fault === 'tamper' ? srepOf(midp + 3600n) : srep],
			['CERT', cert],
			['INDX', u32(0)]
		]);
		const length = Buffer.alloc(4);
		length.writeUInt32LE(top.length, 0);
		return Buffer.concat([Buffer.from('ROUGHTIM', 'latin1'), length, top]);
	});
	state.port = port;
	return state;
}

/** NONC of a request packet (the third tag: VER, SRV, NONC). */
function decodeNonce(packet: Buffer): Buffer {
	const msg = packet.subarray(12);
	const n = msg.readUInt32LE(0);
	const values = msg.subarray(8 * n);
	for (let i = 0; i < n; i++) {
		if (msg.subarray(4 * n + 4 * i, 4 * n + 4 * i + 4).toString('latin1') === 'NONC') {
			const start = i === 0 ? 0 : msg.readUInt32LE(4 * i);
			return Buffer.from(values.subarray(start, start + 32));
		}
	}
	return Buffer.alloc(32);
}
