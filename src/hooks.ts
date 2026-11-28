import type { Reroute } from '@sveltejs/kit/hooks';

/** Endpoints without a page: the same for both styles. */
const NOT_PAGES = new Set(['/logout', '/healthz']);

/**
 * `?style=plain` serves the same address from the plain routes (routes/plain): server
 * rendered, no JavaScript, no CSS. The URL the visitor sees does not change.
 */
export const reroute: Reroute = ({ url }) => {
	if (url.searchParams.get('style') !== 'plain' || url.pathname.startsWith('/api/') || url.pathname.startsWith('/plain') || NOT_PAGES.has(url.pathname)) return;
	return url.pathname === '/' ? '/plain' : `/plain${url.pathname}`;
};
