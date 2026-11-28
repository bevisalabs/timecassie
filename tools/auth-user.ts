/**
 * Manages the users file (AUTH_USERS_FILE): Apache htpasswd format, bcrypt lines only.
 *
 *   node tools/auth-user.ts add    FILE NAME [--cost 12] [--allow-short]   # asks twice
 *   node tools/auth-user.ts remove FILE NAME
 *   node tools/auth-user.ts list   FILE
 *
 * Without a terminal, `add` reads the password from the first line of stdin. Passwords
 * need at least 15 characters (NIST SP 800-63B-4 section 3.1.1.2, single-factor) and at
 * most 72 bytes (bcrypt ignores the rest). `--allow-short` skips the minimum, for local
 * tests only: such a password is easy to guess. Lines written by `htpasswd -B -C 12` work too.
 * The file is replaced in one step (write, then rename); the running service picks it up.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { hash } from 'bcryptjs';
import { MAX_COST, MAX_PASSWORD_BYTES, MIN_COST, parseHtpasswd } from '../src/lib/server/adapters/users-htpasswd.ts';

const MIN_PASSWORD_CHARS = 15;

function fail(message: string): never {
	console.error(`auth-user: ${message}`);
	process.exit(1);
}

/** One line from the terminal without echo, or the first line of stdin when it is not a terminal. */
function readSecret(prompt: string): Promise<string> {
	if (!process.stdin.isTTY) return Promise.resolve(readFileSync(0, 'utf8').split(/\r?\n/)[0]);
	return new Promise((resolve) => {
		const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
		process.stdout.write(prompt);
		// Print nothing of what is typed.
		(rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = () => {};
		rl.once('line', (line) => {
			process.stdout.write('\n');
			rl.close();
			resolve(line);
		});
	});
}

function read(file: string): Map<string, string> {
	if (!existsSync(file)) return new Map();
	try {
		return parseHtpasswd(readFileSync(file, 'utf8'));
	} catch (e) {
		fail(`${file}: ${(e as Error).message}`);
	}
}

function write(file: string, users: Map<string, string>): void {
	const text = ['# TimeCassie users (htpasswd, bcrypt). Managed with tools/auth-user.ts.', ...[...users].map(([n, h]) => `${n}:${h}`), ''].join('\n');
	const temp = join(dirname(file), `.${Date.now()}.users.tmp`);
	// Readable by the owner and the group: the container's user (uid 1000) must read it.
	writeFileSync(temp, text, { mode: 0o640 });
	renameSync(temp, file);
}

const [command, file, name, ...rest] = process.argv.slice(2);
if (!command || !file || !['add', 'remove', 'list'].includes(command)) fail('usage: add FILE NAME [--cost 12] | remove FILE NAME | list FILE');
const users = read(file);

if (command === 'list') {
	for (const [n, h] of users) console.log(`${n}\tbcrypt cost ${h.slice(4, 6)}`);
	process.exit(0);
}
if (!name || !/^[A-Za-z0-9._@-]{1,64}$/.test(name)) fail('NAME must be 1-64 of A-Z a-z 0-9 . _ @ -');

if (command === 'remove') {
	if (!users.delete(name)) fail(`no user ${name}`);
	if (users.size === 0) console.warn('auth-user: the file has no users now; with AUTH_MODE=password the service will not start');
	write(file, users);
	console.log(`removed ${name}; their sessions end with the next request`);
	process.exit(0);
}

const costArg = rest.indexOf('--cost');
const cost = costArg >= 0 ? Number(rest[costArg + 1]) : 12;
if (!Number.isInteger(cost) || cost < MIN_COST || cost > MAX_COST) fail(`--cost must be ${MIN_COST}-${MAX_COST}`);
const password = await readSecret(`password for ${name}: `);
if ([...password].length < MIN_PASSWORD_CHARS) {
	if (!rest.includes('--allow-short')) fail(`the password needs at least ${MIN_PASSWORD_CHARS} characters (--allow-short for local tests)`);
	if (password.length === 0) fail('empty password');
	console.warn(`auth-user: WARNING: password shorter than ${MIN_PASSWORD_CHARS} characters; for local tests only, never on a public instance`);
}
if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) fail(`the password may have at most ${MAX_PASSWORD_BYTES} bytes (bcrypt ignores the rest)`);
if (process.stdin.isTTY && (await readSecret('again: ')) !== password) fail('the passwords differ');
users.set(name, await hash(password, cost));
write(file, users);
console.log(`${users.size > 1 ? 'saved' : 'created'} ${name} (bcrypt cost ${cost}) in ${file}`);
