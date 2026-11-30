import type { Handle, ServerInit } from '@sveltejs/kit/hooks';
import { gate } from '#lib/server/api/auth-gate.ts';
import { problem } from '#lib/server/api/http.ts';
import { getContainer } from '#lib/server/container.ts';
import { VERSION } from '#lib/server/version.ts';

/** Fail at start, not at the first request, if configuration, registry or key are unusable. */
export const init: ServerInit = () => {
	const c = getContainer();
	console.log(`TimeCassie ${VERSION} · ${c.config.deploymentMode} · ${c.config.stampMode} · authentication ${c.config.authMode} · trust document ${c.registry.digest.slice(0, 16)} · service key ${c.signer.publicKeyHex.slice(0, 16)}`);
	c.referenceClock?.start();
	c.health.start();
	if (c.config.stampMode === 'batched') c.batches.start();
};

const SECURITY_HEADERS: Record<string, string> = {
	'X-Content-Type-Options': 'nosniff',
	'Referrer-Policy': 'no-referrer',
	'X-Frame-Options': 'DENY',
	'Cross-Origin-Opener-Policy': 'same-origin',
	'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
};

/** Origins the in-browser verifier may contact: drand endpoints and block explorers of the trust document. */
let connectSrc: string | null = null;
function connectSources(): string {
	if (connectSrc === null) {
		const doc = getContainer().registry.document;
		const origins = [...doc.beacon.drand.endpoints, ...doc.anchoring.opentimestamps.block_explorers].map((u) => new URL(u).origin);
		connectSrc = `connect-src 'self' ${[...new Set(origins)].join(' ')}`;
	}
	return connectSrc;
}

function hostOf(origin: string): string | null {
	try {
		return new URL(origin).host;
	} catch {
		return null;
	}
}

/**
 * Whether a browser sent this request from another site's page. Fetch Metadata first
 * (W3C Fetch Metadata Request Headers, section 2.4 Sec-Fetch-Site): "same-origin" and "none"
 * (typed, bookmark) are ours; "same-site" and "cross-site" are not. Browsers without it:
 * the Origin header (RFC 6454 section 7), where "null" counts as another site. Our pages
 * send `Referrer-Policy: no-referrer`, so their own form posts carry `Origin: null`; with
 * Sec-Fetch-Site present that does not matter.
 */
function fromOtherSite(request: Request, url: URL): boolean {
	const site = request.headers.get('sec-fetch-site');
	if (site !== null) return site !== 'same-origin' && site !== 'none';
	const origin = request.headers.get('origin');
	return origin !== null && hostOf(origin) !== url.host;
}

export const handle: Handle = async ({ event, resolve }) => {
	const isApi = event.url.pathname.startsWith('/api/');
	const origin = event.request.headers.get('origin');
	const allowed = getContainer().config.corsAllowOrigins;
	// Compared by host: behind a TLS proxy the scheme seen here can differ from the browser's
	// unless ORIGIN or PROTOCOL_HEADER is configured, and a scheme mismatch alone is no attack.
	const crossOrigin = origin !== null && hostOf(origin) !== event.url.host;
	const corsOk = crossOrigin && (allowed.includes('*') || allowed.includes(origin));

	const changing = event.request.method !== 'GET' && event.request.method !== 'HEAD' && event.request.method !== 'OPTIONS';
	// Other sites' pages may not send changing requests: not to the API (quota), and not to
	// forms (login, logout, plain-style forms): this replaces SvelteKit's form-origin check,
	// which vite.config.ts turns off for curl. Non-browser clients send neither header.
	if (changing && fromOtherSite(event.request, event.url) && !(isApi && corsOk)) {
		return problem(403, 'cross-origin requests are not allowed');
	}
	if (isApi && corsOk && event.request.method === 'OPTIONS') {
		return new Response(null, {
			status: 204,
			headers: { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Max-Age': '600', Vary: 'Origin' }
		});
	}

	// With authentication on, nothing below runs for a request that is not signed in.
	const refused = await gate(event, getContainer().auth);
	const plain = event.url.searchParams.get('style') === 'plain' || event.url.pathname.startsWith('/plain');
	const response = refused ?? (await resolve(event, plain ? { transformPageChunk: ({ html }) => html.replace('<div style="display: contents">', '<div>') } : undefined));
	// Pages and answers that depend on who is signed in are never kept by shared caches.
	if (event.locals.user && !response.headers.has('cache-control')) response.headers.set('Cache-Control', 'private, no-store');
	for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.headers.set(name, value);
	const csp = response.headers.get('content-security-policy');
	if (csp) response.headers.set('content-security-policy', csp.replace(/connect-src [^;]*/, connectSources()));
	if (isApi && corsOk) {
		response.headers.set('Access-Control-Allow-Origin', origin);
		response.headers.append('Vary', 'Origin');
	}
	return response;
};
