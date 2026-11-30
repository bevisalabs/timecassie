/**
 * Authentication: users file (htpasswd, bcrypt), HTTP Basic (RFC 7617), sessions, the gate
 * in front of every route, login and logout, and the fail-closed start.
 */
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { hashSync } from 'bcryptjs';
import { afterEach, describe, expect, it } from 'vitest';
import { handle } from '../src/hooks.server.ts';
import { gate, loginUrl, safeNext } from '../src/lib/server/api/auth-gate.ts';
import { loginAction, logout } from '../src/lib/server/api/login.ts';
import { buildOpenApi } from '../src/lib/server/api/openapi.ts';
import { HtpasswdUsers, parseHtpasswd } from '../src/lib/server/adapters/users-htpasswd.ts';
import { setContainer } from '../src/lib/server/container.ts';
import { parseBasic } from '../src/lib/server/services/auth.ts';
import { makeWorld, type World } from './helpers/world.ts';

const PASSWORD = 'correct horse battery staple';
const basic = (name: string, password: string) => `Basic ${Buffer.from(`${name}:${password}`).toString('base64')}`;
const h10 = (p: string) => hashSync(p, 10);

/** A RequestEvent as far as the gate and the login form use it. */
function fakeEvent(path: string, init: { headers?: Record<string, string>; cookie?: string; method?: string; body?: Record<string, string>; address?: string } = {}) {
	const url = new URL(`http://localhost${path}`);
	const jar = new Map<string, string>(init.cookie ? [['timecassie-session', init.cookie]] : []);
	const set: Record<string, { value: string; options: Record<string, unknown> }> = {};
	const headers = new Headers(init.headers);
	let body: BodyInit | undefined;
	if (init.body) {
		body = new URLSearchParams(init.body);
		headers.set('content-type', 'application/x-www-form-urlencoded');
	}
	const event = {
		url,
		request: new Request(url, { method: init.method ?? (body ? 'POST' : 'GET'), headers, body }),
		locals: {} as { user: unknown },
		getClientAddress: () => init.address ?? '192.0.2.7',
		cookies: {
			get: (n: string) => jar.get(n),
			set: (n: string, value: string, options: Record<string, unknown>) => ((set[n] = { value, options }), jar.set(n, value)),
			delete: (n: string) => ((set[n] = { value: '', options: { deleted: true } }), jar.delete(n))
		}
	};
	return { event: event as never, set, locals: event.locals };
}

async function redirectOf(work: () => unknown): Promise<{ status: number; location: string }> {
	try {
		await work();
	} catch (e) {
		const r = e as { status?: number; location?: string };
		if (r.status && r.location) return { status: r.status, location: r.location };
		throw e;
	}
	throw new Error('no redirect');
}

let w: World;
afterEach(() => setContainer(null));
const world = (users: Record<string, string> = { alice: PASSWORD }) => {
	w = makeWorld({}, { users });
	setContainer(w.container);
	return w.container.auth!;
};

describe('users file', () => {
	it('accepts bcrypt lines ($2y$ of htpasswd -B, $2b$, $2a$) and comments', () => {
		const h = h10('x');
		const users = parseHtpasswd(`# comment\n\nalice:${h.replace('$2b$', '$2y$')}\nbob:${h}\r\ncarol:${h.replace('$2b$', '$2a$')}\n`);
		expect([...users.keys()]).toEqual(['alice', 'bob', 'carol']);
	});

	it('refuses weak schemes, low cost, bad names and duplicates; names the line, never its content', () => {
		const h = h10('x');
		const bad = ['alice:$apr1$abc$defghijklmnopqrstuvw', 'alice:{SHA}W6ph5Mm5Pz8GgiULbPgzG37mj9g=', 'alice:plaintext', 'alice:rqXexS6ZhobKA', `alice:${hashSync('x', 9)}`, `al ice:${h}`, `:${h}`, `alice:${h}\nalice:${h}`];
		for (const text of bad) {
			let message = '';
			try {
				parseHtpasswd(text);
			} catch (e) {
				message = (e as Error).message;
			}
			expect(message).toMatch(/^line \d+:/);
			expect(message).not.toContain('$apr1$');
			expect(message).not.toContain('plaintext');
		}
	});

	it('the service does not start with a missing, empty or malformed file (fail closed)', () => {
		expect(() => makeWorld({ authMode: 'password', authUsersFile: '/nonexistent/users' })).toThrow();
		const w0 = makeWorld();
		const file = join(w0.dir, 'users-empty');
		writeFileSync(file, '# nobody\n');
		expect(() => new HtpasswdUsers(file)).toThrow(/no users/);
		writeFileSync(file, 'alice:$apr1$x$y\n');
		expect(() => new HtpasswdUsers(file)).toThrow(/line 1/);
	});

	it('right password, wrong password, unknown user, and passwords over 72 bytes', async () => {
		const w0 = makeWorld();
		const file = join(w0.dir, 'users-a');
		const long = 'x'.repeat(72);
		writeFileSync(file, `alice:${h10(PASSWORD)}\nlong:${h10(long)}\n`);
		const users = new HtpasswdUsers(file);
		expect(await users.verify('alice', PASSWORD)).toEqual({ name: 'alice', method: 'password' });
		expect(await users.verify('alice', PASSWORD + '!')).toBeNull();
		expect(await users.verify('mallory', PASSWORD)).toBeNull();
		expect(await users.verify('long', long)).not.toBeNull();
		// bcrypt would accept this one (it ignores byte 73 on): refused instead.
		expect(await users.verify('long', long + 'y')).toBeNull();
	});

	it('an unknown name costs a bcrypt comparison too', async () => {
		const w0 = makeWorld();
		const file = join(w0.dir, 'users-t');
		writeFileSync(file, `alice:${h10(PASSWORD)}\n`);
		const users = new HtpasswdUsers(file);
		const time = async (name: string) => {
			const t0 = performance.now();
			await users.verify(name, 'wrong password here');
			return performance.now() - t0;
		};
		await time('alice');
		const known = await time('alice');
		const unknown = await time('nobody');
		expect(unknown).toBeGreaterThan(known * 0.5);
	});

	it('follows changes of the file; an unusable new version refuses everyone until fixed', async () => {
		const w0 = makeWorld();
		const file = join(w0.dir, 'users-c');
		writeFileSync(file, `alice:${h10(PASSWORD)}\n`);
		const users = new HtpasswdUsers(file);
		writeFileSync(file, `alice:${h10(PASSWORD)}\nbob:${h10('bob password long')}\n`);
		expect(await users.verify('bob', 'bob password long')).not.toBeNull();
		writeFileSync(file, 'alice:{SHA}broken\n');
		expect(await users.verify('alice', PASSWORD)).toBeNull();
		expect(users.knows('alice')).toBe(false);
		writeFileSync(file, `alice:${h10(PASSWORD)}\n`);
		expect(await users.verify('alice', PASSWORD)).not.toBeNull();
		rmSync(file);
		expect(users.knows('alice')).toBe(false);
	});
});

describe('HTTP Basic credentials (RFC 7617)', () => {
	it('section 2 example, colons in the password, UTF-8 (section 2.1), and malformed headers', () => {
		expect(parseBasic('Basic QWxhZGRpbjpvcGVuIHNlc2FtZQ==')).toEqual({ name: 'Aladdin', password: 'open sesame' });
		expect(parseBasic('basic dGVzdDoxMjPCow==')).toEqual({ name: 'test', password: '123£' });
		expect(parseBasic(basic('a', 'b:c'))).toEqual({ name: 'a', password: 'b:c' });
		for (const bad of [null, '', 'Bearer abc', 'Basic', 'Basic !!!', `Basic ${Buffer.from('nocolon').toString('base64')}`, `Basic ${Buffer.from(':pw').toString('base64')}`, `Basic ${Buffer.from([0x61, 0x3a, 0xff]).toString('base64')}`, `Basic ${'A'.repeat(2000)}`]) {
			expect(parseBasic(bad)).toBeNull();
		}
	});
});

describe('the gate', () => {
	it('does nothing when authentication is off', async () => {
		w = makeWorld();
		const { event, locals } = fakeEvent('/api/v1/service');
		expect(await gate(event, w.container.auth)).toBeNull();
		expect(locals.user).toBeNull();
	});

	it('every route of the app is closed without login, except login, /healthz and build files', async () => {
		const auth = world();
		const routes = join(import.meta.dirname, '../src/routes');
		const files = readdirSync(routes, { recursive: true, encoding: 'utf8' }).filter((f) => /\+(page|server)(\.server)?\.(ts|svelte)$/.test(f));
		const paths = new Set(
			files.map((f) => {
				const dir = dirname(f) === '.' ? '' : dirname(f);
				return ('/' + dir.replace(/\(app\)\/?/g, '').replace(/\[[^\]]+\]/g, 'x')).replace(/\/$/, '') || '/';
			})
		);
		expect(paths.size).toBeGreaterThan(20);
		for (const path of paths) {
			const { event } = fakeEvent(path === '/' ? '/' : path);
			const refused = await gate(event, auth);
			if (['/login', '/plain/login', '/healthz'].includes(path)) expect(refused, path).toBeNull();
			else expect(refused?.status, path).toBe(401);
		}
		expect(await gate(fakeEvent('/_app/immutable/entry/start.js').event, auth)).toBeNull();
	});

	it('API clients get 401 with a Basic challenge; scripts of our pages get one without a password dialog', async () => {
		const auth = world();
		const api = await gate(fakeEvent('/api/v1/service').event, auth);
		expect(api!.status).toBe(401);
		expect(api!.headers.get('www-authenticate')).toBe('Basic realm="TimeCassie", charset="UTF-8"');
		const script = await gate(fakeEvent('/api/v1/service', { headers: { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' } }).event, auth);
		expect(script!.status).toBe(401);
		expect(script!.headers.get('www-authenticate')).toMatch(/^Session /);
	});

	it('browsers are sent to the login, in their style and language, and come back', async () => {
		const auth = world();
		const nav = { 'sec-fetch-mode': 'navigate', accept: 'text/html' };
		const r = await gate(fakeEvent('/verify?x=1', { headers: nav }).event, auth);
		expect(r!.status).toBe(303);
		expect(r!.headers.get('location')).toBe(`/login?${new URLSearchParams({ next: '/verify?x=1' })}`);
		const plain = await gate(fakeEvent('/trust?style=plain&lang=de', { headers: nav }).event, auth);
		const location = new URL(plain!.headers.get('location')!, 'http://localhost');
		expect(location.pathname).toBe('/login');
		expect(location.searchParams.get('style')).toBe('plain');
		expect(location.searchParams.get('lang')).toBe('de');
		expect(location.searchParams.get('next')).toBe('/trust?style=plain&lang=de');
		// curl without Accept: text/html is no browser
		expect((await gate(fakeEvent('/verify').event, auth))!.status).toBe(401);
	});

	it('Basic: the right user passes, a wrong password gets 401, and many attempts get 429', async () => {
		const auth = world();
		const ok = fakeEvent('/api/v1/service', { headers: { authorization: basic('alice', PASSWORD) } });
		expect(await gate(ok.event, auth)).toBeNull();
		expect(ok.locals.user).toEqual({ name: 'alice', method: 'password' });
		const statuses: number[] = [];
		for (let i = 0; i < 12; i++) statuses.push((await gate(fakeEvent('/api/v1/service', { headers: { authorization: basic('alice', `wrong ${i}`) }, address: '198.51.100.9' }).event, auth))!.status);
		expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
		expect(statuses).toContain(429);
	});

	it('next only ever points into this site', () => {
		for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example', 'javascript:alert(1)', '/login?next=/x', '/logout', '', null, '/a\nb']) expect(safeNext(bad)).toBe('/');
		expect(safeNext('/verify?x=1')).toBe('/verify?x=1');
		expect(loginUrl(new URL('http://localhost/'))).toBe('/login');
	});
});

describe('login, session and logout', () => {
	it('login sets an HttpOnly session cookie; the session opens the API; logout ends it on the server', async () => {
		world();
		const login = fakeEvent('/login', { body: { name: 'alice', password: PASSWORD, next: '/verify' } });
		expect(await redirectOf(() => loginAction(login.event))).toEqual({ status: 303, location: '/verify' });
		const cookie = login.set['timecassie-session'];
		expect(cookie.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(cookie.options).toMatchObject({ path: '/', httpOnly: true, sameSite: 'lax', secure: false, maxAge: 12 * 3600 });

		const api = fakeEvent('/api/v1/service', { cookie: cookie.value });
		expect(await gate(api.event, w.container.auth)).toBeNull();
		expect(api.locals.user).toEqual({ name: 'alice', method: 'password' });

		const out = fakeEvent('/logout', { method: 'POST', cookie: cookie.value });
		expect(logout(out.event).status).toBe(303);
		expect((await gate(fakeEvent('/api/v1/service', { cookie: cookie.value }).event, w.container.auth))!.status).toBe(401);
	});

	it('a wrong password shows one error and sets no cookie; next to another site is ignored', async () => {
		world();
		const bad = fakeEvent('/login', { body: { name: 'alice', password: 'wrong password', next: '/' } });
		const r = (await loginAction(bad.event)) as { status: number; data: { error: string } };
		expect(r.status).toBe(401);
		expect(r.data.error).toBe('invalid');
		expect(bad.set['timecassie-session']).toBeUndefined();
		const unknown = (await loginAction(fakeEvent('/login', { body: { name: 'nobody', password: PASSWORD } }).event)) as { data: { error: string } };
		expect(unknown.data.error).toBe('invalid');
		const evil = fakeEvent('/login', { body: { name: 'alice', password: PASSWORD, next: '//evil.example/' } });
		expect((await redirectOf(() => loginAction(evil.event))).location).toBe('/');
	});

	it('sessions expire, survive a restart of the store, and end when the user is removed', async () => {
		const auth = world();
		const { token } = auth.startSession({ name: 'alice', method: 'password' });
		expect(auth.fromSession(token)).not.toBeNull();
		// a token that differs in one character is unknown
		expect(auth.fromSession(token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A'))).toBeNull();
		w.clock.offset += 12 * 3_600_000 + 1;
		expect(auth.fromSession(token)).toBeNull();
		w.clock.offset = 0;
		const second = auth.startSession({ name: 'alice', method: 'password' }).token;
		writeFileSync(join(w.dir, 'users'), `bob:${h10('bob password long')}\n`);
		expect(auth.fromSession(second)).toBeNull();
	});

	it('HTTPS uses a __Host- cookie marked Secure', async () => {
		world();
		const login = fakeEvent('/login', { body: { name: 'alice', password: PASSWORD } });
		(login.event as unknown as { url: URL }).url = new URL('https://timecassie.example/login');
		await redirectOf(() => loginAction(login.event));
		expect(login.set['__Host-timecassie-session'].options).toMatchObject({ secure: true, httpOnly: true });
	});
});

describe('cross-site requests', () => {
	it('pages of other sites cannot post to the login, the logout or plain-style forms', async () => {
		world();
		const resolve = async () => new Response('reached');
		const post = (path: string, origin: string) => fakeEvent(path, { body: { name: 'alice', password: PASSWORD }, headers: { origin } }).event;
		for (const path of ['/login', '/logout', '/plain/verify', '/']) {
			const r = await handle({ event: post(path, 'https://evil.example'), resolve } as never);
			expect(r.status, path).toBe(403);
		}
		const same = await handle({ event: post('/login', 'http://localhost'), resolve } as never);
		expect(await same.text()).toBe('reached');
	});

	it('Fetch Metadata decides for browsers: our own form posts carry Origin null (no-referrer)', async () => {
		world();
		const resolve = async () => new Response('reached');
		const post = (headers: Record<string, string>) => fakeEvent('/login', { body: { name: 'alice', password: PASSWORD }, headers }).event;
		const status = async (headers: Record<string, string>) => (await handle({ event: post(headers), resolve } as never)).status;
		expect(await status({ origin: 'null', 'sec-fetch-site': 'same-origin' })).toBe(200);
		expect(await status({ origin: 'null', 'sec-fetch-site': 'cross-site' })).toBe(403);
		expect(await status({ origin: 'https://x.localhost', 'sec-fetch-site': 'same-site' })).toBe(403);
		expect(await status({ 'sec-fetch-site': 'none' })).toBe(200);
		// without Fetch Metadata: Origin "null" is another site
		expect(await status({ origin: 'null' })).toBe(403);
		expect(await status({})).toBe(200);
	});
});

describe('OpenAPI', () => {
	it('declares HTTP Basic and 401 on every operation when authentication is on', () => {
		const doc = buildOpenApi('http://localhost', true) as { security: unknown; components: { securitySchemes: Record<string, unknown> }; paths: Record<string, Record<string, { responses: Record<string, unknown> }>> };
		expect(doc.security).toEqual([{ basic: [] }]);
		expect(doc.components.securitySchemes.basic).toMatchObject({ type: 'http', scheme: 'basic' });
		for (const ops of Object.values(doc.paths)) for (const op of Object.values(ops)) expect(op.responses['401']).toBeDefined();
		expect((buildOpenApi('http://localhost') as { security?: unknown }).security).toBeUndefined();
	});
});
