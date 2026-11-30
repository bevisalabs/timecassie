import { redirect } from '@sveltejs/kit';
import { statedAccuracy } from '#lib/core/trust.ts';
import { authorityInfo } from '#lib/server/api/present.ts';
import { rateLimit, withSlot } from '#lib/server/api/http.ts';
import { getContainer } from '#lib/server/container.ts';
import { formValues, refusal, stampRequestFrom } from '#lib/plain/forms.ts';
import { langOf, plainHref } from '#lib/plain/link.ts';

export const load = () => {
	const c = getContainer();
	const authorities = [...c.registry.authorities.values()]
		.map((a) => authorityInfo(c, a))
		.filter((a) => a.availability === 'usable')
		.sort((a, b) => a.quality.localeCompare(b.quality) || a.name.localeCompare(b.name))
		.map((a) => ({ id: a.id, name: a.name, operator: a.operator, quality: a.quality, country: a.country, accuracy: statedAccuracy(a.clock_statements), health: a.health.state }));
	return {
		authorities,
		// Same preselection as the full page: the community-run authorities.
		preselected: authorities.filter((a) => a.quality === 'community').map((a) => a.id),
		quorum: c.config.defaultQuorum,
		stampMode: c.config.stampMode,
		batchAt: c.config.batchAtSeconds,
		clockSynced: c.clock.status().synced
	};
};

export const actions = {
	default: async (event) => {
		const form = await event.request.formData();
		const values = formValues(form);
		const c = getContainer();
		let ticket: string | null = null;
		try {
			rateLimit(event);
			const prepared = c.stamps.prepare(stampRequestFrom(form, c.config.defaultQuorum));
			if (c.config.stampMode === 'instant') {
				const [outcome] = await withSlot(() => c.stamps.issue([prepared], c.clock.now()));
				if ('error' in outcome) throw outcome.error;
				return { receipt: outcome.receipt, values };
			}
			ticket = c.batches.submit(prepared).ticket;
		} catch (e) {
			return refusal(e, values);
		}
		redirect(303, plainHref(langOf(event.url), `/ticket/${ticket}`));
	}
};
