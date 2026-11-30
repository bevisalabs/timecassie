/**
 * The gate in front of every route when authentication is on (hooks.server.ts).
 *
 * Open without login: the login page and its form, `GET /healthz` (answers only "ok"), and
 * SvelteKit's own build files under /_app/ (code and fonts, the same as the published source).
 * Everything else needs a session cookie or `Authorization: Basic`. Without them, a page
 * the browser navigates to is redirected to the login; any other request gets 401.
 */
import type { RequestEvent } from '@sveltejs/kit';
import { FALLBACK } from '#lib/i18n/index.svelte.ts';
import type { AuthService } from '../services/auth.ts';
import { problem } from './http.ts';

const OPEN_EXACT = new Set(['/login', '/plain/login', '/healthz']);
const OPEN_PREFIX = ['/_app/'];
export const REALM = 'TimeCassie';

/** Name of the session cookie; `__Host-` (secure, whole site, no domain) behind HTTPS. */
export function sessionCookie(event: RequestEvent): string {
	return event.url.protocol === 'https:' ? '__Host-timecassie-session' : 'timecassie-session';
}

export function clientAddress(event: RequestEvent): string {
	try {
		return event.getClientAddress();
	} catch {
		return 'unknown';
	}
}

/** Only paths on this site; never another host ("//x", "/\\x") or the login itself. */
export function safeNext(value: string | null | undefined): string {
	if (!value || value.length > 2000 || !/^\/(?![/\\])/.test(value) || /[\u0000-\u001f\\]/.test(value)) return '/';
	return value.startsWith('/login') || value.startsWith('/logout') ? '/' : value;
}

/** The login page, in the style and language the visitor was using, returning to `next`. */
export function loginUrl(url: URL, next?: string): string {
	const q = new URLSearchParams();
	if (url.searchParams.get('style') === 'plain' || url.pathname.startsWith('/plain')) q.set('style', 'plain');
	const lang = url.searchParams.get('lang');
	if (lang && lang !== FALLBACK && /^[a-z]{2}$/.test(lang)) q.set('lang', lang);
	const target = safeNext(next ?? url.pathname + url.search);
	if (target !== '/') q.set('next', target);
	const query = q.toString();
	return query ? `/login?${query}` : '/login';
}

const isOpen = (path: string) => OPEN_EXACT.has(path) || OPEN_PREFIX.some((p) => path.startsWith(p));

/**
 * Sets `event.locals.user` and returns null when the request may go on, or the response
 * that ends it (redirect to the login, 401, 429).
 */
export async function gate(event: RequestEvent, auth: AuthService | null): Promise<Response | null> {
	event.locals.user = null;
	if (!auth) return null;
	const fromCookie = auth.fromSession(event.cookies.get(sessionCookie(event)));
	if (fromCookie) {
		event.locals.user = fromCookie;
		return null;
	}
	const header = event.request.headers.get('authorization');
	if (header) {
		const result = await auth.fromBasic(header, clientAddress(event));
		if (result.ok) {
			event.locals.user = result.principal;
			return null;
		}
		if (result.reason === 'limited') return problem(429, 'too many sign-in attempts', undefined, { 'Retry-After': String(result.retryAfterSeconds) });
	}
	if (isOpen(event.url.pathname)) return null;

	const navigating = event.request.headers.get('sec-fetch-mode') === 'navigate' || (!event.request.headers.has('sec-fetch-mode') && !event.url.pathname.startsWith('/api/') && (event.request.headers.get('accept') ?? '').includes('text/html'));
	if (navigating && (event.request.method === 'GET' || event.request.method === 'HEAD')) {
		return new Response(null, { status: 303, headers: { Location: loginUrl(event.url) } });
	}
	// RFC 9110 section 11.6.1: a 401 carries a challenge. Scripts of our own pages get one
	// browsers do not answer with their password dialog; they send the visitor to the login.
	const script = event.request.headers.has('sec-fetch-site');
	const challenge = script ? `Session realm="${REALM}"` : `Basic realm="${REALM}", charset="UTF-8"`;
	return problem(401, 'sign in required: a session from /login, or Authorization: Basic', undefined, { 'WWW-Authenticate': challenge });
}
