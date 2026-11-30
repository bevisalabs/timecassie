/**
 * Browser sessions in SQLite (node:sqlite). The token is 256 random bits; only its SHA-256
 * is stored, so a copy of the file does not let anyone sign in.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Principal, SessionStore } from '../ports.ts';

const SCHEMA_VERSION = 1;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
type Row = Record<string, number | string | null>;

const digest = (token: string) => createHash('sha256').update(token).digest('hex');

export class SqliteSessionStore implements SessionStore {
	private readonly db: DatabaseSync;

	constructor(path: string) {
		if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		this.db = new DatabaseSync(path);
		this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
		const version = Number((this.db.prepare('PRAGMA user_version').get() as Row).user_version);
		if (version > SCHEMA_VERSION) throw new Error(`${path}: schema version ${version} is newer than this program`);
		this.db.exec(`
			CREATE TABLE IF NOT EXISTS sessions (
				token_sha256 TEXT PRIMARY KEY,
				name TEXT NOT NULL,
				method TEXT NOT NULL CHECK (method IN ('password', 'oidc')),
				expires_ms INTEGER NOT NULL
			);
			CREATE INDEX IF NOT EXISTS sessions_by_expiry ON sessions (expires_ms);
			PRAGMA user_version = ${SCHEMA_VERSION};
		`);
	}

	create(principal: Principal, expires_ms: number): string {
		const token = randomBytes(32).toString('base64url');
		this.db.prepare('INSERT INTO sessions (token_sha256, name, method, expires_ms) VALUES (?, ?, ?, ?)').run(digest(token), principal.name, principal.method, expires_ms);
		return token;
	}

	get(token: string, now_ms: number): Principal | null {
		if (!TOKEN.test(token)) return null;
		const row = this.db.prepare('SELECT name, method, expires_ms FROM sessions WHERE token_sha256 = ?').get(digest(token)) as Row | undefined;
		if (!row || Number(row.expires_ms) <= now_ms) return null;
		return { name: String(row.name), method: row.method === 'oidc' ? 'oidc' : 'password' };
	}

	delete(token: string): void {
		if (TOKEN.test(token)) this.db.prepare('DELETE FROM sessions WHERE token_sha256 = ?').run(digest(token));
	}

	prune(now_ms: number): void {
		this.db.prepare('DELETE FROM sessions WHERE expires_ms <= ?').run(now_ms);
	}
}
