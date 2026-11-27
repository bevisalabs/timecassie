import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const dir = 'src/lib/i18n/locales';
const catalogs = Object.fromEntries(readdirSync(dir).map((f) => [f.replace('.json', ''), JSON.parse(readFileSync(`${dir}/${f}`, 'utf8')) as Record<string, string>]));
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const sources = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(`${d}/${e.name}`) : /\.(svelte|ts)$/.test(e.name) ? [`${d}/${e.name}`] : []));

describe('translations', () => {
	it('every language has exactly the keys of the English catalog, none empty', () => {
		const keys = Object.keys(catalogs.en).sort();
		for (const [code, catalog] of Object.entries(catalogs)) {
			expect(Object.keys(catalog).sort(), code).toEqual(keys);
			for (const [key, value] of Object.entries(catalog)) expect(value.trim().length, `${code}:${key}`).toBeGreaterThan(0);
		}
	});

	it('every translation uses the same placeholders as English', () => {
		for (const [code, catalog] of Object.entries(catalogs)) {
			for (const key of Object.keys(catalogs.en)) expect(placeholders(catalog[key]), `${code}:${key}`).toEqual(placeholders(catalogs.en[key]));
		}
	});

	it('every key written out in the UI exists', () => {
		const text = sources('src/lib/ui').concat(sources('src/routes')).map((f) => readFileSync(f, 'utf8')).join('\n');
		const used = [...text.matchAll(/\bt\('([\w.-]+)'/g)].map((m) => m[1]);
		expect(used.length).toBeGreaterThan(60);
		for (const key of used) expect(catalogs.en[key], key).toBeDefined();
	});

	it('every check the verifier can emit has a text', () => {
		const verify = readFileSync('src/lib/core/verify.ts', 'utf8');
		const codes = [...new Set([...verify.matchAll(/'((?:format|document|service|token|window|quorum|beacon|anchor)_[a-z_]+)'/g)].map((m) => m[1]))];
		expect(codes.length).toBeGreaterThan(25);
		for (const code of codes) expect(catalogs.en[`check.${code}`], code).toBeDefined();
		const union = readFileSync('src/lib/core/rfc3161.ts', 'utf8').match(/export type TokenErrorCode =([^;]+);/)![1];
		const reasons = [...union.matchAll(/'(\w+)'/g)].map((m) => m[1]);
		expect(reasons.length).toBe(12);
		for (const reason of reasons) expect(catalogs.en[`token.reason.${reason}`], reason).toBeDefined();
	});
});
