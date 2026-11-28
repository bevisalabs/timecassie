// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	/** Program version, set at build time by vite.config.ts (tools/version.ts). */
	const __APP_VERSION__: string;
	namespace App {
		// interface Error {}
		interface Locals {
			/** Who sent the request, when authentication is on (hooks.server.ts). */
			user: import('#lib/server/ports.ts').Principal | null;
		}
		// interface PageData {}
		// interface PageState {}
		// interface Platform {}
	}
}

export {};
