import { endpoint, ok } from '#lib/server/api/http.ts';
import { authorityInfo } from '#lib/server/api/present.ts';
import { getContainer } from '#lib/server/container.ts';

export const GET = endpoint(() => {
	const c = getContainer();
	return ok({
		health_interval_minutes: c.health.intervalMinutes,
		authorities: [...c.registry.listed.values()].map((a) => authorityInfo(c, a))
	});
});
