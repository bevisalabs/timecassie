import { UpgradeRequest } from '#lib/core/schemas.ts';
import { endpoint, ok, rateLimit, readJson, withSlot } from '#lib/server/api/http.ts';
import { getContainer } from '#lib/server/container.ts';

const MAX_BODY = 400_000;

export const POST = endpoint(async (event) => {
	rateLimit(event);
	const { receipt } = UpgradeRequest.parse(await readJson(event.request, MAX_BODY));
	return ok(await withSlot(() => getContainer().stamps.upgrade(receipt)));
});
