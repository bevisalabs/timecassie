/**
 * One SNTP exchange (RFC 4330, offset and delay as in RFC 5905 section 8). Pure functions;
 * the worker does the UDP. Local times t1 and t4 are on the process-wide monotonic clock,
 * so the offset is "UTC minus monotonic", independent of the host's system clock.
 */
import { randomBytes } from 'node:crypto';

/** Seconds between the NTP epoch (1900) and the Unix epoch (1970). */
const NTP_UNIX_OFFSET_S = 2_208_988_800;
export const NTP_PACKET_BYTES = 48;

export class SntpError extends Error {
	readonly code: string;
	constructor(code: string, message: string) {
		super(message);
		this.code = code;
	}
}

/**
 * Client request: LI 0, version 4, mode 3 (client). Every other field is zero except the
 * transmit timestamp, which carries a random cookie the server must echo as origin
 * timestamp (RFC 5905 section 8 "bogus" check). Nothing about the local clock is revealed.
 */
export function buildRequest(): { packet: Buffer; cookie: Buffer } {
	const packet = Buffer.alloc(NTP_PACKET_BYTES);
	packet[0] = (0 << 6) | (4 << 3) | 3;
	const cookie = randomBytes(8);
	cookie.copy(packet, 40);
	return { packet, cookie };
}

/** NTP 64-bit timestamp to Unix milliseconds; era by the MSB rule of RFC 4330 section 3. */
function ntpToUnixMs(buf: Buffer, at: number): number {
	const seconds = buf.readUInt32BE(at);
	const fraction = buf.readUInt32BE(at + 4);
	const era = (seconds & 0x8000_0000) === 0 ? 2 ** 32 : 0; // MSB 0: after 2036-02-07 (era 1)
	return (seconds + era - NTP_UNIX_OFFSET_S) * 1000 + (fraction / 2 ** 32) * 1000;
}

/** NTP short format (16.16 seconds) to milliseconds. */
function shortToMs(buf: Buffer, at: number): number {
	return (buf.readUInt16BE(at) + buf.readUInt16BE(at + 2) / 65536) * 1000;
}

export interface SntpReply {
	stratum: number;
	root_delay_ms: number;
	root_dispersion_ms: number;
	/** T2, T3: server receive and transmit times, Unix ms. */
	receive_ms: number;
	transmit_ms: number;
}

/** Check a server reply (RFC 4330 section 5, RFC 5905 sections 7.3 and 8). Throws SntpError. */
export function parseReply(reply: Buffer, cookie: Buffer): SntpReply {
	if (reply.length < NTP_PACKET_BYTES) throw new SntpError('short', 'reply shorter than 48 bytes');
	const li = reply[0] >> 6;
	const version = (reply[0] >> 3) & 7;
	const mode = reply[0] & 7;
	const stratum = reply[1];
	if (mode !== 4) throw new SntpError('mode', 'not a server reply');
	if (version !== 3 && version !== 4) throw new SntpError('version', 'unsupported NTP version');
	// Kiss-o'-Death (stratum 0): the server asks us to back off or refuses; never use its time.
	if (stratum === 0) throw new SntpError('kiss_of_death', `kiss code ${reply.subarray(12, 16).toString('latin1').replace(/[^A-Z]/g, '')}`);
	if (stratum > 15) throw new SntpError('stratum', 'server is not synchronised');
	if (li === 3) throw new SntpError('unsynchronised', 'leap indicator: clock not synchronised');
	if (!reply.subarray(24, 32).equals(cookie)) throw new SntpError('origin', 'origin timestamp does not echo our request');
	if (reply.readUInt32BE(40) === 0 && reply.readUInt32BE(44) === 0) throw new SntpError('transmit', 'zero transmit timestamp');
	return {
		stratum,
		root_delay_ms: shortToMs(reply, 4),
		root_dispersion_ms: shortToMs(reply, 8),
		receive_ms: ntpToUnixMs(reply, 32),
		transmit_ms: ntpToUnixMs(reply, 40)
	};
}

export interface SntpSample {
	/** UTC minus local (monotonic) clock, ms. */
	offset_ms: number;
	/** Round-trip delay through the network, ms. */
	delay_ms: number;
	/** Maximum error of offset_ms: half the delay plus the server's own root distance. */
	bound_ms: number;
	stratum: number;
}

/**
 * RFC 5905 section 8: offset = ((T2 - T1) + (T3 - T4)) / 2, delay = (T4 - T1) - (T3 - T2).
 * The true offset lies within delay/2 + root delay/2 + root dispersion of it.
 */
export function sampleOf(t1: number, t4: number, r: SntpReply): SntpSample {
	const delay = t4 - t1 - (r.transmit_ms - r.receive_ms);
	if (!(delay >= 0) || r.transmit_ms < r.receive_ms) throw new SntpError('delay', 'negative delay');
	return {
		offset_ms: (r.receive_ms - t1 + (r.transmit_ms - t4)) / 2,
		delay_ms: delay,
		bound_ms: delay / 2 + r.root_delay_ms / 2 + r.root_dispersion_ms,
		stratum: r.stratum
	};
}
