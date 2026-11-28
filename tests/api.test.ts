/** The HTTP layer: request forms, limits, errors, and that the OpenAPI document matches the code. */
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuthorityList, GroupList, Problem, Receipt, ServiceInfo } from '../src/lib/core/schemas.ts';
import { verifyReceipt } from '../src/lib/core/verify.ts';
import { API_PREFIX, operations } from '../src/lib/server/api/contract.ts';
import { buildOpenApi } from '../src/lib/server/api/openapi.ts';
import { setContainer } from '../src/lib/server/container.ts';
import { GET as getAuthorities } from '../src/routes/api/v1/authorities/+server.ts';
import { GET as getTrust } from '../src/routes/api/v1/authorities/[id]/trust/+server.ts';
import { GET as getGroups } from '../src/routes/api/v1/groups/+server.ts';
import { GET as getOpenApi } from '../src/routes/api/v1/openapi.json/+server.ts';
import { POST as postUpgrade } from '../src/routes/api/v1/receipts/upgrade/+server.ts';
import { GET as getService } from '../src/routes/api/v1/service/+server.ts';
import { POST as postStamp } from '../src/routes/api/v1/stamps/+server.ts';
import { HASH, makeWorld, type World } from './helpers/world.ts';

let w: World;
type Handler = (event: never) => Response | Promise<Response>;
const call = async (handler: Handler, path: string, init: RequestInit = {}, params: Record<string, string> = {}, address = '192.0.2.1') => {
	const url = new URL(`http://localhost${path}`);
	const response = await handler({ request: new Request(url, init), url, params, getClientAddress: () => address } as never);
	const text = await response.text();
	return { status: response.status, headers: response.headers, text, json: text.startsWith('{') ? JSON.parse(text) : null };
};
const text = (body: string, type = 'text/plain') => ({ method: 'POST', body, headers: { 'Content-Type': type } });
const json = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });

beforeAll(() => {
	w = makeWorld();
	setContainer(w.container);
});
afterAll(() => setContainer(null));

describe('POST /stamps', () => {
	it('accepts the output of sha256sum as plain text, options in the query', async () => {
		const r = await call(postStamp as Handler, '/api/v1/stamps?quorum=3&groups=default&servers=delta&on_shortfall=fail', text(`${HASH.toUpperCase()}  some file.pdf\n`));
		expect(r.status).toBe(201);
		expect(r.headers.get('content-type')).toBe('application/json');
		const receipt = Receipt.parse(r.json);
		expect(receipt.hashes.map((h) => h.hash)).toEqual([HASH]);
		expect(receipt.request).toMatchObject({ quorum: 3, on_shortfall: 'fail', authorities: ['alpha', 'alpha2', 'beta', 'delta', 'gamma'] });
		expect((await verifyReceipt(receipt, { ...w.container.registry.verifier() })).valid).toBe(true);
	});

	it('accepts several lines of sha256sum output as one request', async () => {
		const other = 'cd'.repeat(32);
		const r = await call(postStamp as Handler, '/api/v1/stamps', text(`${HASH}  a.pdf\n${other}  b.pdf\n`));
		expect(r.status).toBe(201);
		expect(r.json.hashes.map((h: { hash: string }) => h.hash).sort()).toEqual([HASH, other].sort());
		expect(r.json.tree.size).toBe(2);
		expect((await verifyReceipt(Receipt.parse(r.json), { ...w.container.registry.verifier(), documentHashes: [HASH, other] })).valid).toBe(true);
	});

	it('accepts what curl -d sends by default', async () => {
		const r = await call(postStamp as Handler, '/api/v1/stamps', text(HASH, 'application/x-www-form-urlencoded'));
		expect(r.status).toBe(201);
		expect(r.json.window.quorum_requested).toBe(2);
	});

	it('accepts JSON with evidence', async () => {
		const r = await call(postStamp as Handler, '/api/v1/stamps', json({ hash: HASH, servers: ['beta', 'gamma'], quorum: 2, evidence: ['beacon.drand', 'anchor.bitcoin'] }));
		expect(r.status).toBe(201);
		expect(r.json.beacon.round).toBe(1000);
		expect(r.json.anchor.type).toBe('opentimestamps');
	});

	it.each([
		['not a hash', '', 400],
		[HASH.slice(2), '', 400],
		[HASH, '?quorum=0', 400],
		[HASH, '?quorum=two', 400],
		[HASH, '?quorum=99', 400],
		[HASH, '?unknown=1', 400],
		[HASH, '?quorum=2&quorum=3', 400],
		[HASH, '?evidence=moon', 400],
		[HASH, '?on_shortfall=maybe', 400],
		[HASH, '?servers=Not_Valid', 400],
		[HASH, '?servers=nobody', 422],
		[HASH, '?groups=nothing', 422],
		[HASH, '?servers=alpha,alpha2&quorum=2', 422]
	])('rejects %s %s with %i as a problem document', async (body, query, status) => {
		const r = await call(postStamp as Handler, `/api/v1/stamps${query}`, text(body));
		expect(r.status).toBe(status);
		expect(r.headers.get('content-type')).toBe('application/problem+json');
		expect(Problem.parse(r.json).status).toBe(status);
	});

	it('rejects unknown JSON fields, non-objects, mixed forms and large bodies', async () => {
		expect((await call(postStamp as Handler, '/api/v1/stamps', json({ hash: HASH, extra: true }))).status).toBe(400);
		expect((await call(postStamp as Handler, '/api/v1/stamps', json({ hash: HASH, hashes: [HASH] }))).status).toBe(400);
		expect((await call(postStamp as Handler, '/api/v1/stamps', json({ hashes: [HASH, HASH] }))).status).toBe(400);
		expect((await call(postStamp as Handler, '/api/v1/stamps', json({ hashes: Array.from({ length: 101 }, (_, i) => i.toString(16).padStart(64, '0')) }))).status).toBe(400);
		expect((await call(postStamp as Handler, '/api/v1/stamps', json([HASH]))).status).toBe(400);
		expect((await call(postStamp as Handler, '/api/v1/stamps', { ...json({ hash: HASH }), body: '{' })).status).toBe(400);
		expect((await call(postStamp as Handler, '/api/v1/stamps?quorum=2', json({ hash: HASH }))).status).toBe(400);
		expect((await call(postStamp as Handler, '/api/v1/stamps', text('a'.repeat(17_000)))).status).toBe(413);
	});

	it('reports 503 when the requested quorum is not reached in fail mode', async () => {
		w.tsas.beta.mode = 'down';
		w.tsas.gamma.mode = 'down';
		const r = await call(postStamp as Handler, '/api/v1/stamps?quorum=2&on_shortfall=fail', text(HASH));
		w.tsas.beta.mode = 'ok';
		w.tsas.gamma.mode = 'ok';
		expect(r.status).toBe(503);
		expect(r.json.detail).not.toMatch(/Error|stack|at /);
	});
});

describe('limits', () => {
	it('rate limits per client address and says when to retry', async () => {
		const tight = makeWorld({ rateLimitPerMinute: 60, rateLimitBurst: 2 });
		setContainer(tight.container);
		// Frozen time: at 60 per minute a slow stamp (over 1 s) would otherwise refill the bucket.
		const frozen = Date.now();
		tight.clock.now = () => frozen + tight.clock.offset;
		try {
			const statuses = [];
			for (let i = 0; i < 3; i++) statuses.push((await call(postStamp as Handler, '/api/v1/stamps', text(HASH), {}, '198.51.100.7')).status);
			expect(statuses).toEqual([201, 201, 429]);
			const limited = await call(postStamp as Handler, '/api/v1/stamps', text(HASH), {}, '198.51.100.7');
			expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
			expect((await call(postStamp as Handler, '/api/v1/stamps', text(HASH), {}, '198.51.100.8')).status).toBe(201);
			tight.clock.offset += 2_000; // two seconds refill two requests at 60 per minute
			expect((await call(postStamp as Handler, '/api/v1/stamps', text(HASH), {}, '198.51.100.7')).status).toBe(201);
		} finally {
			setContainer(w.container);
		}
	});

	it('refuses work beyond the concurrency limit', async () => {
		w.container.inFlight.count = w.container.config.maxConcurrentStamps;
		const r = await call(postStamp as Handler, '/api/v1/stamps', text(HASH));
		w.container.inFlight.count = 0;
		expect(r.status).toBe(503);
	});
});

describe('upgrade', () => {
	it('completes a pending anchor and rejects receipts it does not fit', async () => {
		const created = await call(postStamp as Handler, '/api/v1/stamps?evidence=anchor.bitcoin', text(HASH));
		w.calendar.confirmed = true;
		const upgraded = await call(postUpgrade as Handler, '/api/v1/receipts/upgrade', json({ receipt: created.json }));
		w.calendar.confirmed = false;
		expect(upgraded.status).toBe(200);
		expect(upgraded.json).toMatchObject({ changed: true, anchored: true });
		expect((await call(postUpgrade as Handler, '/api/v1/receipts/upgrade', json({ receipt: { ...created.json, hashes: [{ ...created.json.hashes[0], hash: 'cd'.repeat(32) }] } }))).status).toBe(422);
		expect((await call(postUpgrade as Handler, '/api/v1/receipts/upgrade', json({ receipt: { nope: 1 } }))).status).toBe(400);
		expect((await call(postUpgrade as Handler, '/api/v1/receipts/upgrade', text('{}'))).status).toBe(415);
	});
});

describe('registry and service endpoints', () => {
	it('lists authorities with quality, location, groups and health', async () => {
		await w.container.health.probeAll();
		const list = AuthorityList.parse((await call(getAuthorities as Handler, '/api/v1/authorities')).json);
		expect(list.health_interval_minutes).toBe(15);
		const alpha = list.authorities.find((a) => a.id === 'alpha')!;
		expect(alpha).toMatchObject({ operator: 'Alpha', quality: 'qualified', country: 'DE', in_default: true });
		expect(alpha.groups).toEqual(expect.arrayContaining(['default', 'qualified', 'country:DE', 'region:eu', 'operator:alpha']));
		expect(alpha.health).toMatchObject({ state: 'up', checks: 1, successes: 1, error: null });
	});

	it('health follows an authority going down and coming back', async () => {
		w.tsas.gamma.mode = 'down';
		w.clock.offset += 20 * 60_000; // the next probe round is due (15 min + 10 % jitter)
		await w.container.health.probeAll();
		expect(w.container.health.of('gamma')).toMatchObject({ state: 'down', latency_ms: null });
		expect(w.container.health.of('gamma').error).toBeTruthy();
		w.tsas.gamma.mode = 'ok';
		w.clock.offset += 20 * 60_000; // beyond 15 min + 10 % jitter
		await w.container.health.probeAll();
		expect(w.container.health.of('gamma').state).toBe('up');
		expect(w.container.health.of('gamma').checks).toBeGreaterThan(w.container.health.of('gamma').successes);
		w.clock.offset = 0;
	});

	it('lists groups with their independent operators', async () => {
		const { groups } = GroupList.parse((await call(getGroups as Handler, '/api/v1/groups')).json);
		expect(groups.find((g) => g.id === 'default')).toMatchObject({ members: ['alpha', 'alpha2', 'beta', 'gamma'], operators: 3 });
		expect(groups.find((g) => g.id === 'qualified')!.members).toEqual(['alpha', 'delta']);
	});

	it('serves trust anchors as PEM and 404 for unknown ids', async () => {
		const pem = await call(getTrust as Handler, '/api/v1/authorities/alpha/trust', {}, { id: 'alpha' });
		expect(pem.text).toMatch(/^-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n$/);
		expect((await call(getTrust as Handler, '/api/v1/authorities/x/trust', {}, { id: 'x' })).status).toBe(404);
	});

	it('describes the service without exposing the private key', async () => {
		const info = ServiceInfo.parse((await call(getService as Handler, '/api/v1/service')).json);
		expect(info.public_key).toBe(w.container.signer.publicKeyHex);
		expect(info.defaults.evidence).toEqual([]);
		expect(info.evidence_available.sort()).toEqual(['anchor.bitcoin', 'beacon.drand']);
	});
});

describe('OpenAPI document', () => {
	const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : e.name === '+server.ts' ? [dir] : []));

	it('has an operation for every route file and a route file for every operation', () => {
		const root = 'src/routes/api/v1';
		const routes = walk(root).map((d) => '/' + relative(root, d).replace(/\[(\w+)\]/g, '{$1}')).sort();
		expect([...new Set(operations.map((o) => o.path))].sort()).toEqual(routes);
	});

	it('is valid OpenAPI 3.1 in the ways that matter: paths, methods, resolvable references', async () => {
		const doc = (await call(getOpenApi as Handler, '/api/v1/openapi.json')).json;
		expect(doc.openapi).toBe('3.1.0');
		for (const op of operations) expect(doc.paths[API_PREFIX + op.path][op.method].operationId).toBe(op.operationId);
		const refs = [...JSON.stringify(doc).matchAll(/"\$ref":"#\/components\/schemas\/([^"]+)"/g)].map((m) => m[1]);
		expect(refs.length).toBeGreaterThan(10);
		for (const ref of refs) expect(doc.components.schemas[ref]).toBeDefined();
		expect(JSON.stringify(doc)).not.toContain('"$id"');
	});

	it('describes the stamp request from the same schema the route validates with', () => {
		const doc = buildOpenApi('https://example.test') as any;
		const post = doc.paths['/api/v1/stamps'].post;
		expect(Object.keys(post.requestBody.content)).toEqual(['application/json', 'text/plain']);
		expect(post.parameters.map((p: { name: string }) => p.name)).toEqual(['quorum', 'servers', 'groups', 'on_shortfall', 'evidence']);
		const schema = doc.components.schemas.StampRequest;
		expect(Object.keys(schema.properties)).toEqual(expect.arrayContaining(['hash', 'hashes']));
		expect(schema.properties.hashes.maxItems).toBe(100);
		expect(schema.additionalProperties).toBe(false);
		expect(schema.properties.quorum).toMatchObject({ type: 'integer', minimum: 1, maximum: 16, default: 2 });
		expect(schema.properties.evidence.items.enum).toEqual(['anchor.bitcoin', 'beacon.drand']);
		expect(Object.keys(post.responses)).toEqual(expect.arrayContaining(['201', '400', '422', '429', '503']));
	});
});
