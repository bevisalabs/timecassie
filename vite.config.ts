import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import { dirname, resolve } from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { programVersion } from './tools/version.ts';

/**
 * Worker threads in server code: `new Worker(new URL('./name.worker.ts', import.meta.url))`.
 * In dev and tests Node runs the .ts file directly; in the server build each such file is
 * emitted as its own chunk and the URL rewritten to point at it.
 */
function serverWorkers(): Plugin {
	const pattern = /new URL\((['"])(\.{1,2}\/[^'"]+\.worker\.ts)\1, import\.meta\.url\)/g;
	const refs = new Set<string>();
	return {
		name: 'timecassie-server-workers',
		apply: 'build',
		enforce: 'pre',
		// A file path relative to the importing chunk, not a URL path under the web base.
		resolveFileUrl({ referenceId, relativePath }) {
			return refs.has(referenceId) ? `new URL(${JSON.stringify(relativePath)}, import.meta.url).href` : null;
		},
		transform(code, id, options) {
			if (!options?.ssr || !code.includes('.worker.ts')) return null;
			let changed = false;
			const out = code.replace(pattern, (_match, _quote, path: string) => {
				changed = true;
				const ref = this.emitFile({ type: 'chunk', id: resolve(dirname(id), path), preserveSignature: 'strict' });
				refs.add(ref);
				return `new URL(import.meta.ROLLUP_FILE_URL_${ref})`;
			});
			return changed ? { code: out, map: null } : null;
		}
	};
}

export default defineConfig({
	plugins: [
		serverWorkers(),
		sveltekit({
			compilerOptions: {
				runes: ({ filename }) => (filename.split(/[/\\]/).includes('node_modules') ? undefined : true)
			},
			adapter: adapter(),
			// The API is meant for non-browser clients too (curl sends text/plain without an Origin
			// header), so SvelteKit's form-origin check is replaced by the check in hooks.server.ts,
			// which covers every changing request (API and forms).
			csrf: { trustedOrigins: ['*'] },
			csp: {
				mode: 'hash',
				directives: {
					'default-src': ['self'],
					'script-src': ['self'],
					'style-src': ['self', 'unsafe-inline'],
					'img-src': ['self', 'data:'],
					'font-src': ['self'],
					// Extended at run time with the beacon and block-explorer origins of the trust
					// document (hooks.server.ts), so hosts are defined in one place only.
					'connect-src': ['self'],
					'frame-ancestors': ['none'],
					'base-uri': ['self'],
					'form-action': ['self']
				}
			}
		})
	],
	// The program version, from git or TIMECASSIE_VERSION (tools/version.ts), fixed at build time.
	define: { __APP_VERSION__: JSON.stringify(programVersion()) },
	// Fonts and images are served as files, never inlined as data: URIs (the CSP allows only 'self').
	build: { assetsInlineLimit: 0 },
	test: {
		include: ['tests/**/*.test.ts'],
		testTimeout: 30_000,
		// Removes the temporary folders of every test world after each test file.
		setupFiles: ['tests/helpers/cleanup.ts']
	}
});
