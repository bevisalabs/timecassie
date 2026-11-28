import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fromBase64, fromHex, pemToDer, sha256, toBase64, toHex, utf8 } from '../src/lib/core/bytes.ts';
import { canonicalize } from '../src/lib/core/canonical.ts';
import { SelectionError, bestWindow, computeWindow, resolveSelection } from '../src/lib/core/policy.ts';
import { anchorLeaf, bindImage, documentLeaf, preImage } from '../src/lib/core/receipt.ts';
import { leafHash, pathOf, rootOf, treeOf, verifyPath } from '../src/lib/core/merkle.ts';
import { buildRequest, requestNonce } from '../src/lib/core/rfc3161.ts';

describe('bytes', () => {
	it('round-trips hex and base64 and rejects malformed input', () => {
		const b = fromHex('00ff10');
		expect(toHex(b)).toBe('00ff10');
		expect(toHex(fromBase64(toBase64(b)))).toBe('00ff10');
		expect(() => fromHex('abc')).toThrow();
		expect(() => fromHex('zz')).toThrow();
		expect(() => fromBase64('a b=')).toThrow();
		expect(pemToDer('no certificate here')).toEqual([]);
	});
});

describe('canonical JSON (RFC 8785 subset)', () => {
	it('sorts keys, keeps arrays, escapes like JSON', () => {
		expect(canonicalize({ b: [1, 'x', null, true], a: { é: 'ü"\n', A: -5 } })).toBe('{"a":{"A":-5,"é":"ü\\"\\n"},"b":[1,"x",null,true]}');
	});
	it('rejects numbers that are not safe integers', () => {
		expect(() => canonicalize({ a: 1.5 })).toThrow();
		expect(() => canonicalize({ a: 2 ** 60 })).toThrow();
		expect(() => canonicalize({ a: NaN })).toThrow();
	});
});

describe('receipt format timecassie-receipt-v1, pinned vectors (computed independently with Python hashlib)', () => {
	const seed = fromHex('11'.repeat(32));
	const root = fromHex('33'.repeat(32));
	it('pre image without and with beacon', async () => {
		expect(toHex(await sha256(preImage(seed, null)))).toBe('0dc7c1a666f7a4659262fb757aa803027d87fec46356b33bce87f2243f793546');
		expect(toHex(await sha256(preImage(seed, fromHex('22'.repeat(32)))))).toBe('43cc2799c3b85c945f1f12ea9a84871fa302cb131c991786780b9ccd6c57f44e');
	});
	it('bind image depends on the root, the pre imprint and every pre token in order', async () => {
		const tokens = [
			{ authority: 'a', time_ms: 1, resolution_ms: 1000, accuracy_ms: null, accuracy_source: 'none' as const, token: toBase64(utf8('token-one')) },
			{ authority: 'b', time_ms: 2, resolution_ms: 1000, accuracy_ms: null, accuracy_source: 'none' as const, token: toBase64(utf8('token-two')) }
		];
		const pre = await sha256(preImage(seed, null));
		const vector = 'c545fed0c9b4d8e83524ab3b9d7c7432c75343c384cceea7827aa27f34fbfa72';
		expect(toHex(await sha256(await bindImage(root, pre, tokens)))).toBe(vector);
		expect(toHex(await sha256(await bindImage(root, pre, [tokens[1], tokens[0]])))).not.toBe(vector);
		expect(toHex(await sha256(await bindImage(root, pre, [tokens[0]])))).not.toBe(vector);
	});
	it('leaves: document and anchored receipt', async () => {
		// SHA-256(0x00 || "timecassie/v1/leaf\0" || nonce || hash), cross-checked with Python hashlib
		expect(toHex(await documentLeaf(fromHex('44'.repeat(32)), fromHex('55'.repeat(32))))).toBe('b64a2dbdc1e4fdb2b0a7627cab670c9bdb6be2b87d0f7a8ff4e42f4eb2b98c45');
		expect(toHex(await anchorLeaf(fromHex('66'.repeat(32))))).toBe('9a0f59d0ea06994752446d51f7061c55a2870cc411cf679df4b53287d234dfe2');
	});
	it('rejects wrong input lengths', () => {
		expect(() => preImage(fromHex('11'), null)).toThrow();
		expect(() => preImage(seed, fromHex('22'))).toThrow();
	});
});

describe('Merkle tree (RFC 9162 section 2.1)', () => {
	// Certificate Transparency reference leaves and roots, cross-checked with an independent Python implementation.
	const data = ['', '00', '10', '2021', '3031', '40414243', '5051525354555657', '606162636465666768696a6b6c6d6e6f'].map(fromHex);
	const roots = [
		'6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d',
		'fac54203e7cc696cf0dfcb42c92a1d9dbaf70ad9e621f4bd8d98662f00e3c125',
		'aeb6bcfe274b70a14fb067a5e5578264db0fa9b51af5e0ba159158f329e06e77',
		'd37ee418976dd95753c1c73862b9398fa2a2cf9b4ff0fdfe8b30cd95209614b7',
		'4e3bbb1f7b478dcfe71fb631631519a3bca12c9aefca1612bfce4c13a86264d4',
		'76e67dadbcdf1e10e1b74ddc608abd2f98dfb16fbce75277b5232a127f2087ef',
		'ddb89be403809e325750d3d263cd78929c2942b7942a34b77e122c9594a74c8c',
		'5dc9da79a70659a9ad559cb701ded9a2ab9d823aad2f4960cfe370eff4604328'
	];
	it('reproduces the reference roots for 1 to 8 leaves', async () => {
		const leaves = await Promise.all(data.map(leafHash));
		for (let n = 1; n <= 8; n++) expect(toHex(await rootOf(leaves.slice(0, n))), `size ${n}`).toBe(roots[n - 1]);
	});
	it('every path of every tree up to 33 leaves verifies, and only at its own index', async () => {
		const all = await Promise.all(Array.from({ length: 33 }, (_, i) => leafHash(utf8(`leaf ${i}`))));
		for (let n = 1; n <= 33; n++) {
			const leaves = all.slice(0, n);
			const { root, paths } = await treeOf(leaves);
			expect(toHex(root)).toBe(toHex(await rootOf(leaves)));
			for (let i = 0; i < n; i++) {
				expect(paths[i].map(toHex)).toEqual((await pathOf(i, leaves)).map(toHex));
				expect(await verifyPath(i, n, leaves[i], paths[i], root), `size ${n} index ${i}`).toBe(true);
				if (n > 1) expect(await verifyPath((i + 1) % n, n, leaves[i], paths[i], root)).toBe(false);
			}
		}
	});
	it('rejects a changed sibling, a wrong size, an extra or missing step, an index out of range', async () => {
		const leaves = await Promise.all(Array.from({ length: 11 }, (_, i) => leafHash(utf8(`x${i}`))));
		const { root, paths } = await treeOf(leaves);
		const path = paths[6];
		const flipped = path.map((p, i) => (i === 1 ? Uint8Array.from(p, (b, j) => (j === 0 ? b ^ 1 : b)) : p));
		expect(await verifyPath(6, 11, leaves[6], path, root)).toBe(true);
		expect(await verifyPath(6, 11, leaves[6], flipped, root)).toBe(false);
		// a size where index 6 sits elsewhere in the tree (a same-shaped size is caught by the root)
		expect(await verifyPath(6, 7, leaves[6], path, root)).toBe(false);
		expect(await verifyPath(6, 11, leaves[6], [...path, root], root)).toBe(false);
		expect(await verifyPath(6, 11, leaves[6], path.slice(1), root)).toBe(false);
		expect(await verifyPath(11, 11, leaves[6], path, root)).toBe(false);
		expect(await verifyPath(-1, 11, leaves[6], path, root)).toBe(false);
	});
});

describe('RFC 3161 request (section 2.4.1)', () => {
	it('matches the pinned encoding and openssl reads it', () => {
		const request = buildRequest(fromHex('33'.repeat(32)), fromHex('8000000000000000'));
		expect(toHex(request)).toBe('30430201013031300d0609608648016503040201050004203333333333333333333333333333333333333333333333333333333333333333020801000000000000000101ff');
		expect(toHex(requestNonce(request))).toBe('0100000000000000');
		const file = join(mkdtempSync(join(tmpdir(), 'timecassie-req-')), 'q.tsq');
		writeFileSync(file, request);
		const text = execFileSync('openssl', ['ts', '-query', '-in', file, '-text'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
		expect(text).toContain('Hash Algorithm: sha256');
		expect(text).toContain('Certificate required: yes');
		expect(text).toContain('Nonce: 0x0100000000000000');
	});
});

describe('selection', () => {
	const known = new Set(['a', 'b', 'c']);
	const groups = new Map([
		['default', ['a', 'b']],
		['g', ['c']]
	]);
	it('falls back to the default group, unions servers and groups', () => {
		expect(resolveSelection({ servers: [], groups: [] }, known, groups)).toEqual(['a', 'b']);
		expect(resolveSelection({ servers: ['a'], groups: ['g'] }, known, groups)).toEqual(['a', 'c']);
		expect(resolveSelection({ servers: ['c'], groups: [] }, known, groups)).toEqual(['c']);
	});
	it('rejects unknown names', () => {
		expect(() => resolveSelection({ servers: ['x'], groups: [] }, known, groups)).toThrow(SelectionError);
		expect(() => resolveSelection({ servers: [], groups: ['x'] }, known, groups)).toThrow(SelectionError);
	});
});

describe('quorum and window', () => {
	const operator = (id: string) => ({ d1: 'D', d2: 'D', s: 'S', g: 'G' })[id];
	const v = (authority: string, time_ms: number) => ({ authority, time_ms });
	it('counts operators, not authorities', () => {
		expect(computeWindow([v('d1', 10), v('d2', 11)], [v('d1', 12), v('d2', 13)], 2, operator)).toBeNull();
		expect(computeWindow([v('d1', 10), v('s', 11)], [v('d1', 12), v('s', 13)], 2, operator)).toEqual({ not_before_ms: 10, not_after_ms: 13 });
	});
	it('one lying operator cannot move an edge at quorum 2', () => {
		const w = computeWindow([v('d1', 10), v('d2', 50), v('s', 11), v('g', 9)], [v('d1', 12), v('d2', 1), v('s', 13), v('g', 14)], 2, operator);
		expect(w).toEqual({ not_before_ms: 10, not_after_ms: 13 });
		const consistentLie = computeWindow([v('d1', 50), v('d2', 50), v('s', 11), v('g', 9)], [v('d1', 1), v('d2', 1), v('s', 13), v('g', 14)], 2, operator);
		expect(consistentLie).toEqual({ not_before_ms: 11, not_after_ms: 13 });
	});
	it('ignores authorities the verifier does not know', () => {
		expect(computeWindow([v('x', 1), v('s', 5)], [v('x', 99), v('s', 6)], 1, operator)).toEqual({ not_before_ms: 5, not_after_ms: 6 });
	});
	it('best effort reports the highest quorum reached', () => {
		const w = bestWindow([v('s', 5), v('g', 4)], [v('s', 6), v('g', 7)], 3, operator);
		expect(w).toMatchObject({ quorum: 2, quorum_requested: 3, quorum_met: false, not_before_ms: 4, not_after_ms: 7 });
		expect(bestWindow([], [v('s', 6)], 1, operator)).toBeNull();
		expect(computeWindow([v('s', 5)], [v('s', 6)], 0, operator)).toBeNull();
	});
});
