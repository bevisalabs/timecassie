import { langOf } from '#lib/plain/link.ts';
import { loginAction, loginLoad } from '#lib/server/api/login.ts';
import { getContainer } from '#lib/server/container.ts';

export const load = (event) => ({ ...loginLoad(event), lang: langOf(event.url), source: getContainer().config.sourceUrl });
export const actions = { default: loginAction };
