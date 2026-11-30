import { iso } from '#lib/core/receipt.ts';
import type { Ticket } from '#lib/core/schemas.ts';
import { ApiError, endpoint, ok, problem } from '#lib/server/api/http.ts';
import { getContainer } from '#lib/server/container.ts';

export const GET = endpoint((event) => {
	const id = event.params.ticket ?? '';
	if (!/^[0-9a-f]{32}$/.test(id)) throw new ApiError(404, 'unknown or expired ticket');
	const c = getContainer();
	const record = c.tickets.get(id);
	if (!record) throw new ApiError(404, 'unknown or expired ticket');
	if (record.state === 'done') return new Response(record.receipt + '\n', { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
	if (record.state === 'failed') return problem(record.error?.status ?? 503, record.error?.detail);
	// Still waiting for the batch (or for its attestation, a few seconds after it closed).
	const wait = Math.max(1, Math.ceil((record.ready_ms - c.clock.now()) / 1000) + 1);
	const body: Ticket = { ticket: id, state: 'pending', ready_at_ms: record.ready_ms, ready_at: iso(record.ready_ms), url: `/api/v1/stamps/${id}`, hashes: record.hashes };
	return ok(body, 202, { 'Retry-After': String(wait) });
});
