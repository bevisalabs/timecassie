import { error } from '@sveltejs/kit';
import { Receipt } from '#lib/core/schemas.ts';
import { getContainer } from '#lib/server/container.ts';

export const load = ({ params }) => {
	if (!/^[0-9a-f]{32}$/.test(params.id)) error(404, 'unknown or expired ticket');
	const c = getContainer();
	const record = c.tickets.get(params.id);
	if (!record) error(404, 'unknown or expired ticket');
	if (record.state === 'done') return { state: 'done' as const, receipt: Receipt.parse(JSON.parse(record.receipt!)) };
	if (record.state === 'failed') return { state: 'failed' as const, error: record.error?.detail ?? 'failed' };
	return { state: 'pending' as const, seconds: Math.max(1, Math.ceil((record.ready_ms - c.clock.now()) / 1000) + 1) };
};
