import { randomBytes, sha256, toBase64, type Bytes } from '#lib/core/bytes.ts';
import type { Fetch } from '#lib/core/external.ts';
import { buildRequest, requestNonce, verifyToken } from '#lib/core/rfc3161.ts';
import type { Authority, Stamped, TimestampClient } from '../ports.ts';

const MAX_RESPONSE_BYTES = 20_000;

/** RFC 3161 section 3.4: time-stamp protocol over HTTP. */
export class HttpTimestampClient implements TimestampClient {
	private readonly fetchFn: Fetch;
	private readonly timeoutMs: number;

	constructor(fetchFn: Fetch, timeoutMs: number) {
		this.fetchFn = fetchFn;
		this.timeoutMs = timeoutMs;
	}

	async stamp(authority: Authority, data: Bytes): Promise<Stamped> {
		const started = Date.now();
		const request = buildRequest(await sha256(data), randomBytes(8));
		const response = await this.fetchFn(authority.url, {
			method: 'POST',
			body: request,
			headers: { 'Content-Type': 'application/timestamp-query', Accept: 'application/timestamp-reply', 'User-Agent': 'timething/1' },
			redirect: 'error',
			signal: AbortSignal.timeout(this.timeoutMs)
		});
		if (!response.ok) throw new Error(`${authority.id}: HTTP ${response.status}`);
		const declared = Number(response.headers.get('content-length') ?? 0);
		if (declared > MAX_RESPONSE_BYTES) throw new Error(`${authority.id}: response too large`);
		const token = new Uint8Array(await response.arrayBuffer());
		if (token.length > MAX_RESPONSE_BYTES) throw new Error(`${authority.id}: response too large`);
		const latency_ms = Date.now() - started; // network only, verification time excluded
		// Verified before it is used for anything: imprint, nonce, signature, path to the pinned anchor.
		const verified = await verifyToken({ token, data, anchors: authority.anchors, nonce: requestNonce(request) });
		return {
			entry: { authority: authority.id, time_ms: verified.time_ms, token: toBase64(token) },
			verified,
			latency_ms
		};
	}
}
