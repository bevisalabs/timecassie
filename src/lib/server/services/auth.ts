/**
 * Authentication for the whole instance. Knows only the ports: a PasswordProvider (users
 * file now, a database later) and a SessionStore. A provider that redirects (OAuth / OIDC)
 * adds a login route and creates sessions through `startSession`; nothing else changes.
 *
 * - Browsers: login form, then a session cookie (routes/login, hooks.server.ts).
 * - API clients: HTTP Basic on every request (RFC 7617). Successful checks are remembered
 *   for a few minutes, so a script does not pay one bcrypt comparison per request.
 * - Every attempt that needs a password check counts against a limit per client address
 *   and per user name. Every failure looks the same.
 */
import { createHash } from 'node:crypto';
import type { PasswordProvider, Principal, RateLimiter, SessionStore } from '../ports.ts';

const BASIC_CACHE_MS = 5 * 60_000;
const BASIC_CACHE_MAX = 1000;
const MAX_HEADER = 1024;

export type AuthResult = { ok: true; principal: Principal } | { ok: false; reason: 'missing' | 'invalid' } | { ok: false; reason: 'limited'; retryAfterSeconds: number };

export interface AuthDeps {
	passwords: PasswordProvider;
	sessions: SessionStore;
	sessionHours: number;
	/** Attempts per client address and per user name. */
	perAddress: RateLimiter;
	perName: RateLimiter;
	/** Wall clock for session expiry (nothing here is signed or measured). */
	now?: () => number;
}

/**
 * Credentials of an `Authorization: Basic` header (RFC 7617 section 2: base64 of
 * user-id ":" password, UTF-8 per section 2.1; the user-id cannot contain a colon).
 */
export function parseBasic(header: string | null): { name: string; password: string } | null {
	if (!header || header.length > MAX_HEADER) return null;
	const m = /^basic +([A-Za-z0-9+/]+={0,2})$/i.exec(header.trim());
	if (!m) return null;
	let decoded: string;
	try {
		decoded = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(m[1], 'base64'));
	} catch {
		return null;
	}
	const colon = decoded.indexOf(':');
	if (colon < 1) return null;
	return { name: decoded.slice(0, colon), password: decoded.slice(colon + 1) };
}

export class AuthService {
	private readonly deps: AuthDeps;
	private readonly now: () => number;
	/** SHA-256 of a Basic header that was right, until when it is trusted without a new check. */
	private readonly basicOk = new Map<string, { principal: Principal; until: number }>();

	constructor(deps: AuthDeps) {
		this.deps = deps;
		this.now = deps.now ?? Date.now;
	}

	get sessionMs(): number {
		return this.deps.sessionHours * 3_600_000;
	}

	/** A principal that still exists: users removed from the file lose their sessions at once. */
	private current(p: Principal | null): Principal | null {
		if (!p) return null;
		return p.method === 'password' && !this.deps.passwords.knows(p.name) ? null : p;
	}

	fromSession(token: string | undefined): Principal | null {
		return token ? this.current(this.deps.sessions.get(token, this.now())) : null;
	}

	async fromBasic(header: string | null, address: string): Promise<AuthResult> {
		if (!header) return { ok: false, reason: 'missing' };
		const key = createHash('sha256').update(header).digest('hex');
		const cached = this.basicOk.get(key);
		if (cached && cached.until > this.now() && this.current(cached.principal)) return { ok: true, principal: cached.principal };
		this.basicOk.delete(key);
		const credentials = parseBasic(header);
		if (!credentials) return { ok: false, reason: 'invalid' };
		const result = await this.check(credentials.name, credentials.password, address);
		if (result.ok) {
			if (this.basicOk.size >= BASIC_CACHE_MAX) this.basicOk.clear();
			this.basicOk.set(key, { principal: result.principal, until: this.now() + BASIC_CACHE_MS });
		}
		return result;
	}

	/** One password check, within the attempt limits. */
	async check(name: string, password: string, address: string): Promise<AuthResult> {
		for (const limit of [this.deps.perAddress.take(`a:${address}`), this.deps.perName.take(`n:${name.slice(0, 64)}`)]) {
			if (!limit.allowed) return { ok: false, reason: 'limited', retryAfterSeconds: limit.retryAfterSeconds };
		}
		const principal = await this.deps.passwords.verify(name, password);
		return principal ? { ok: true, principal } : { ok: false, reason: 'invalid' };
	}

	/** A new session for a principal some provider confirmed. */
	startSession(principal: Principal): { token: string; expires_ms: number } {
		const now = this.now();
		this.deps.sessions.prune(now);
		const expires_ms = now + this.sessionMs;
		return { token: this.deps.sessions.create(principal, expires_ms), expires_ms };
	}

	endSession(token: string | undefined): void {
		if (token) this.deps.sessions.delete(token);
	}
}
