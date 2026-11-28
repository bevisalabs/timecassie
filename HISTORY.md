# History of security-relevant changes

## 2026-11-28: authentication; origin check for all changing requests

- New: `AUTH_MODE=password` closes every page and API route behind a login (htpasswd
  users file with bcrypt, session cookies, HTTP Basic for the API). Fails closed on a
  missing or malformed users file.
- Fixed: SvelteKit's form-origin (CSRF) check was turned off in `vite.config.ts` for the
  sake of curl, and the replacement in `hooks.server.ts` only covered `/api/`. Other sites
  could post to the plain-style forms (and would have reached the login and logout). Now
  every changing request whose Origin is another site gets 403; clients without Origin
  (curl, scripts) are unaffected.

Compatibility: ServiceInfo gains `authentication` and `source`; the container health check
uses `/healthz`. No migration; rollback possible (with `AUTH_MODE=off` nothing changes).

## 2026-11-28: probe backoff, per-authority intervals and request budgets

- Belgium's timestamp service (behind Cloudflare) answered HTTP 429 to most health probes
  and stayed blocked for hours; probes kept going every 15 min, which kept the block alive.
  Now: refusals (429, "not granted") put an authority into `rate_limited` (left out of
  stamps) with doubling backoff up to a day and Retry-After honoured; intervals per
  authority from the trust document; jitter and spread starts; one request budget per
  authority for probes and stamps together. Requests beyond a budget are never sent.

Compatibility: Health gains `state: rate_limited` and `next_check_ms`; Availability gains
`rate_limited`; the trust document gains optional `probe` and `requests`. No migration.

## 2026-11-27: renamed to TimeCassie; format restarts at v1

- All identifiers that are hashed or signed changed: domain tags `timecassie/v1/…`
  (pre, bind, leaf, receipt, anchor, blind, trust), receipt format
  `timecassie-receipt-v1`, trust formats `timecassie-trust-v1` and
  `timecassie-trust-signed-v1`, `service.software.name` `timecassie`, receipt file marker
  `timecassie: 1`. Pinned vectors in tests/core.test.ts replaced (independently
  recomputed with Python hashlib).

Compatibility: receipts and trust documents of the old name do not verify (no backwards
compatibility, by decision); no migration. The Docker data volume is now
`timecassie-data`, so a container starts with a new signing key, health history and
tickets; the old volume `timething_timething-data` can be removed by hand.

## 2026-11-27: smaller runtime image, current dependencies

- The runtime image no longer contains build tools or package managers: plain Alpine,
  the Node binary and its libraries; npm, npx, corepack, yarn and apk are absent.
  Development packages that `npm prune` had left behind are gone (clean production
  install in its own stage). Base images pinned by digest; source maps not shipped.
- pkijs 3 → 4 and asn1js 3 → 4 (token verification). All tests, including the real
  token fixtures, pass unchanged. TypeScript stays at 6: SvelteKit and svelte-check do
  not support 7 yet.

Compatibility: no format or API change. No migration.

## 2026-11-27: verifier performs the salt step itself

- The verification overview reported only "valid" for salted receipts: the page and the
  CLI blinded the file hash before handing it over, so the report could not show that a
  salt was involved. The verifier now takes the plain file hash and the salt, computes
  `SHA-256("timething/v2/blind\0" || salt || file hash)` itself and reports the step
  (`document_blinded`, with file hash, salt and blinded hash). An invalid salt fails.

Compatibility: `VerifyOptions.salt` is new; callers that pass already blinded hashes
without a salt behave as before. No migration.

## 2026-11-27: one trust document; own reference clock; accuracy only as stated

- **Trust in one place, fixed at start.** `config/authorities.json`, `config/trust/*.pem`
  and the drand, calendar and explorer constants in code are replaced by
  `config/services.json`. It must exist and be valid; anchors are inline and checked
  against their SHA-256 at load. Nothing at run time can change it. The CSP is generated
  from it. It is published signed (`GET /api/v1/trust`), receipts name its digest.
- **The host clock is no longer trusted.** Service time comes from a reference clock in
  its own thread: NTP agreed by independent operators, confirmed by signed Roughtime
  answers, on the monotonic clock. Stamping is refused (503) while it is not confirmed.
  Before, a wrong or manipulated host clock skewed every time-shift measurement, could
  make honest authorities look shifted or shifted ones look honest, and went into
  receipt times unnoticed.
- **No assumed accuracy.** Each token now uses the larger of its own stated accuracy and
  the one its authority documents (Portugal: token ±1 ms, policy 1 s), recorded as
  `accuracy_ms` and `accuracy_source`. A verifier applies its own trust document.
- The resolution read from a GeneralizedTime is conservative: trailing zeros are not
  encoded (RFC 3161 section 2.4.2), so `.120` reads as a 10 ms step.

Compatibility: receipts gain `service.trust_document`, `service.clock` and per-token
`accuracy_source`; earlier receipts do not verify (no backwards compatibility, by
decision). Configuration: the old registry files are gone; `config/services.json` is
required. No migration, no rollback.

## 2026-11-27: window bounds include time step and stated accuracy

- **Overstated precision.** The window was computed from the tokens' times as if they were
  exact. Authorities truncate to their time step (mostly whole seconds) and state an
  accuracy, so a window of "831.000 to 831.000" claimed millisecond precision the tokens
  do not have. Each token now proves `[genTime - accuracy, genTime + step - 1 ms + accuracy]`;
  the lower edge uses the earliest, the upper edge the latest moment. Time-shift detection
  uses the same ranges. Token entries record `resolution_ms` and `accuracy_ms`; the
  verifier recomputes them from the token.
- A token that states no accuracy counts as exact within its time step (RFC 3161 leaves
  the accuracy to "other means" then).

Compatibility: receipts issued before this change lack the new token fields and do not
verify (no backwards compatibility, by decision). No migration.

## 2026-11-27: receipt format v2 (Merkle batches), batched mode, blinding by default

- **One format, `timething-receipt-v2`.** Every receipt covers one or more hashes as
  leaves of an RFC 9162 Merkle tree; only the root is attested. Each leaf carries a fresh
  random nonce, so an inclusion path reveals nothing about other leaves. Domain tags moved
  to `timething/v2/...`, including the client-side blinding tag. v1 receipts are no longer
  verified (by decision: no backwards compatibility).
- **Batched mode.** Requests of a time step share one tree and one request per authority,
  which keeps a public deployment within the authorities' published rate limits. Tickets
  are 128-bit random values. The lower edge is shared by all receipts of a batch (it is
  part of what the upper edge signs); the upper edge of each receipt contains only its own
  selection's tokens.
- **Bitcoin anchor per batch** over a second tree of the anchored receipts.
- **Blinding on by default** in the page.

Compatibility: breaking. v1 receipts and the v1 blinding tag are not readable any more;
no migration. Rollback: previous commit. Deprecated: nothing.

## 2026-11-26: unavailability reasons, time shift

- Authorities are unavailable for automatic querying for three reasons: terms and
  conditions (prohibited for the active deployment mode), weak hashing algorithm (SHA-1),
  and too much time shift (clock proven more than `MAX_TIME_SHIFT_SECONDS`, default 3,
  away in the latest probe). The time-shift check replaces the 30-second answer check
  and only counts proven shift, never latency or rounding to whole seconds.
- The manual-request page shows commands for every authority, with the reason it is
  unavailable for automatic querying.

Compatibility: `MAX_CLOCK_SKEW_SECONDS` is replaced by `MAX_TIME_SHIFT_SECONDS`.
`availability` values are now `usable`, `terms`, `weak_algorithm`, `time_shift`; groups
`blocked:*` are renamed `unavailable:*`. Receipts unchanged; no migration.

## 2026-11-26: terms-based availability, SHA-1 rejection

- **Authorities used against their terms.** The default group contained IdenTrust,
  Sectigo and GlobalSign, whose terms forbid this kind of use (IdenTrust: no service
  bureau, tokens for internal use only, request data may be published; Sectigo and
  GlobalSign: free only for their own code-signing customers). Each authority now carries
  a reviewed terms verdict; prohibited ones are never contacted, and stamps or probes
  cannot reach them through any selection. Earlier receipts with their tokens still verify.
- **SHA-1.** Tokens signed with SHA-1 are rejected (NIST SP 800-131A Rev. 2); Apple's TSA,
  which signs with SHA-1, is listed as disabled for technical reasons.
- **Probing within rate limits.** Health probes respect published rate limits.

Compatibility: `GET /api/v1/authorities` changed shape (`algorithm` is an object; new
`availability`, `terms`, `terms_verdict`, `aliases`, `anchor_source`; `terms_reviewed` and
`terms_url` removed). Page sections became routes. Receipts are unchanged; no migration.
Rollback: previous commit. Deprecated: nothing.

## 2026-11-26: SvelteKit rewrite, receipt format v1

- **Token-to-authority binding.** The prototype first verified four authorities against
  the whole system certificate store and identified them by the name written in the
  receipt. One authority's token could be relabelled to fill several places in the quorum.
  Each authority is now pinned to its own certificate (`config/trust/<id>.pem`), and the
  quorum counts independent operators.
- **Service key location.** The Ed25519 key was created next to the source
  (`service_key.pem`) without a `.gitignore`. It now lives in `DATA_DIR`, mode 0600, and
  `data/`, `service_key.pem` and `.env` are gitignored. The repository had no commits at
  the time, so the old key was never published; the v1 service uses a new key.
- **Abuse of third parties.** The prototype's `/stamp` had no rate limit. One request
  causes two requests to every selected authority. Added: per-client token bucket,
  global concurrency limit, body size limits, cross-origin POST rejection.
- **RFC 3161 checks.** Tokens are now rejected unless: status is granted, exactly one
  signer, SHA-256 imprint matches, nonce matches on issuance, the signing certificate is
  identified by ESSCertID/ESSCertIDv2 (RFC 5816), its extended key usage is critical and
  time-stamping only (section 2.3), and the path ends at the pinned certificate.
- **Domain separation.** Every hashed or signed value starts with a versioned tag.
- **Weakened default, by request.** The Bitcoin anchor and the drand beacon are opt-in.
  A default receipt has no protection against an authority key compromised later. The
  API description, the page and the README say so.

Compatibility: v1 receipts are not readable by the v0 tool and the other way round. No
migration exists or is needed; v0 receipts stay verifiable with `timething.py`. Rollback
is possible by running the prototype. Nothing is deprecated yet.
