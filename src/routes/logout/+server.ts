import { logout } from '#lib/server/api/login.ts';

/** A form post (SvelteKit checks its origin), so other sites cannot sign visitors out. */
export const POST = (event) => logout(event);
