import { HistoryRange } from '#lib/core/schemas.ts';
import { ApiError, endpoint, ok } from '#lib/server/api/http.ts';
import { getContainer } from '#lib/server/container.ts';

const RANGES = { '24h': [86_400_000, 300_000], '7d': [604_800_000, 3_600_000], '30d': [2_592_000_000, 21_600_000], '90d': [7_776_000_000, 86_400_000] } as const;

export const GET = endpoint((event) => {
	const c = getContainer();
	const id = event.params.id ?? '';
	if (!c.registry.listed.has(id)) throw new ApiError(404, 'unknown authority');
	for (const key of event.url.searchParams.keys()) if (key !== 'range') throw new ApiError(400, `unknown query parameter "${key}"`);
	const parsed = HistoryRange.safeParse(event.url.searchParams.get('range') ?? '24h');
	if (!parsed.success) throw new ApiError(400, 'range must be one of 24h, 7d, 30d, 90d');
	const [span, bucket] = RANGES[parsed.data];
	// Align to whole buckets so that consecutive requests show the same buckets.
	const to = Math.ceil(getContainer().clock.now() / bucket) * bucket;
	const from = to - span;
	return ok(
		{
			authority: id,
			range: parsed.data,
			from_ms: from,
			to_ms: to,
			bucket_ms: bucket,
			max_time_shift_ms: c.config.maxTimeShiftMs,
			retention_days: c.health.retentionDays,
			buckets: c.history.buckets(id, from, to, bucket),
			failures: c.history.failures(id, from, 20)
		},
		200,
		{ 'Cache-Control': 'max-age=60' }
	);
});
