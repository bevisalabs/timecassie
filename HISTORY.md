# History of security-relevant changes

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
