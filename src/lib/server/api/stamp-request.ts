/**
 * Two ways to send a stamp request:
 *  - application/json: the StampRequest object.
 *  - anything else: the body is text with one hash per line (the output of sha256sum, also for
 *    several files, is accepted as is), options come from the query string. Lists are comma separated.
 */
import { StampRequest } from '#lib/core/schemas.ts';
import { ApiError, readText } from './http.ts';

const MAX_BODY = 16_384; // 100 lines of sha256sum output with long file names
const LIST_FIELDS = ['servers', 'groups', 'evidence'] as const;
const KNOWN = new Set(['quorum', 'on_shortfall', ...LIST_FIELDS]);

export async function parseStampRequest(request: Request, url: URL, defaultQuorum: number): Promise<StampRequest> {
	const type = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
	const text = await readText(request, MAX_BODY);
	let raw: Record<string, unknown>;
	if (type === 'application/json') {
		if ([...url.searchParams.keys()].length > 0) throw new ApiError(400, 'with a JSON body, put all options into the body');
		try {
			const parsed: unknown = JSON.parse(text);
			if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error();
			raw = { ...parsed };
		} catch {
			throw new ApiError(400, 'body is not a JSON object');
		}
	} else {
		const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
		const hashes = lines.map((l) => (l.split(/\s+/)[0] ?? '').replace(/^\\/, '').toLowerCase());
		raw = hashes.length > 1 ? { hashes } : { hash: hashes[0] ?? '' };
		for (const key of url.searchParams.keys()) {
			if (!KNOWN.has(key)) throw new ApiError(400, `unknown query parameter "${key}"`);
			if (url.searchParams.getAll(key).length > 1) throw new ApiError(400, `query parameter "${key}" given more than once`);
		}
		const quorum = url.searchParams.get('quorum');
		if (quorum !== null) {
			if (!/^\d{1,3}$/.test(quorum)) throw new ApiError(400, 'quorum must be a positive integer');
			raw.quorum = Number(quorum);
		}
		const onShortfall = url.searchParams.get('on_shortfall');
		if (onShortfall !== null) raw.on_shortfall = onShortfall;
		for (const field of LIST_FIELDS) {
			const value = url.searchParams.get(field);
			if (value !== null) raw[field] = value.split(',').map((s) => s.trim()).filter(Boolean);
		}
	}
	if (typeof raw.hash === 'string') raw.hash = raw.hash.toLowerCase();
	if (Array.isArray(raw.hashes)) raw.hashes = raw.hashes.map((h) => (typeof h === 'string' ? h.toLowerCase() : h));
	if (raw.quorum === undefined) raw.quorum = defaultQuorum;
	return StampRequest.parse(raw);
}
