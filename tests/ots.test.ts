import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { toHex } from '../src/lib/core/bytes.ts';
import { bitcoinAttestations, dumpProof, loadProof, OtsError, pendingAttestations } from '../src/lib/core/ots.ts';

// Example proofs from the OpenTimestamps client repository (opentimestamps-client/examples).
const ROOT_428648 = '078cdde9c89f2e3c58c96b1658627fd9298c63c6618954ea24ac3b5a13fe18da';
const fixture = (name: string) => new Uint8Array(readFileSync(`tests/fixtures/ots/${name}`));

describe('OpenTimestamps proofs', () => {
	it('reads a finished proof and finds its Bitcoin block', async () => {
		const proof = await loadProof(fixture('incomplete-upgraded.txt.ots'));
		expect(toHex(proof.digest)).toBe(createHash('sha256').update(fixture('incomplete.txt')).digest('hex'));
		const blocks = bitcoinAttestations(proof.root);
		expect(blocks.map((b) => b.height)).toEqual([428648]);
		// merkle root of Bitcoin block 428648 as block explorers display it
		expect(toHex(Uint8Array.from(blocks[0].merkleRoot).reverse())).toBe(ROOT_428648);
		expect(pendingAttestations(proof.root)).toEqual([]);
	});
	it('reads a proof confirmed through two calendars', async () => {
		const proof = await loadProof(fixture('two-calendars-upgraded.txt.ots'));
		expect(bitcoinAttestations(proof.root).map((b) => b.height).sort()).toEqual([429172, 429355]);
	});
	it('rejects operations outside the supported set (2015 proofs using RIPEMD-160)', async () => {
		await expect(loadProof(fixture('hello-world.txt.ots'))).rejects.toThrow(/unsupported operation/);
	});
	it('writes back byte-identical files', async () => {
		for (const name of ['incomplete.txt.ots', 'two-calendars.txt.ots', 'incomplete-upgraded.txt.ots', 'two-calendars-upgraded.txt.ots']) {
			const raw = fixture(name);
			expect(toHex(dumpProof(await loadProof(raw)))).toBe(toHex(raw));
		}
	});
	it('reports pending calendars', async () => {
		const proof = await loadProof(fixture('two-calendars.txt.ots'));
		expect(bitcoinAttestations(proof.root)).toEqual([]);
		expect(pendingAttestations(proof.root).map((p) => p.calendar).sort()).toEqual(['https://alice.btc.calendar.opentimestamps.org', 'https://bob.btc.calendar.opentimestamps.org']);
	});
	it('a changed digest leads to a different merkle root', async () => {
		const raw = fixture('incomplete-upgraded.txt.ots');
		raw[40] ^= 1;
		const proof = await loadProof(raw);
		expect(toHex(Uint8Array.from(bitcoinAttestations(proof.root)[0].merkleRoot).reverse())).not.toBe(ROOT_428648);
	});
	it('rejects truncated files, trailing bytes and foreign files', async () => {
		const raw = fixture('incomplete-upgraded.txt.ots');
		await expect(loadProof(raw.slice(0, raw.length - 3))).rejects.toThrow(OtsError);
		await expect(loadProof(new Uint8Array([...raw, 0]))).rejects.toThrow(OtsError);
		await expect(loadProof(new Uint8Array(64))).rejects.toThrow(OtsError);
	});
});
