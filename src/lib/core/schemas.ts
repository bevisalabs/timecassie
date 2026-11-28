/**
 * Single source of truth for every structure that crosses a boundary: API requests and
 * responses, the receipt format, the registry file. Validation and the OpenAPI document
 * are both derived from these schemas.
 */
import { z } from 'zod';

/** The receipt format: one or more hashes as leaves of a Merkle tree whose root is attested. */
export const RECEIPT_VERSION = 'timecassie-receipt-v1';

export const LIMITS = {
	maxQuorum: 16,
	maxSelection: 32,
	maxTokenBase64: 24_000, // largest token seen is about 10 kB base64
	maxProofBase64: 16_000,
	maxTokensPerEdge: 32,
	maxHashesPerRequest: 100,
	maxBatchLeaves: 100_000,
	/** ceil(log2(maxBatchLeaves)) plus margin */
	maxPathLength: 24
} as const;

export const Hex64 = z
	.string()
	.regex(/^[0-9a-f]{64}$/, '64 lowercase hex characters')
	.meta({ description: 'SHA-256 value as 64 lowercase hex characters', examples: ['e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'] });

export const AuthorityId = z
	.string()
	.regex(/^[a-z0-9][a-z0-9-]{0,31}$/)
	.meta({ description: 'Identifier of a timestamp authority, see GET /api/v1/authorities', examples: ['digicert'] });

export const GroupId = z
	.string()
	.regex(/^[a-z0-9][a-zA-Z0-9:._-]{0,63}$/)
	.meta({ description: 'Identifier of a group of authorities, see GET /api/v1/groups', examples: ['qualified', 'region:eu'] });

export const EvidenceKind = z.enum(['anchor.bitcoin', 'beacon.drand']).meta({
	description:
		'Optional evidence layer. anchor.bitcoin commits the receipt to the Bitcoin blockchain through OpenTimestamps. beacon.drand mixes the current drand randomness round into the lower edge.'
});
export type EvidenceKind = z.infer<typeof EvidenceKind>;

export const Quality = z.enum(['qualified', 'public-ca', 'community', 'unknown']).meta({
	description:
		'qualified: listed as granted qualified timestamp service in an EU trusted list. public-ca: operated by a publicly trusted certificate authority. community: non-profit or individual operator. unknown: cannot be classified, for example because its certificate could only be pinned on first use.'
});
export type Quality = z.infer<typeof Quality>;

export const DeploymentMode = z.enum(['public', 'dedicated']).meta({
	description: 'public: a service open to everyone. dedicated: one person or organisation stamping its own documents at low volume. Selects which terms verdict applies.'
});
export type DeploymentMode = z.infer<typeof DeploymentMode>;

export const TermsVerdict = z.enum(['permitted', 'not_addressed', 'conditioned', 'prohibited']).meta({
	description: 'What the published terms say about this kind of use. not_addressed: the documents are silent, which is not a permission.'
});
export type TermsVerdict = z.infer<typeof TermsVerdict>;

export const ConditionCode = z.enum([
	'rate_limit',
	'volume_limit',
	'delay_between_requests',
	'reasonable_use',
	'non_commercial',
	'personal_use_only',
	'contract_required',
	'subscribers_only',
	'fees_above_quota',
	'members_only',
	'network_restricted',
	'purpose_code_signing',
	'purpose_testing',
	'inform_relying_parties'
]);
export type ConditionCode = z.infer<typeof ConditionCode>;

export const Condition = z.strictObject({
	code: ConditionCode,
	params: z.record(z.string().regex(/^[a-z]+$/), z.union([z.string().max(40), z.int()])).optional()
});
export type Condition = z.infer<typeof Condition>;

export const Terms = z
	.strictObject({
		status: z.enum(['reviewed', 'no_terms_found', 'unreviewed']).meta({ description: 'no_terms_found: no published terms could be found for this service.' }),
		public: TermsVerdict.nullable(),
		dedicated: TermsVerdict.nullable(),
		conditions: z.array(Condition),
		summary: z.string().max(600).nullable().meta({ description: 'Short English summary of the review' }),
		contact: z.string().max(200).nullable(),
		reviewed: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
		sources: z
			.array(
				z.strictObject({
					url: z.url({ protocol: /^https?$/ }),
					title: z.string().min(1).max(200),
					version: z.string().max(80).nullable(),
					lang: z.string().regex(/^[a-z]{2}$/),
					archive: z.boolean().meta({ description: 'Retrieved into docs/terms/<archive>/ by tools/terms-archive.ts; false: link only' })
				})
			)
			.max(12),
		archive: z.string().regex(/^[a-z0-9-]+$/).nullable().meta({ description: 'Folder under docs/terms holding the retrieved documents' })
	})
	.refine((t) => (t.status === 'reviewed') === (t.public !== null && t.dedicated !== null), { message: 'reviewed terms need both verdicts, other states none' })
	.meta({ id: 'Terms' });
export type Terms = z.infer<typeof Terms>;

export const Algorithm = z
	.strictObject({
		signature: z.enum(['RSA', 'ECDSA', 'EdDSA']),
		key: z.string().regex(/^(\d{4}|P-\d{3}|Ed25519)$/),
		digest: z.enum(['SHA-1', 'SHA-256', 'SHA-384', 'SHA-512'])
	})
	.meta({ id: 'Algorithm' });
export type Algorithm = z.infer<typeof Algorithm>;

export const Availability = z.enum(['usable', 'terms', 'weak_algorithm', 'time_shift', 'rate_limited']).meta({
	description:
		'usable: may be queried automatically. terms: its terms and conditions prohibit use by this kind of deployment. weak_algorithm: signs with a weak hashing algorithm (SHA-1). time_shift: its clock was more than the allowed time shift away in the latest probe. rate_limited: it refused our requests; it is left out of stamps until a probe succeeds. Unavailable authorities are never used for stamps; time_shift and rate_limited ones keep being probed (with backoff), so they can recover.'
});
export type Availability = z.infer<typeof Availability>;

export const OnShortfall = z.enum(['best_effort', 'fail']).meta({
	description:
		'What to do when fewer independent operators answer than the requested quorum. best_effort issues the receipt with the quorum that was reached and quorum_met=false. fail returns 503.'
});

export const StampRequest = z
	.strictObject({
		hash: Hex64.optional().meta({ description: 'One hash. Send either hash or hashes.' }),
		hashes: z.array(Hex64).min(1).max(LIMITS.maxHashesPerRequest).optional().meta({ description: 'Several hashes, covered by one receipt. Send either hash or hashes.' }),
		quorum: z.int().min(1).max(LIMITS.maxQuorum).default(2).meta({
			description: 'Minimum number of independent operators that must confirm each edge of the time window.'
		}),
		servers: z.array(AuthorityId).max(LIMITS.maxSelection).default([]).meta({ description: 'Authorities to ask, by id.' }),
		groups: z.array(GroupId).max(LIMITS.maxSelection).default([]).meta({
			description: 'Groups of authorities to ask. The selection is the union of servers and groups. If both are empty, the group "default" is used.'
		}),
		on_shortfall: OnShortfall.default('best_effort'),
		evidence: z.array(EvidenceKind).max(4).default([]).meta({ description: 'Optional evidence layers, none by default.' })
	})
	.refine((r) => (r.hash === undefined) !== (r.hashes === undefined), { message: 'send either hash or hashes', path: ['hash'] })
	.refine((r) => r.hashes === undefined || new Set(r.hashes).size === r.hashes.length, { message: 'hashes must be distinct', path: ['hashes'] })
	.meta({ id: 'StampRequest' });
export type StampRequest = z.infer<typeof StampRequest>;

export const TokenEntry = z
	.strictObject({
		authority: AuthorityId,
		time_ms: z.int().nonnegative().meta({ description: 'Time signed by the authority (genTime), milliseconds since the Unix epoch' }),
		resolution_ms: z.int().min(1).max(1000).meta({ description: 'Granularity of genTime: 1000 for whole seconds' }),
		accuracy_ms: z.int().nonnegative().max(86_400_000).nullable().meta({ description: 'Accuracy used for this token: the larger of what the token states and what the authority documents; null if neither states one' }),
		accuracy_source: z.enum(['token', 'policy', 'regulation', 'none']).meta({ description: 'Where accuracy_ms was stated; none means nothing bounds this authority\'s clock beyond its time step' }),
		token: z.string().max(LIMITS.maxTokenBase64).meta({ description: 'RFC 3161 TimeStampResp, DER, base64' })
	})
	.meta({ id: 'TokenEntry' });
export type TokenEntry = z.infer<typeof TokenEntry>;

export const Window = z
	.strictObject({
		not_before_ms: z.int().nonnegative(),
		not_after_ms: z.int().nonnegative(),
		not_before: z.string().meta({ description: 'ISO 8601 UTC' }),
		not_after: z.string().meta({ description: 'ISO 8601 UTC' }),
		quorum: z.int().min(1).meta({ description: 'Independent operators confirming each edge' }),
		quorum_requested: z.int().min(1),
		quorum_met: z.boolean()
	})
	.meta({ id: 'Window' });
export type Window = z.infer<typeof Window>;

export const Beacon = z
	.strictObject({
		type: z.literal('drand'),
		chain: Hex64,
		round: z.int().positive(),
		signature: z.string().regex(/^[0-9a-f]{2,400}$/),
		randomness: Hex64,
		time_ms: z.int().nonnegative()
	})
	.meta({ id: 'Beacon' });
export type Beacon = z.infer<typeof Beacon>;

/** An OpenTimestamps proof for one digest, as the anchoring service returns it. */
export const Anchor = z
	.strictObject({
		type: z.literal('opentimestamps'),
		digest: Hex64,
		proof: z.string().max(LIMITS.maxProofBase64).meta({ description: 'OpenTimestamps proof (.ots file content), base64' })
	})
	.meta({ id: 'Anchor' });
export type Anchor = z.infer<typeof Anchor>;

const RequestEcho = z.strictObject({
	quorum: z.int().min(1).max(LIMITS.maxQuorum),
	authorities: z.array(AuthorityId).min(1).max(LIMITS.maxSelection),
	on_shortfall: OnShortfall,
	evidence: z.array(EvidenceKind).max(4)
});
const ServiceEcho = z.strictObject({
	public_key: Hex64.meta({ description: 'Ed25519 public key of the issuing service' }),
	software: z
		.strictObject({ name: z.literal('timecassie'), version: z.string().regex(/^[0-9A-Za-z][0-9A-Za-z.+_-]{0,99}$/) })
		.meta({ description: 'The program that issued the receipt: tag-commits-hash[-dirty], from git' }),
	trust_document: Hex64.meta({ description: 'Digest of the trust document the service used (GET /api/v1/trust)' }),
	clock: z
		.strictObject({
			uncertainty_ms: z.int().nonnegative().meta({ description: 'Maximum error of the service clock when the receipt was issued' }),
			ntp_operators: z.int().nonnegative().meta({ description: 'Independent NTP operators that agreed' }),
			roughtime_operators: z.int().nonnegative().meta({ description: 'Roughtime operators that confirmed it (signed answers)' })
		})
		.meta({ description: 'The service clock behind received_ms and responded_ms. The window never depends on it.' }),
	received_ms: z.int().nonnegative(),
	responded_ms: z.int().nonnegative()
});
const Signature = z.string().regex(/^[0-9a-f]{128}$/).meta({ description: 'Ed25519 signature over the canonical receipt body' });
const Path = z.array(Hex64).max(LIMITS.maxPathLength);

export const Leaf = z
	.strictObject({
		hash: Hex64.meta({ description: 'The submitted hash' }),
		nonce: Hex64.meta({ description: 'Random value mixed into the leaf, so that paths reveal nothing about other leaves' }),
		index: z.int().nonnegative(),
		path: Path.meta({ description: 'RFC 9162 inclusion path from this leaf to tree.root' })
	})
	.meta({ id: 'Leaf' });
export type Leaf = z.infer<typeof Leaf>;

export const ReceiptAnchor = z
	.strictObject({
		type: z.literal('opentimestamps'),
		digest: Hex64.meta({ description: 'SHA-256 of this receipt without the anchor' }),
		index: z.int().nonnegative(),
		size: z.int().positive(),
		path: Path,
		root: Hex64.meta({ description: 'Root of the tree of all anchored receipts of the batch; the proof commits to it' }),
		proof: z.string().max(LIMITS.maxProofBase64).meta({ description: 'OpenTimestamps proof for root (.ots file content), base64' })
	})
	.meta({ id: 'ReceiptAnchor' });
export type ReceiptAnchor = z.infer<typeof ReceiptAnchor>;

const receiptBody = {
	version: z.literal(RECEIPT_VERSION),
	hash_alg: z.literal('sha256'),
	hashes: z.array(Leaf).min(1).max(LIMITS.maxHashesPerRequest),
	tree: z.strictObject({
		size: z.int().positive().max(LIMITS.maxBatchLeaves),
		root: Hex64.meta({ description: 'Merkle root over all hashes of the batch; this is what the authorities attested' }),
		closed_ms: z.int().nonnegative().meta({ description: 'The moment the batch was closed' })
	}),
	request: RequestEcho,
	seed: Hex64,
	beacon: Beacon.optional(),
	pre: z.array(TokenEntry).min(1).max(LIMITS.maxTokensPerEdge),
	post: z.array(TokenEntry).min(1).max(LIMITS.maxTokensPerEdge),
	window: Window,
	service: ServiceEcho
};

/** Everything the service signature covers. */
export const ReceiptBody = z.strictObject(receiptBody);
export type ReceiptBody = z.infer<typeof ReceiptBody>;

export const Receipt = z
	.strictObject({ ...receiptBody, signature: Signature, anchor: ReceiptAnchor.optional() })
	.meta({ id: 'Receipt' });
export type Receipt = z.infer<typeof Receipt>;

export const Ticket = z
	.strictObject({
		ticket: z.string().regex(/^[0-9a-f]{32}$/),
		state: z.enum(['pending', 'failed']),
		ready_at_ms: z.int().nonnegative().meta({ description: 'When the batch closes; ask again shortly after' }),
		ready_at: z.string().meta({ description: 'ISO 8601 UTC' }),
		url: z.string().meta({ description: 'Where to fetch the receipt' }),
		hashes: z.int().positive()
	})
	.meta({ id: 'Ticket' });
export type Ticket = z.infer<typeof Ticket>;

export const Health = z
	.strictObject({
		state: z.enum(['up', 'down', 'rate_limited', 'unknown', 'not_contacted']).meta({ description: 'rate_limited: the authority refused our requests (HTTP 429 or "not granted"); probes back off' }),
		checked_ms: z.int().nonnegative().nullable(),
		latency_ms: z.int().nonnegative().nullable(),
		clock_offset_ms: z.int().nullable().meta({ description: 'Signed time of the authority minus this server clock at the probe' }),
		since_ms: z.int().nonnegative().nullable().meta({ description: 'Start of the current state' }),
		checks: z.int().nonnegative(),
		successes: z.int().nonnegative(),
		error: z.string().nullable().meta({ description: 'Short code of the latest failure, for example timeout, network, http_503, token_signature' }),
		observed_algorithm: z.string().nullable().meta({ description: 'Signature algorithm seen in the latest probe' }),
		algorithm_mismatch: z.boolean().meta({ description: 'The observed algorithm differs from the registry' }),
		time_shift: z.boolean().meta({ description: 'The latest probe proved a clock difference beyond the allowed time shift' }),
		next_check_ms: z.int().nullable().meta({ description: 'When this authority is probed next (interval, jitter, backoff after refusals)' })
	})
	.meta({ id: 'Health' });
export type Health = z.infer<typeof Health>;

export const QualityEvidence = z.strictObject({
	list_country: z.string().length(2),
	provider: z.string(),
	service: z.string(),
	matched: z.enum(['signer', 'issuer']).meta({ description: 'Which key of the token chain is listed' }),
	checked: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
});

/** One pinned certificate of an authority, inline in the trust document. */
export const TrustAnchor = z.strictObject({
	der: z.base64().max(16_384).meta({ description: 'DER certificate, base64' }),
	sha256: Hex64.meta({ description: 'SHA-256 of the DER bytes; checked at load' }),
	source: z.enum(['trusted-list', 'system-store', 'operator', 'first-use']).meta({ description: 'Where the certificate was obtained' }),
	subject: z.string().max(400)
});
export type TrustAnchor = z.infer<typeof TrustAnchor>;

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const AccuracyMs = z.int().nonnegative().max(3_600_000);

/**
 * What an authority's clock is stated to achieve. Only statements found are recorded, never
 * an assumption: `policy` is the authority's own published document, `regulation` a binding
 * rule it operates under, `token` what its signed tokens state (observed on `observed`).
 */
export const ClockStatement = z.discriminatedUnion('source', [
	z.strictObject({
		source: z.enum(['policy', 'regulation']),
		accuracy_ms: AccuracyMs,
		document: z.string().regex(/^docs\/terms\/[a-z0-9-]+\/[A-Za-z0-9._-]+$/).nullable().meta({ description: 'Archived copy, if any' }),
		url: z.url({ protocol: /^https$/ }),
		section: z.string().min(1).max(200),
		quote: z.string().min(1).max(600),
		translation: z.string().max(600).nullable(),
		found: IsoDate
	}),
	z.strictObject({ source: z.literal('token'), accuracy_ms: AccuracyMs, resolution_ms: z.int().min(1).max(1000), observed: IsoDate })
]);
export type ClockStatement = z.infer<typeof ClockStatement>;

export const AuthorityInfo = z
	.strictObject({
		id: AuthorityId,
		name: z.string(),
		operator: z.string().meta({ description: 'Independent entity. The quorum counts operators, not authorities.' }),
		url: z.string(),
		country: z.string().length(2).meta({ description: 'ISO 3166-1 alpha-2 seat of the signing entity' }),
		region: z.string(),
		quality: Quality,
		quality_evidence: QualityEvidence.nullable(),
		algorithm: Algorithm,
		availability: Availability,
		terms: Terms,
		terms_verdict: TermsVerdict.nullable().meta({ description: 'The verdict for the deployment mode of this server' }),
		aliases: z.array(z.string()).meta({ description: 'Other URLs answering with the same signing key' }),
		anchor_source: z.enum(['trusted-list', 'system-store', 'operator', 'first-use']),
		stated_accuracy: z
			.strictObject({ accuracy_ms: z.int().nonnegative(), source: z.enum(['token', 'policy', 'regulation']) })
			.nullable()
			.meta({ description: 'Largest accuracy the authority states (in its documents or tokens), and where. null: none stated; nothing is assumed.' }),
		clock_statements: z.array(ClockStatement).meta({ description: 'Every statement found about this authority\'s clock, with source' }),
		in_default: z.boolean(),
		groups: z.array(GroupId),
		trust_anchor_sha256: z.array(Hex64),
		health: Health
	})
	.meta({ id: 'Authority' });
export type AuthorityInfo = z.infer<typeof AuthorityInfo>;

export const AuthorityList = z
	.strictObject({
		health_interval_minutes: z.int().positive(),
		authorities: z.array(AuthorityInfo)
	})
	.meta({ id: 'AuthorityList' });

export const GroupInfo = z
	.strictObject({
		id: GroupId,
		kind: z.enum(['explicit', 'quality', 'region', 'country', 'operator', 'algorithm', 'digest', 'terms', 'accuracy', 'blocked']),
		selectable: z.boolean().meta({ description: 'false for groups of authorities this server never contacts' }),
		members: z.array(AuthorityId),
		operators: z.int().nonnegative()
	})
	.meta({ id: 'Group' });
export type GroupInfo = z.infer<typeof GroupInfo>;

export const GroupList = z.strictObject({ groups: z.array(GroupInfo) }).meta({ id: 'GroupList' });

/** The service's reference clock (SNTP agreed by independent operators, checked with Roughtime). */
export const ClockInfo = z
	.strictObject({
		synced: z.boolean().meta({ description: 'false: stamping is refused until the clock is confirmed again' }),
		uncertainty_ms: z.int().nonnegative().nullable(),
		ntp_operators: z.int().nonnegative(),
		roughtime_operators: z.int().nonnegative(),
		reason: z.enum(['pending', 'ntp_insufficient', 'ntp_disagree', 'uncertainty', 'roughtime_insufficient', 'roughtime_disagree']).nullable(),
		max_uncertainty_ms: z.int().positive(),
		min_agreeing: z.int().positive(),
		min_roughtime_agreeing: z.int().nonnegative(),
		interval_seconds: z.int().positive(),
		checked_ms: z.int().nullable(),
		ntp: z.array(
			z.strictObject({
				host: z.string(),
				operator: z.string(),
				ok: z.boolean(),
				error: z.string().nullable(),
				delay_ms: z.int().nullable(),
				bound_ms: z.int().nullable(),
				stratum: z.int().nullable()
			})
		),
		roughtime: z.array(
			z.strictObject({ host: z.string(), operator: z.string(), ok: z.boolean(), error: z.string().nullable(), agrees: z.boolean().nullable(), radius_ms: z.int().nullable() })
		)
	})
	.meta({ id: 'ClockInfo' });
export type ClockInfo = z.infer<typeof ClockInfo>;

export const ServiceInfo = z
	.strictObject({
		name: z.string(),
		version: z.string().meta({ description: 'Program version: tag-commits-hash[-dirty], from git' }),
		receipt_version: z.literal(RECEIPT_VERSION),
		stamp_mode: z.enum(['instant', 'batched']),
		batch_at_seconds: z.array(z.int().min(0).max(59)).meta({ description: 'Seconds of each minute at which batches close (batched mode)' }),
		max_hashes_per_request: z.int().positive(),
		public_key: Hex64,
		signature_algorithm: z.literal('Ed25519'),
		deployment_mode: DeploymentMode,
		authentication: z.enum(['off', 'password']).meta({ description: 'password: every request needs a user of this instance (HTTP Basic, or a session from /login)' }),
		source: z
			.strictObject({ url: z.url(), license: z.literal('AGPL-3.0-only') })
			.meta({ description: 'Where the source code of this running version is (AGPL-3.0 section 13)' }),
		defaults: z.strictObject({ quorum: z.int(), group: GroupId, evidence: z.array(EvidenceKind) }),
		limits: z.strictObject({
			max_quorum: z.int(),
			requests_per_minute: z.int(),
			burst: z.int()
		}),
		evidence_available: z.array(EvidenceKind),
		max_time_shift_seconds: z.int().positive().meta({ description: 'Authorities whose clock is further off are not used' }),
		clock: ClockInfo,
		trust_document: Hex64.meta({ description: 'Digest of the trust document in use, see GET /api/v1/trust' })
	})
	.meta({ id: 'ServiceInfo' });
export type ServiceInfo = z.infer<typeof ServiceInfo>;

export const HistoryRange = z.enum(['24h', '7d', '30d', '90d']).meta({ description: 'Time range; buckets are 5 min, 1 h, 6 h and 1 day' });
export type HistoryRange = z.infer<typeof HistoryRange>;

const MinAvgMax = z.strictObject({ min: z.int(), avg: z.int(), max: z.int() });

export const HistoryResponse = z
	.strictObject({
		authority: AuthorityId,
		range: HistoryRange,
		from_ms: z.int(),
		to_ms: z.int(),
		bucket_ms: z.int().positive(),
		max_time_shift_ms: z.int().positive(),
		retention_days: z.int().positive(),
		buckets: z.array(
			z.strictObject({
				start_ms: z.int(),
				checks: z.int().nonnegative(),
				successes: z.int().nonnegative(),
				latency: MinAvgMax.nullable().meta({ description: 'Milliseconds, successful probes only' }),
				offset: z
					.strictObject({ min: z.int(), avg: z.int(), max: z.int(), low: z.int(), high: z.int() })
					.nullable()
					.meta({ description: 'Clock of the authority minus ours, milliseconds: estimates (min/avg/max) and the proven range (low/high)' }),
				time_shifts: z.int().nonnegative()
			})
		).meta({ description: 'Only buckets that contain probes' }),
		failures: z.array(z.strictObject({ checked_ms: z.int(), error: z.string().nullable() })).meta({ description: 'Latest failed probes in the range, newest first, at most 20' })
	})
	.meta({ id: 'HealthHistory' });

export const UpgradeRequest = z.strictObject({ receipt: Receipt }).meta({ id: 'UpgradeRequest' });
export const UpgradeResponse = z
	.strictObject({
		receipt: Receipt,
		changed: z.boolean(),
		anchored: z.boolean().meta({ description: 'True when the proof now reaches a Bitcoin block' })
	})
	.meta({ id: 'UpgradeResponse' });

/** RFC 9457 problem details. */
export const Problem = z
	.strictObject({
		type: z.string(),
		title: z.string(),
		status: z.int(),
		detail: z.string().optional(),
		errors: z.array(z.strictObject({ path: z.string(), message: z.string() })).optional()
	})
	.meta({ id: 'Problem' });
export type Problem = z.infer<typeof Problem>;


/** One authority in the trust document. */
export const RegistryEntry = z.strictObject({
	id: AuthorityId,
	name: z.string().min(1),
	operator: z.string().min(1),
	url: z.url({ protocol: /^https?$/ }),
	country: z.string().regex(/^[A-Z]{2}$/),
	region: z.enum(['eu', 'europe', 'americas', 'asia', 'other']),
	quality: Quality,
	quality_evidence: QualityEvidence.nullable(),
	algorithm: Algorithm,
	trust_anchors: z.array(TrustAnchor).min(1).max(4),
	probe: z
		.strictObject({ interval_minutes: z.int().min(1).max(1440) })
		.optional()
		.meta({ description: 'Own health-probe interval; never below the published-limit rule' }),
	requests: z
		.strictObject({
			count: z.int().min(1).max(1_000_000),
			period: z.string().regex(/^\d+ (s|min|h|day)$/),
			note: z.string().max(300)
		})
		.optional()
		.meta({ description: 'Request budget for probes and stamps together, where the operator publishes no number' }),
	clock: z.strictObject({ statements: z.array(ClockStatement).max(6) }),
	aliases: z.array(z.url({ protocol: /^https?$/ })).max(8),
	terms: Terms,
	technical_block: z.enum(['weak_algorithm']).nullable(),
	default: z.boolean(),
	enabled: z.boolean()
});
export type RegistryEntry = z.infer<typeof RegistryEntry>;

const Host = z.string().regex(/^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/);
const HttpsBase = z.url({ protocol: /^https$/ }).refine((u) => !u.endsWith('/'), 'no trailing slash');

/** Everything this instance trusts and contacts. Required at start; nothing else can change it. */
export const TrustDocument = z
	.strictObject({
		format: z.literal('timecassie-trust-v1'),
		updated: IsoDate,
		authorities: z.array(RegistryEntry).min(1).max(200),
		beacon: z.strictObject({
			drand: z.strictObject({
				chain: Hex64,
				genesis_s: z.int().positive(),
				period_s: z.int().positive().max(60),
				endpoints: z.array(HttpsBase).min(1).max(8)
			})
		}),
		anchoring: z.strictObject({
			opentimestamps: z.strictObject({
				calendars: z.array(HttpsBase).min(1).max(8),
				allowed_calendar_domains: z.array(z.string().regex(/^\.[a-z0-9.-]+$/)).min(1).max(16),
				block_explorers: z.array(HttpsBase).min(1).max(8)
			})
		}),
		time: z.strictObject({
			ntp: z.array(z.strictObject({ host: Host, port: z.int().min(1).max(65535).optional(), operator: z.string().min(1), note: z.string().max(200) })).min(3).max(16),
			roughtime: z.array(z.strictObject({
				host: Host,
				port: z.int().min(1).max(65535),
				operator: z.string().min(1),
				public_key: z.base64().length(44).meta({ description: 'Long-term Ed25519 public key, base64' }),
				version: z.string().min(1).max(40),
				source: z.url({ protocol: /^https$/ })
			})).max(16),
			min_agreeing: z.int().min(3).max(16).meta({ description: 'Independent operators whose time must agree' }),
			min_roughtime_agreeing: z.int().min(0).max(16).meta({ description: 'Roughtime operators that must confirm the SNTP time (authenticated check)' }),
			max_uncertainty_ms: z.int().min(1).max(1000)
		})
	})
	.superRefine((d, ctx) => {
		const ids = d.authorities.map((a) => a.id);
		if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: 'duplicate authority id', path: ['authorities'] });
		const ntpOperators = new Set(d.time.ntp.map((n) => n.operator)).size;
		if (ntpOperators < d.time.min_agreeing) ctx.addIssue({ code: 'custom', message: 'fewer independent NTP operators than min_agreeing', path: ['time', 'ntp'] });
		const roughOperators = new Set(d.time.roughtime.map((r) => r.operator)).size;
		if (roughOperators < d.time.min_roughtime_agreeing) ctx.addIssue({ code: 'custom', message: 'fewer Roughtime operators than min_roughtime_agreeing', path: ['time', 'roughtime'] });
	})
	.meta({ id: 'TrustDocument' });
export type TrustDocument = z.infer<typeof TrustDocument>;

/** The trust document as this service publishes it, signed with its service key (core/trust.ts). */
export const SignedTrustDocument = z
	.strictObject({
		format: z.literal('timecassie-trust-signed-v1'),
		document: TrustDocument,
		digest: Hex64.meta({ description: 'SHA-256 of "timecassie/v1/trust\\0" || canonical JSON of document; receipts name it in service.trust_document' }),
		public_key: Hex64.meta({ description: 'Ed25519 public key of this service' }),
		signature: z.string().regex(/^[0-9a-f]{128}$/).meta({ description: 'Ed25519 over the same bytes as the digest' })
	})
	.meta({ id: 'SignedTrustDocument' });
export type SignedTrustDocument = z.infer<typeof SignedTrustDocument>;
