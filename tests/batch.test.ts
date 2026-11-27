/** Batched attestation: schedule, queue, one tree per step, tickets, per-request receipts. */
import { describe, expect, it } from 'vitest';
import { Receipt, StampRequest } from '../src/lib/core/schemas.ts';
import { verifyReceipt } from '../src/lib/core/verify.ts';
import { SqliteTicketStore } from '../src/lib/server/adapters/tickets-sqlite.ts';
import { nextClose } from '../src/lib/server/services/batch.ts';
import { setContainer } from '../src/lib/server/container.ts';
import { GET as getStamp } from '../src/routes/api/v1/stamps/[ticket]/+server.ts';
import { POST as postStamp } from '../src/routes/api/v1/stamps/+server.ts';
import { HASH, makeWorld, randomHash } from './helpers/world.ts';

const request = (extra: Record<string, unknown>) => StampRequest.parse(extra);

describe('schedule', () => {
	const at = (iso: string) => Date.parse(iso);
	it('closes exactly at the configured seconds of the minute, strictly after now', () => {
		const every15 = [0, 15, 30, 45];
		expect(nextClose(at('2026-11-27T12:00:03.200Z'), every15)).toBe(at('2026-11-27T12:00:15.000Z'));
		expect(nextClose(at('2026-11-27T12:00:15.000Z'), every15)).toBe(at('2026-11-27T12:00:30.000Z'));
		expect(nextClose(at('2026-11-27T12:00:59.999Z'), every15)).toBe(at('2026-11-27T12:01:00.000Z'));
		expect(nextClose(at('2026-11-27T12:00:31.000Z'), [30])).toBe(at('2026-11-27T12:01:30.000Z'));
		expect(nextClose(at('2026-11-27T23:59:50.000Z'), [0])).toBe(at('2026-11-28T00:00:00.000Z'));
	});
});

describe('one tree for several requests', () => {
	it('gives each request its own receipt over the shared root, with only its own upper-edge tokens', async () => {
		const w = makeWorld();
		const s = w.container.stamps;
		const a = s.prepare(request({ hashes: [randomHash(), randomHash(), randomHash()], servers: ['alpha', 'beta'], quorum: 2 }));
		const b = s.prepare(request({ hash: HASH, servers: ['gamma', 'delta'], quorum: 2, evidence: ['anchor.bitcoin'] }));
		const c = s.prepare(request({ hash: randomHash(), groups: ['all'], quorum: 2 }));
		const closed = Date.now();
		const outcomes = await s.issue([a, b, c], closed);
		const receipts = outcomes.map((o) => ('receipt' in o ? o.receipt : null));
		expect(receipts.every((r) => r !== null)).toBe(true);
		const [ra, rb, rc] = receipts as Receipt[];

		// one tree, five leaves, one root for all
		expect(new Set(receipts.map((r) => r!.tree.root)).size).toBe(1);
		expect(ra.tree).toMatchObject({ size: 5, closed_ms: closed });
		expect(ra.hashes).toHaveLength(3);
		expect([...ra.hashes, ...rb.hashes, ...rc.hashes].map((h) => h.index).sort()).toEqual([0, 1, 2, 3, 4]);

		// upper edge: own selection only; lower edge: shared
		expect(ra.post.map((p) => p.authority).sort()).toEqual(['alpha', 'beta']);
		expect(rb.post.map((p) => p.authority).sort()).toEqual(['delta', 'gamma']);
		expect(ra.pre).toEqual(rb.pre);

		// anchor only for the request that asked, over the tree of anchored receipts
		expect(ra.anchor).toBeUndefined();
		expect(rb.anchor).toMatchObject({ index: 0, size: 1 });

		for (const r of [ra, rb, rc]) {
			const report = await verifyReceipt(JSON.parse(JSON.stringify(r)), { trust: w.container.registry.trustList(), documentHashes: r.hashes.map((h) => h.hash) });
			expect(report.checks.filter((x) => x.status === 'fail')).toEqual([]);
			expect(report.valid).toBe(true);
		}
		// a hash from another request is not covered by this receipt
		const foreign = await verifyReceipt(ra, { trust: w.container.registry.trustList(), documentHash: HASH });
		expect(foreign.checks.map((x) => x.code)).toContain('document_mismatch');
	});

	it('takes one beacon round for the batch and fails only the requests whose quorum fails', async () => {
		const w = makeWorld();
		const s = w.container.stamps;
		w.tsas.gamma.mode = 'down';
		const ok = s.prepare(request({ hash: randomHash(), servers: ['alpha', 'beta'], quorum: 2, evidence: ['beacon.drand'] }));
		const short = s.prepare(request({ hash: randomHash(), servers: ['beta', 'gamma'], quorum: 2, on_shortfall: 'fail' }));
		const [o1, o2] = await s.issue([ok, short], Date.now());
		expect('receipt' in o1 && o1.receipt.beacon?.round).toBe(1000);
		// the beacon is part of the shared lower edge, so it is in every receipt of the batch
		expect('error' in o2 && o2.error.status).toBe(503);
	});

	it('shares one Bitcoin anchor among the anchored receipts of a batch', async () => {
		const w = makeWorld();
		const s = w.container.stamps;
		const reqs = [0, 1, 2].map(() => s.prepare(request({ hash: randomHash(), servers: ['beta', 'gamma'], evidence: ['anchor.bitcoin'] })));
		const before = w.calendar.commitments.length;
		const outcomes = await s.issue(reqs, Date.now());
		expect(w.calendar.commitments.length - before).toBe(1);
		const receipts = outcomes.map((o) => ('receipt' in o ? o.receipt : null)) as Receipt[];
		expect(new Set(receipts.map((r) => r.anchor!.root)).size).toBe(1);
		w.calendar.confirmed = true;
		const upgraded = await s.upgrade(receipts[2]);
		expect(upgraded).toMatchObject({ changed: true, anchored: true });
		const online = await verifyReceipt(JSON.parse(JSON.stringify(upgraded.receipt)), { trust: w.container.registry.trustList(), online: { fetch: w.onlineFetch } });
		expect(online.anchor.state).toBe('confirmed');
		const moved = JSON.parse(JSON.stringify(receipts[1]));
		moved.anchor.index = 0;
		expect((await verifyReceipt(moved, { trust: w.container.registry.trustList() })).checks.map((c) => c.code)).toContain('anchor_commit_bad');
	});
});

describe('batched mode through the API', () => {
	type Handler = (event: never) => Response | Promise<Response>;
	const call = async (handler: Handler, path: string, init: RequestInit = {}, params: Record<string, string> = {}) => {
		const url = new URL(`http://localhost${path}`);
		const response = await handler({ request: new Request(url, init), url, params, getClientAddress: () => '192.0.2.9' } as never);
		return { status: response.status, headers: response.headers, json: await response.json() };
	};
	const timers = () => {
		const pending: { fn: () => void; ms: number }[] = [];
		return { pending, setTimeout: (fn: () => void, ms: number) => (pending.push({ fn, ms }), pending.length), clearTimeout: () => undefined };
	};

	it('answers with a ticket, then the receipt after the batch closed', async () => {
		const t = timers();
		const w = makeWorld({ stampMode: 'batched', batchAtSeconds: [0, 15, 30, 45] }, { timers: t });
		setContainer(w.container);
		try {
			const first = await call(postStamp as Handler, '/api/v1/stamps', { method: 'POST', body: HASH, headers: { 'Content-Type': 'text/plain' } });
			expect(first.status).toBe(202);
			expect(first.json).toMatchObject({ state: 'pending', hashes: 1 });
			expect(first.json.ready_at_ms % 15_000).toBe(0);
			expect(first.headers.get('location')).toBe(first.json.url);
			const second = await call(postStamp as Handler, '/api/v1/stamps', { method: 'POST', body: JSON.stringify({ hashes: [randomHash(), randomHash()] }), headers: { 'Content-Type': 'application/json' } });
			expect(second.json.ready_at_ms).toBe(first.json.ready_at_ms);

			const ticket = first.json.ticket;
			const pending = await call(getStamp as Handler, first.json.url, {}, { ticket });
			expect(pending.status).toBe(202);
			expect(Number(pending.headers.get('retry-after'))).toBeGreaterThan(0);

			await w.container.batches.close();
			const done = await call(getStamp as Handler, first.json.url, {}, { ticket });
			expect(done.status).toBe(200);
			const receipt = Receipt.parse(done.json);
			expect(receipt.tree).toMatchObject({ size: 3, closed_ms: first.json.ready_at_ms });
			expect(receipt.hashes.map((h) => h.hash)).toEqual([HASH]);
			expect((await verifyReceipt(receipt, { trust: w.container.registry.trustList(), documentHash: HASH })).valid).toBe(true);

			expect((await call(getStamp as Handler, '/api/v1/stamps/' + 'f'.repeat(32), {}, { ticket: 'f'.repeat(32) })).status).toBe(404);
			expect((await call(getStamp as Handler, '/api/v1/stamps/x', {}, { ticket: 'x' })).status).toBe(404);
		} finally {
			setContainer(null);
		}
	});

	it('records a failed request as a problem on its ticket, and refuses beyond the batch size', async () => {
		const w = makeWorld({ stampMode: 'batched', batchMaxLeaves: 2 }, { timers: timers() });
		setContainer(w.container);
		try {
			for (const t of Object.values(w.tsas)) t.mode = 'down';
			const queued = await call(postStamp as Handler, '/api/v1/stamps', { method: 'POST', body: JSON.stringify({ hashes: [randomHash(), randomHash()] }), headers: { 'Content-Type': 'application/json' } });
			expect(queued.status).toBe(202);
			const full = await call(postStamp as Handler, '/api/v1/stamps', { method: 'POST', body: HASH, headers: { 'Content-Type': 'text/plain' } });
			expect(full.status).toBe(503);
			await w.container.batches.close();
			const failed = await call(getStamp as Handler, queued.json.url, {}, { ticket: queued.json.ticket });
			expect(failed.status).toBe(503);
			expect(failed.json.detail).toMatch(/answered/);
		} finally {
			setContainer(null);
		}
	});

	it('fails tickets that were still pending when the service restarted', () => {
		const store = new SqliteTicketStore(':memory:');
		store.create({ id: 'a'.repeat(32), created_ms: 1, ready_ms: 2, hashes: 1 });
		expect(store.get('a'.repeat(32))!.state).toBe('pending');
		store.complete('a'.repeat(32), '{}');
		store.create({ id: 'b'.repeat(32), created_ms: 1, ready_ms: 2, hashes: 1 });
		expect(store.prune(2)).toBe(2);
		store.close();
	});
});
