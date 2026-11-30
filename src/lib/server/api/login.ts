/**
 * The login form of both styles (routes/login, routes/plain/login): checks the password
 * through the AuthService, then sets the session cookie. Every failure shows the same text.
 */
import { fail, redirect, type RequestEvent } from '@sveltejs/kit';
import { getContainer } from '../container.ts';
import { clientAddress, safeNext, sessionCookie } from './auth-gate.ts';

const MAX_FIELD = 200;

/** Signed in already, or no authentication: straight on to where the visitor wanted to go. */
export function loginLoad(event: RequestEvent): { next: string } {
	const next = safeNext(event.url.searchParams.get('next'));
	if (!getContainer().auth || event.locals.user) redirect(303, next);
	return { next };
}

export async function loginAction(event: RequestEvent) {
	const auth = getContainer().auth;
	const form = await event.request.formData();
	const next = safeNext(String(form.get('next') ?? ''));
	if (!auth) redirect(303, next);
	const name = String(form.get('name') ?? '');
	const password = String(form.get('password') ?? '');
	if (name === '' || password === '' || name.length > MAX_FIELD || password.length > MAX_FIELD) return fail(400, { error: 'invalid' as const, name: name.slice(0, 64) });
	const result = await auth.check(name, password, clientAddress(event));
	if (!result.ok) {
		if (result.reason === 'limited') return fail(429, { error: 'limited' as const, name: name.slice(0, 64), seconds: result.retryAfterSeconds });
		return fail(401, { error: 'invalid' as const, name: name.slice(0, 64) });
	}
	const session = auth.startSession(result.principal);
	event.cookies.set(sessionCookie(event), session.token, {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: event.url.protocol === 'https:',
		maxAge: Math.floor(auth.sessionMs / 1000)
	});
	redirect(303, next);
}

/** Ends the session on the server and removes the cookie. */
export function logout(event: RequestEvent): Response {
	const name = sessionCookie(event);
	getContainer().auth?.endSession(event.cookies.get(name));
	event.cookies.delete(name, { path: '/', secure: event.url.protocol === 'https:' });
	const plain = event.url.searchParams.get('style') === 'plain';
	return new Response(null, { status: 303, headers: { Location: plain ? '/login?style=plain' : '/login' } });
}
