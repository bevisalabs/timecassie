/** Links and translation for the plain style; the language comes from ?lang=, never from shared state. */
import { FALLBACK, locales, translate } from '#lib/i18n/index.svelte.ts';

export function langOf(url: URL): string {
	const wanted = url.searchParams.get('lang') ?? '';
	return locales.some((l) => l.code === wanted) ? wanted : FALLBACK;
}

/** A path in the plain style, keeping the language. */
export function plainHref(lang: string, path: string, params: Record<string, string> = {}): string {
	const q = new URLSearchParams({ style: 'plain', ...(lang === FALLBACK ? {} : { lang }), ...params });
	return `${path}?${q}`;
}

export function translator(lang: string) {
	return (key: string, params: Record<string, string | number> = {}) => translate(lang, key, params);
}

export const isoUtc = (ms: number) => new Date(ms).toISOString().replace('T', ' ').replace('Z', ' UTC');
export const unix = (ms: number) => (ms / 1000).toFixed(3);
