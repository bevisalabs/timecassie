/** Internal objects to public API shapes. */
import { availabilityOf, inDefault, verdictFor } from '#lib/core/policy.ts';
import { statedAccuracy } from '#lib/core/trust.ts';
import { LIMITS, RECEIPT_VERSION, type AuthorityInfo, type ServiceInfo } from '#lib/core/schemas.ts';
import type { Container } from '../container.ts';
import { VERSION } from '../version.ts';
import type { Authority } from '../ports.ts';

export function authorityInfo(c: Container, a: Authority): AuthorityInfo {
	return {
		id: a.id,
		name: a.name,
		operator: a.operator,
		url: a.url,
		country: a.country,
		region: a.region,
		quality: a.quality,
		quality_evidence: a.quality_evidence,
		algorithm: a.algorithm,
		availability: availabilityOf(a, c.registry.mode) === 'usable' ? (c.health.pauseReason(a.id) ?? 'usable') : availabilityOf(a, c.registry.mode),
		terms: a.terms,
		terms_verdict: verdictFor(a.terms, c.registry.mode),
		aliases: a.aliases,
		anchor_source: a.trust_anchors[0].source,
		stated_accuracy: statedAccuracy(a.clock.statements),
		clock_statements: a.clock.statements,
		in_default: inDefault(a, c.registry.mode),
		groups: c.registry.groupsOf(a.id),
		trust_anchor_sha256: a.anchorSha256,
		health: c.health.of(a.id)
	};
}

export function serviceInfo(c: Container): ServiceInfo {
	return {
		name: 'timecassie',
		version: VERSION,
		receipt_version: RECEIPT_VERSION,
		stamp_mode: c.config.stampMode,
		batch_at_seconds: c.config.batchAtSeconds,
		max_hashes_per_request: c.config.maxHashesPerRequest,
		public_key: c.signer.publicKeyHex,
		signature_algorithm: 'Ed25519',
		deployment_mode: c.registry.mode,
		authentication: c.config.authMode,
		source: { url: c.config.sourceUrl, license: 'AGPL-3.0-only' },
		defaults: { quorum: c.config.defaultQuorum, group: 'default', evidence: [] },
		limits: { max_quorum: LIMITS.maxQuorum, requests_per_minute: c.config.rateLimitPerMinute, burst: c.config.rateLimitBurst },
		evidence_available: c.stamps.evidenceAvailable,
		max_time_shift_seconds: c.config.maxTimeShiftMs / 1000,
		clock: c.clockInfo(),
		trust_document: c.registry.digest
	};
}
