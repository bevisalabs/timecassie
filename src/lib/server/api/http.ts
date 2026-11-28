/** HTTP plumbing shared by all API routes: errors as RFC 9457 problem details, limits, body reading. */
import type { RequestEvent, RequestHandler } from '@sveltejs/kit';
import { ZodError } from 'zod';
import type { Problem } from '#lib/core/schemas.ts';
import { getContainer } from '../container.ts';
import { StampError } from '../services/stamp.ts';

const TITLES: Record<number, string> = {
	400: 'Bad Request',
	401: 'Unauthorized',
	403: 'Forbidden',
	404: 'Not Found',
	413: 'Content Too Large',
	415: 'Unsupported Media Type',
	422: 'Unprocessable Content',
	429: 'Too Many Requests',
	500: 'Internal Server Error',
	503: 'Service Unavailable'
};

export class ApiError extends Error {
	readonly status: number;
	readonly errors?: Problem['errors'];
	readonly headers?: Record<string, string>;
	constructor(status: number, detail: string, errors?: Problem['errors'], headers?: Record<string, string>) {
		super(detail);
		this.status = status;
		this.errors = errors;
		this.headers = headers;
	}
}

export function problem(status: number, detail?: string, errors?: Problem['errors'], headers: Record<string, string> = {}): Response {
	const body: Problem = { type: 'about:blank', title: TITLES[status] ?? 'Error', status, ...(detail ? { detail } : {}), ...(errors ? { errors } : {}) };
	return new Response(JSON.stringify(body) + '\n', {
		status,
		headers: { 'Content-Type': 'application/problem+json', 'Cache-Control': 'no-store', ...headers }
	});
}

export function ok(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(data) + '\n', {
		status,
		headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers }
	});
}

/** Wrap a handler so every failure leaves as a problem document and nothing internal leaks. */
export function endpoint(handler: (event: RequestEvent) => Promise<Response> | Response): RequestHandler {
	return async (event) => {
		try {
			return await handler(event);
		} catch (e) {
			if (e instanceof ApiError) return problem(e.status, e.message, e.errors, e.headers);
			if (e instanceof StampError) return problem(e.status, e.message);
			if (e instanceof ZodError) {
				return problem(400, 'the request does not match the schema', e.issues.slice(0, 10).map((i) => ({ path: i.path.join('.') || '(body)', message: i.message })));
			}
			console.error('unhandled error in', event.url.pathname, e);
			return problem(500);
		}
	};
}

/** Per-client rate limit. Behind a proxy the client address comes from the forwarded header, see README. */
export function rateLimit(event: RequestEvent): void {
	let address: string;
	try {
		address = event.getClientAddress();
	} catch {
		address = 'unknown';
	}
	const result = getContainer().limiter.take(address);
	if (!result.allowed) throw new ApiError(429, 'rate limit exceeded', undefined, { 'Retry-After': String(result.retryAfterSeconds) });
}

/** Bound the number of expensive requests running at once. */
export async function withSlot<T>(work: () => Promise<T>): Promise<T> {
	const { inFlight, config } = getContainer();
	if (inFlight.count >= config.maxConcurrentStamps) throw new ApiError(503, 'busy, try again shortly', undefined, { 'Retry-After': '2' });
	inFlight.count++;
	try {
		return await work();
	} finally {
		inFlight.count--;
	}
}

export async function readText(request: Request, maxBytes: number): Promise<string> {
	if (Number(request.headers.get('content-length') ?? 0) > maxBytes) throw new ApiError(413, `body larger than ${maxBytes} bytes`);
	const bytes = new Uint8Array(await request.arrayBuffer());
	if (bytes.length > maxBytes) throw new ApiError(413, `body larger than ${maxBytes} bytes`);
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	} catch {
		throw new ApiError(400, 'body is not valid UTF-8');
	}
}

export async function readJson(request: Request, maxBytes: number): Promise<unknown> {
	const type = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
	if (type !== 'application/json') throw new ApiError(415, 'send application/json');
	try {
		return JSON.parse(await readText(request, maxBytes));
	} catch (e) {
		if (e instanceof ApiError) throw e;
		throw new ApiError(400, 'body is not valid JSON');
	}
}
