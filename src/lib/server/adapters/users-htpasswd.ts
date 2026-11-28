/**
 * Users from an Apache htpasswd file, bcrypt lines only (`name:$2y$12$…`, as written by
 * `htpasswd -B` or tools/auth-user.ts). Other htpasswd schemes (MD5 "$apr1$", "{SHA}",
 * crypt, plain text) are weak and refused, as is a bcrypt cost below MIN_COST.
 *
 * The file is read at start (a bad file stops the start) and read again when it changes.
 * If a changed file is unusable, every login fails until it is fixed (fail closed).
 */
import { readFileSync, statSync } from 'node:fs';
import { compare, hashSync } from 'bcryptjs';
import type { PasswordProvider, Principal } from '../ports.ts';

export const MIN_COST = 10;
export const MAX_COST = 15;
/** bcrypt uses only the first 72 bytes of a password; longer ones are refused, not cut. */
export const MAX_PASSWORD_BYTES = 72;
const NAME = /^[A-Za-z0-9._@-]{1,64}$/;
const BCRYPT = /^\$2[aby]\$(\d{2})\$[./A-Za-z0-9]{53}$/;
const MAX_FILE_BYTES = 1_000_000;

/** Parses the file text; throws with the line number (never the line) when a line is unusable. */
export function parseHtpasswd(text: string): Map<string, string> {
	const users = new Map<string, string>();
	text.split(/\r?\n/).forEach((raw, i) => {
		const line = raw.trim();
		if (line === '' || line.startsWith('#')) return;
		const colon = line.indexOf(':');
		const name = line.slice(0, colon);
		const hash = line.slice(colon + 1);
		const where = `line ${i + 1}`;
		if (colon < 1 || !NAME.test(name)) throw new Error(`${where}: user name must be 1-64 of A-Z a-z 0-9 . _ @ -`);
		const m = BCRYPT.exec(hash);
		if (!m) throw new Error(`${where}: only bcrypt hashes are accepted (htpasswd -B)`);
		const cost = Number(m[1]);
		if (cost < MIN_COST || cost > MAX_COST) throw new Error(`${where}: bcrypt cost must be ${MIN_COST}-${MAX_COST}`);
		if (users.has(name)) throw new Error(`${where}: user ${name} appears twice`);
		users.set(name, hash);
	});
	return users;
}

export class HtpasswdUsers implements PasswordProvider {
	private readonly path: string;
	private users = new Map<string, string>();
	private stamp = '';
	private broken = false;
	/** Compared against for unknown names, so they cost the same time as a wrong password. */
	private dummy = '';

	constructor(path: string) {
		this.path = path;
		this.load(); // throws: the service does not start with an unusable file
		if (this.users.size === 0) throw new Error(`users file ${path}: no users`);
	}

	private load(): void {
		const st = statSync(this.path);
		if (!st.isFile()) throw new Error(`users file ${this.path}: not a file`);
		if (st.size > MAX_FILE_BYTES) throw new Error(`users file ${this.path}: larger than ${MAX_FILE_BYTES} bytes`);
		let users: Map<string, string>;
		try {
			users = parseHtpasswd(readFileSync(this.path, 'utf8'));
		} catch (e) {
			throw new Error(`users file ${this.path}: ${(e as Error).message}`);
		}
		const cost = Math.max(MIN_COST, ...[...users.values()].map((h) => Number(h.slice(4, 6))));
		if (this.dummy === '' || Number(this.dummy.slice(4, 6)) !== cost) this.dummy = hashSync('timecassie unknown user', cost);
		this.users = users;
		this.stamp = `${st.mtimeMs}:${st.size}:${st.ino}`;
		this.broken = false;
	}

	/** Reads the file again when it changed. An unusable new version locks everyone out. */
	private refresh(): void {
		try {
			const st = statSync(this.path);
			if (`${st.mtimeMs}:${st.size}:${st.ino}` === this.stamp && !this.broken) return;
			this.load();
			if (this.users.size === 0) throw new Error('no users');
		} catch (e) {
			if (!this.broken) console.error(`authentication: ${(e as Error).message}; every login is refused until the file is fixed`);
			this.broken = true;
			this.users = new Map();
			this.stamp = '';
		}
	}

	knows(name: string): boolean {
		this.refresh();
		return this.users.has(name);
	}

	async verify(name: string, password: string): Promise<Principal | null> {
		this.refresh();
		const tooLong = Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES || name.length > 64;
		const hash = (!tooLong && this.users.get(name)) || this.dummy;
		// Always one bcrypt comparison, so timing does not tell known names from unknown ones.
		const ok = await compare(password, hash);
		return ok && !tooLong && hash !== this.dummy ? { name, method: 'password' } : null;
	}
}
