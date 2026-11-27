import { getContainer } from '#lib/server/container.ts';

export const load = () => {
	const c = getContainer();
	const doc = c.registry.document;
	return {
		digest: c.registry.digest,
		updated: doc.updated,
		authorities: doc.authorities.length,
		anchors: doc.authorities.reduce((n, a) => n + a.trust_anchors.length, 0),
		clock: c.clockInfo()
	};
};
