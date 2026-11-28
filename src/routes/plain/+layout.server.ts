import { getContainer } from '#lib/server/container.ts';
import { langOf } from '#lib/plain/link.ts';
import { VERSION } from '#lib/server/version.ts';

export const load = ({ url, locals }) => {
	const c = getContainer();
	return { lang: langOf(url), serviceKey: c.signer.publicKeyHex, mode: c.registry.mode, path: url.pathname, version: VERSION, user: locals.user?.name ?? null, source: c.config.sourceUrl };
};
