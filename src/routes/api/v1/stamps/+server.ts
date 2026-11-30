import { iso } from '#lib/core/receipt.ts';
import type { Ticket } from '#lib/core/schemas.ts';
import { endpoint, ok, rateLimit, withSlot } from '#lib/server/api/http.ts';
import { parseStampRequest } from '#lib/server/api/stamp-request.ts';
import { getContainer } from '#lib/server/container.ts';

export const POST = endpoint(async (event) => {
	rateLimit(event);
	const c = getContainer();
	const prepared = c.stamps.prepare(await parseStampRequest(event.request, event.url, c.config.defaultQuorum));
	if (c.config.stampMode === 'instant') {
		const [outcome] = await withSlot(() => c.stamps.issue([prepared], c.clock.now()));
		if ('error' in outcome) throw outcome.error;
		return ok(outcome.receipt, 201);
	}
	const { ticket, readyMs } = c.batches.submit(prepared);
	const url = `/api/v1/stamps/${ticket}`;
	const body: Ticket = { ticket, state: 'pending', ready_at_ms: readyMs, ready_at: iso(readyMs), url, hashes: prepared.hashes.length };
	return ok(body, 202, { Location: url, 'Retry-After': String(Math.max(1, Math.ceil((readyMs - c.clock.now()) / 1000) + 1)) });
});
