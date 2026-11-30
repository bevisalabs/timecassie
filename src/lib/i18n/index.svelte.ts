/**
 * Translations. One JSON catalog per language in ./locales. To add a language, add a file
 * named after its BCP 47 code (for example fr.json) with the same keys as en.json; it is
 * picked up automatically. Missing keys fall back to English.
 */
import en from './locales/en.json';

type Catalog = Record<string, string>;
const files = import.meta.glob('./locales/*.json', { eager: true, import: 'default' }) as Record<string, Catalog>;
const catalogs: Record<string, Catalog> = Object.fromEntries(Object.entries(files).map(([path, catalog]) => [path.replace(/^.*\/([\w-]+)\.json$/, '$1'), catalog]));

export const FALLBACK = 'en';
export const locales = Object.keys(catalogs)
	.sort()
	.map((code) => ({ code, name: catalogs[code]._name ?? code }));

const state = $state({ locale: FALLBACK });

export function locale(): string {
	return state.locale;
}

export function setLocale(code: string): void {
	if (!catalogs[code]) return;
	state.locale = code;
	if (typeof document !== 'undefined') document.documentElement.lang = code;
	try {
		localStorage.setItem('locale', code);
	} catch {
		// storage may be unavailable; the choice then lasts for this visit
	}
}

/** Stored choice first, then the browser's preferred languages. */
export function initLocale(): void {
	let stored: string | null = null;
	try {
		stored = localStorage.getItem('locale');
	} catch {
		// ignore
	}
	const wanted = [stored, ...navigator.languages.flatMap((l) => [l, l.split('-')[0]])];
	setLocale(wanted.find((code) => code && catalogs[code]) ?? FALLBACK);
}

export function t(key: string, params: Record<string, string | number> = {}): string {
	return translate(state.locale, key, params);
}

/** Translation for an explicit locale: for server-rendered pages, where `state` is shared by all requests. */
export function translate(locale: string, key: string, params: Record<string, string | number> = {}): string {
	const message = catalogs[locale]?.[key] ?? (en as Catalog)[key] ?? key;
	return message.replace(/\{(\w+)\}/g, (whole, name) => (name in params ? String(params[name]) : whole));
}
