import { randomBytes, sha256, toBase64, type Bytes } from '#lib/core/bytes.ts';
import type { Fetch } from '#lib/core/external.ts';
import { effectiveAccuracy } from '#lib/core/policy.ts';
import { buildRequest, requestNonce, verifyToken } from '#lib/core/rfc3161.ts';
import { documentedAccuracy } from '#lib/core/trust.ts';
import type { Authority, Stamped, TimestampClient } from '../ports.ts';

const MAX_RESPONSE_BYTES = 20_000;

/** An HTTP error answer of an authority; carries Retry-After (RFC 9110 section 10.2.3) when sent. */
export class TsaHttpError extends Error {
	readonly status: number;
	readonly retryAfterMs: number | null;
	constructor(authority: string, status: number, retryAfterMs: number | null) {
		super(`${authority}: HTTP ${status}`);
		this.status = status;
		this.retryAfterMs = retryAfterMs;
	}
}

/** Retry-After as delay-seconds or HTTP-date; null when absent or unreadable; at most one day. */
export function retryAfterMs(value: string | null, nowMs: number): number | null {
	if (!value) return null;
	const seconds = /^\d+$/.test(value.trim()) ? Number(value.trim()) * 1000 : Date.parse(value) - nowMs;
	return Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds, 86_400_000) : null;
}

/** RFC 3161 section 3.4: time-stamp protocol over HTTP. */
export class HttpTimestampClient implements TimestampClient {
	private readonly fetchFn: Fetch;
	private readonly timeoutMs: number;

	constructor(fetchFn: Fetch, timeoutMs: number) {
		this.fetchFn = fetchFn;
		this.timeoutMs = timeoutMs;
	}

	async stamp(authority: Authority, data: Bytes): Promise<Stamped> {
		const started = performance.now();
		const request = buildRequest(await sha256(data), randomBytes(8));
		const response = await this.fetchFn(authority.url, {
			method: 'POST',
			body: request,
			headers: { 'Content-Type': 'application/timestamp-query', Accept: 'application/timestamp-reply', 'User-Agent': 'timecassie/1' },
			redirect: 'error',
			signal: AbortSignal.timeout(this.timeoutMs)
		});
		if (!response.ok) throw new TsaHttpError(authority.id, response.status, retryAfterMs(response.headers.get('retry-after'), Date.now()));
		const declared = Number(response.headers.get('content-length') ?? 0);
		if (declared > MAX_RESPONSE_BYTES) throw new Error(`${authority.id}: response too large`);
		const token = new Uint8Array(await response.arrayBuffer());
		if (token.length > MAX_RESPONSE_BYTES) throw new Error(`${authority.id}: response too large`);
		const latency_ms = Math.round(performance.now() - started); // network only, verification time excluded
		// Verified before it is used for anything: imprint, nonce, signature, path to the pinned anchor.
		const verified = await verifyToken({ token, data, anchors: authority.anchors, nonce: requestNonce(request) });
		return {
			entry: {
				authority: authority.id,
				time_ms: verified.time_ms,
				resolution_ms: verified.resolution_ms,
				...effectiveAccuracy(verified.accuracy_ms, documentedAccuracy(authority.clock.statements)),
				token: toBase64(token)
			},
			verified,
			latency_ms
		};
	}
}
