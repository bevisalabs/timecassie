/**
 * One round of the reference clock: SNTP from every configured server, agreement of at
 * least `min_agreeing` independent operators, then the authenticated Roughtime check.
 * Transport is injected, so tests can use local servers.
 *
 * All local times are on the process-wide monotonic clock (`monotonicMs`), which the
 * worker thread and the main thread share; the result is "UTC minus monotonic".
 */
import { randomBytes } from 'node:crypto';
import type { TrustDocument } from '#lib/core/schemas.ts';
import { buildRequest as ntpRequest, parseReply, sampleOf, SntpError } from './sntp.ts';
import { buildRequest as roughRequest, RoughtimeError, verifyResponse } from './roughtime.ts';
import { agreement, type Interval } from './select.ts';

export type TimeSources = TrustDocument['time'];

/** Process-wide monotonic clock in milliseconds (CLOCK_MONOTONIC: never jumps). */
export function monotonicMs(): number {
	return Number(process.hrtime.bigint() / 1000n) / 1000;
}

export interface Transport {
	/** Send one datagram, wait for one reply; times on the monotonic clock. */
	exchange(host: string, port: number, payload: Buffer, timeoutMs: number): Promise<{ reply: Buffer; sent: number; received: number }>;
}

export interface NtpResult {
	host: string;
	operator: string;
	ok: boolean;
	error: string | null;
	/** Offset of the host's system clock as this server sees it (system minus UTC), for display only. */
	system_offset_ms: number | null;
	delay_ms: number | null;
	bound_ms: number | null;
	stratum: number | null;
}

export interface RoughtimeResult {
	host: string;
	operator: string;
	ok: boolean;
	error: string | null;
	agrees: boolean | null;
	radius_ms: number | null;
}

export type ClockReason = 'ntp_insufficient' | 'ntp_disagree' | 'uncertainty' | 'roughtime_insufficient' | 'roughtime_disagree';

export interface RoundResult {
	synced: boolean;
	reason: ClockReason | null;
	/** UTC minus monotonic, ms; null when SNTP gave no agreement. */
	offset_ms: number | null;
	uncertainty_ms: number | null;
	measured_mono_ms: number;
	ntp_operators: number;
	roughtime_operators: number;
	ntp: NtpResult[];
	roughtime: RoughtimeResult[];
}

const codeOf = (e: unknown) => (e instanceof SntpError || e instanceof RoughtimeError ? e.code : e instanceof Error && /timeout/i.test(e.message) ? 'timeout' : 'network');

export async function round(sources: TimeSources, transport: Transport, timeoutMs: number): Promise<RoundResult> {
	const intervals: Interval[] = [];
	const ntp = await Promise.all(
		sources.ntp.map(async (s): Promise<NtpResult> => {
			try {
				const { packet, cookie } = ntpRequest();
				const { reply, sent, received } = await transport.exchange(s.host, s.port ?? 123, packet, timeoutMs);
				const sample = sampleOf(sent, received, parseReply(reply, cookie));
				intervals.push({ operator: s.operator, low: sample.offset_ms - sample.bound_ms, high: sample.offset_ms + sample.bound_ms });
				const systemMinusMono = Date.now() - monotonicMs();
				return { host: s.host, operator: s.operator, ok: true, error: null, system_offset_ms: Math.round(systemMinusMono - sample.offset_ms), delay_ms: Math.round(sample.delay_ms), bound_ms: Math.round(sample.bound_ms), stratum: sample.stratum };
			} catch (e) {
				return { host: s.host, operator: s.operator, ok: false, error: codeOf(e), system_offset_ms: null, delay_ms: null, bound_ms: null, stratum: null };
			}
		})
	);
	const measured = monotonicMs();
	const answered = new Set(ntp.filter((r) => r.ok).map((r) => r.operator)).size;
	const agreed = agreement(intervals, sources.min_agreeing);
	const base = { measured_mono_ms: measured, ntp, roughtime: [] as RoughtimeResult[], roughtime_operators: 0 };
	if (!agreed) {
		return { ...base, synced: false, reason: answered < sources.min_agreeing ? 'ntp_insufficient' : 'ntp_disagree', offset_ms: null, uncertainty_ms: null, ntp_operators: answered };
	}
	const offset = (agreed.low + agreed.high) / 2;
	const uncertainty = (agreed.high - agreed.low) / 2;
	const result = { ...base, offset_ms: offset, uncertainty_ms: uncertainty, ntp_operators: agreed.operators };
	if (uncertainty > sources.max_uncertainty_ms) return { ...result, synced: false, reason: 'uncertainty' };

	// Authenticated check: the server's signed time must fit our estimate. The server signed
	// between sent and received; by our estimate that is [sent + offset - u, received + offset + u].
	// It states [midpoint - radius, midpoint + radius], in whole seconds (1 s step added).
	const roughtime = await Promise.all(
		sources.roughtime.map(async (s): Promise<RoughtimeResult> => {
			try {
				const key = Buffer.from(s.public_key, 'base64');
				const nonce = randomBytes(32);
				const request = roughRequest(key, nonce);
				const { reply, sent, received } = await transport.exchange(s.host, s.port, request, timeoutMs);
				const t = verifyResponse(reply, request, nonce, key);
				const agrees = t.midpoint_ms - t.radius_ms <= received + offset + uncertainty && sent + offset - uncertainty <= t.midpoint_ms + t.radius_ms + 1000;
				return { host: s.host, operator: s.operator, ok: true, error: null, agrees, radius_ms: t.radius_ms };
			} catch (e) {
				return { host: s.host, operator: s.operator, ok: false, error: codeOf(e), agrees: null, radius_ms: null };
			}
		})
	);
	const agreeing = new Set(roughtime.filter((r) => r.agrees === true).map((r) => r.operator)).size;
	const disagreeing = new Set(roughtime.filter((r) => r.agrees === false).map((r) => r.operator)).size;
	const checked = { ...result, roughtime, roughtime_operators: agreeing };
	if (disagreeing > 0 && disagreeing >= agreeing) return { ...checked, synced: false, reason: 'roughtime_disagree' };
	if (agreeing < sources.min_roughtime_agreeing) return { ...checked, synced: false, reason: 'roughtime_insufficient' };
	return { ...checked, synced: true, reason: null };
}
