import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	plugins: [
		sveltekit({
			compilerOptions: {
				runes: ({ filename }) => (filename.split(/[/\\]/).includes('node_modules') ? undefined : true)
			},
			adapter: adapter(),
			// The API is meant for non-browser clients too (curl sends text/plain without an Origin
			// header), so SvelteKit's form-origin check is replaced by the check in hooks.server.ts.
			csrf: { trustedOrigins: ['*'] },
			csp: {
				mode: 'hash',
				directives: {
					'default-src': ['self'],
					'script-src': ['self'],
					'style-src': ['self', 'unsafe-inline'],
					'img-src': ['self', 'data:'],
					'font-src': ['self'],
					// The in-browser verifier may look up the beacon round and the Bitcoin block.
					'connect-src': ['self', 'https://api.drand.sh', 'https://api2.drand.sh', 'https://drand.cloudflare.com', 'https://blockstream.info', 'https://mempool.space'],
					'frame-ancestors': ['none'],
					'base-uri': ['self'],
					'form-action': ['self']
				}
			}
		})
	],
	// Fonts and images are served as files, never inlined as data: URIs (the CSP allows only 'self').
	build: { assetsInlineLimit: 0 },
	test: {
		include: ['tests/**/*.test.ts'],
		testTimeout: 30_000
	}
});
