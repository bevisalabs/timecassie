import { getContainer } from '#lib/server/container.ts';

export const load = async () => {
	const c = getContainer();
	const doc = c.registry.document;
	const signed = await c.signedTrust();
	return {
		digest: c.registry.digest,
		updated: doc.updated,
		authorities: doc.authorities.length,
		anchors: doc.authorities.reduce((n, a) => n + a.trust_anchors.length, 0),
		clock: c.clockInfo(),
		ntp: doc.time.ntp.map((n) => ({ host: n.host, operator: n.operator })),
		roughtime: doc.time.roughtime.map((r) => ({ host: `${r.host}:${r.port}`, operator: r.operator, key: r.public_key, version: r.version })),
		rules: { min: doc.time.min_agreeing, minRough: doc.time.min_roughtime_agreeing, max: doc.time.max_uncertainty_ms },
		signature: signed.signature,
		publicKey: signed.public_key
	};
};
