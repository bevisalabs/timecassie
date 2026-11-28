import { loginAction, loginLoad } from '#lib/server/api/login.ts';

export const load = (event) => loginLoad(event);
export const actions = { default: loginAction };
