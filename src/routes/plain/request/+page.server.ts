import { authorityInfo } from '#lib/server/api/present.ts';
import { getContainer } from '#lib/server/container.ts';

export const load = ({ url }) => {
	const c = getContainer();
	const all = [...c.registry.listed.values()].map((a) => authorityInfo(c, a)).sort((a, b) => a.name.localeCompare(b.name));
	const chosen = all.find((a) => a.id === url.searchParams.get('authority')) ?? null;
	return {
		list: all.map((a) => ({ id: a.id, name: a.name, availability: a.availability })),
		authority: chosen && { id: chosen.id, name: chosen.name, url: chosen.url, availability: chosen.availability, anchorSource: chosen.anchor_source },
		origin: url.origin,
		shift: c.config.maxTimeShiftMs / 1000
	};
};
