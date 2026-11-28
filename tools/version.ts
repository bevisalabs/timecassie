/**
 * The program version, from git: "<tag>-<commits since tag>-<short hash>[-dirty]",
 * for example 0.0.1-3-7b22bd4-dirty. Without a tag: 0.0.0-<commits>-<hash>[-dirty].
 * A leading "v" of the tag is dropped. TIMECASSIE_VERSION, when set, wins (container
 * builds have no .git); it must look like a version, or it is refused.
 *
 *   node tools/version.ts        prints it
 */
import { execFileSync } from 'node:child_process';

export const VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,99}$/;

function git(...args: string[]): string | null {
	try {
		return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
	} catch {
		return null;
	}
}

export function programVersion(env: NodeJS.ProcessEnv = process.env): string {
	const given = env.TIMECASSIE_VERSION?.trim();
	if (given) {
		if (!VERSION_PATTERN.test(given)) throw new Error('TIMECASSIE_VERSION is not a version: ' + JSON.stringify(given));
		return given;
	}
	const described = git('describe', '--tags', '--long', '--dirty', '--abbrev=7', '--match', '*[0-9]*');
	const m = described ? /^v?(.+)-(\d+)-g([0-9a-f]+)(-dirty)?$/.exec(described) : null;
	if (m) return `${m[1]}-${m[2]}-${m[3]}${m[4] ?? ''}`;
	// No tag yet: count every commit.
	const hash = git('rev-parse', '--short=7', 'HEAD');
	if (!hash) return '0.0.0-unknown';
	const count = git('rev-list', '--count', 'HEAD') ?? '0';
	const dirty = git('diff', '--quiet', 'HEAD') === null ? '-dirty' : '';
	return `0.0.0-${count}-${hash}${dirty}`;
}

if (import.meta.main) console.log(programVersion());
