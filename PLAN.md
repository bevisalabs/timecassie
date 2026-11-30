# PLAN

## The Strix workflow (branch fix/strix-workflow, 2026-11-30)

Status: workflow added; waiting for the secret `LLM_API_KEY` (`STRIX_LLM` is set), the merge
into `dev` (a manual run needs the file on the default branch) and a run.

The Strix AI penetration test as in tpm2-trust/assh, the same file (Strix's official GitHub
Actions setup, made explicit).

- [x] 1. `.github/workflows/strix-security-scan.yml`, aSSH's file unchanged: manual runs
      (standard by default) always; PRs only from a branch ending in `pentest`, scoped to
      their diff against the base; manual runs the whole tree; exit 0/1/2 decide the job;
      the console uploaded; provider refusals counted.
- [ ] 2. The owner sets `LLM_API_KEY`.
- [ ] 3. PR into `dev`, merged with a merge commit; a manual run.

## Authentication (branch feat/authentication, done 2026-11-28)

Goal: an environment setting turns on authentication for the whole instance. First
method: username/password from a file mounted into the container. Built so OAuth/OIDC
or a database of users can be added without changing the rest.

### Design

```mermaid
flowchart LR
  R[request] --> G{AuthGate<br/>hooks.server.ts}
  G -- exempt: login, built assets, /healthz --> P[route]
  G -- session cookie valid --> P
  G -- Authorization: Basic valid --> P
  G -- browser page --> L[/login?next=…/]
  G -- API / curl --> U[401 + WWW-Authenticate: Basic]
  L --> PP[PasswordProvider<br/>file now, database later]
  L -.later.-> RP[RedirectProvider<br/>OAuth / OIDC]
  PP --> S[(sessions.sqlite<br/>DATA_DIR)]
```

- **Configuration:** `AUTH_MODE=off|password` (default off; later `oidc`),
  `AUTH_USERS_FILE` (default `/run/timecassie/users`), `AUTH_SESSION_HOURS` (12).
  Unknown mode, or `password` with a missing, unreadable, empty or malformed file: the
  server does not start (fail closed).
- **Users file:** Apache htpasswd format, bcrypt lines only (`name:$2y$…`, as written by
  `htpasswd -B`); `#` comments. Other htpasswd schemes (MD5 `$apr1$`, `{SHA}`, crypt,
  plain) are refused at start, as is a cost below 10. Library `bcryptjs` (pure JS, no
  dependencies). Passwords over 72 bytes are refused (bcrypt ignores the rest). A tool
  manages the file without Apache tools: `node tools/auth-user.ts add|remove|list FILE NAME`
  (password read without echo, cost 12). Read at start; reloaded when the file changes.
- **Ports:** `PasswordProvider { verify(name, password): Promise<Principal | null> }`
  (file adapter now; a database adapter later), `RedirectProvider` for OAuth/OIDC later;
  `AuthGate` only knows these interfaces. `SessionStore` port, SQLite adapter.
- **Everything protected:** every page, every API route, the plain style. Exempt only:
  the login page and its form post, the app's built static files (code and fonts, the
  same for everyone and published as open source), and `GET /healthz` (answers `ok`,
  nothing else) for the container health check.
- **Health:** `GET /healthz` open, answers only `ok` (confirmed).
- **Browser:** own login page (confirmed) (full and plain style), then a session cookie: random
  256-bit id, stored hashed in `DATA_DIR/sessions.sqlite`, `HttpOnly`, `SameSite=Lax`,
  `Secure` behind HTTPS, expiry `AUTH_SESSION_HOURS`. Header shows the user and
  "Sign out" (session deleted server-side).
- **API and curl:** `Authorization: Basic` on every request (`curl -u name:password`);
  without it `401` with `WWW-Authenticate: Basic realm="TimeCassie", charset="UTF-8"`.
  OpenAPI lists the scheme. API help shows `-u`.
- **Brute force:** failed logins rate limited per address and per name; unknown names
  cost the same scrypt time; one error text for every failure; constant-time compare.
- **Docker:** `secrets/users` (gitignored) mounted read-only at `/run/timecassie/users`;
  health check moves to `/healthz`.

### Steps

- [x] 1. Config (`AUTH_MODE`, `AUTH_USERS_FILE`, `AUTH_SESSION_HOURS`), fail-closed checks.
- [x] 2. Ports and adapters: htpasswd provider (bcryptjs), session store (SQLite).
- [x] 3. Gate in hooks.server.ts: exemptions, cookie, Basic header, 401 / redirect.
- [x] 4. Login and logout (full and plain style), user and "Sign out" in the header.
- [x] 5. `tools/auth-user.ts`; Docker mount and `/healthz`; `.env.example`, README.
- [x] 6. OpenAPI security scheme; API help with `-u`.
- [x] 7. Tests: file parsing and fail-closed start, bcrypt verify, unknown user = wrong
      password, every route protected, Basic for API, login/logout/expiry, rate limit on
      failures, exemptions, cross-site posts.
- [x] 8. e2e `tests/e2e/auth.ts` against a container with authentication on. It found
      that our own form posts carry `Origin: null` (Referrer-Policy no-referrer); the
      origin check now uses Fetch Metadata (Sec-Fetch-Site) first.
- [x] 9. Tests clean up their temporary folders (they filled the /tmp quota).
- [x] 10. Found on the way: SvelteKit's CSRF check was off and the replacement covered
      only /api; now every changing request from another origin gets 403.

Decisions: bcryptjs 3.0.3 (no dependencies); `/healthz` open; own login page.

## License (2026-11-28)

- [x] `LICENSE`: AGPL-3.0 text from gnu.org (sha256 0d96a4ff…abcb0).
- [x] `package.json` `AGPL-3.0-only`, repository URL; README section.
- [x] Section 13 (source for network users): `SOURCE_URL` (default the GitHub repository)
      in the footer of both styles, on the login page and in `/api/v1/service`.

## Request budgets and backoff per authority (done 2026-11-28)

Observed 2026-11-28: Belgium (behind Cloudflare, no published number, "volume limits")
answered HTTP 429 to most health probes: blocked 7.5 h, 10 probes accepted, blocked again
for 9+ h; no Retry-After. WoTrus shows the same pattern with "not granted". Probes kept
going every 15 min while blocked, which most likely kept the blocks alive. Many test
restarts with fresh data folders probed all authorities in the same second.

- [x] 1. Backoff per authority: after HTTP 429, a "not granted" status or Retry-After, the
         next probe waits twice as long (Retry-After when given), up to 24 h; reset on success.
- [x] 2. Probe interval per authority in the trust document (`probe.interval_minutes`),
         default HEALTH_INTERVAL_MINUTES, never below the published-limit rule
         (core/policy.ts probeIntervalMs). Proposed: 6 h for "volume limits" without a number
         (Belgium, Izenpe, Georgia, ...), 15 min otherwise.
- [x] 3. Spread probes with random jitter across the interval; no burst at start.
- [x] 4. Health state `rate_limited`, distinct from `down`; such an authority is left out
         of stamp selections until a probe succeeds again.
- [x] 5. One request budget per authority for probes and stamps together (token bucket from
         the trust document), closing the known gap in AGENTS.md.
      Done as proposed; Belgium and Georgia (volume limits, no number) got probe 6 h and
      own budgets 48 / 96 per day in config/services.json. Per-second pacing rules leave
      room for one stamp's two edges. Izenpe has no volume condition and keeps 15 min.
- [x] 6. Tests: backoff doubling and reset, Retry-After, jitter bounds, rate-limited state.

## Future ideas (not planned yet)

- **Separate outgoing address for health checks.** Probes leave through another IP
  (a second interface, a proxy or a small egress container), so monitoring and real stamps
  do not share one per-IP quota at the authorities, and a block caused by probes never
  stops stamping. Needs: an outgoing-proxy setting per request type (probe / stamp) in the
  HTTP client adapter, and a note in the terms review, since some operators may see
  several addresses from one service as circumvention of their limits.


## Rename to TimeCassie (2026-11-27, done)

TimeCassie – Cryptographic Attestation of Stamps Signed by Independent Eyewitnesses.
Everything renamed (user decision): names, logo, titles, Docker/npm names, and the
protocol identifiers (receipt format `timecassie-receipt-v1`, domain tags
`timecassie/v1/…`, trust formats `timecassie-trust-v1` / `timecassie-trust-signed-v1`,
receipt file marker `timecassie: 1`, `service.software.name`). New pinned vectors,
computed independently with Python hashlib. Tagline in README, page metadata, OpenAPI
and footers. Earlier entries below keep the old name as they were written.


## Proposal (branch `proposal/authorities-on-stamp`): authority list on the Stamp page

Status: **proposal, for review**.

- The Authorities tab is gone; its list is part of the Stamp page (`#authorities`).
  `/authorities` redirects there (308).
- One selection mechanism: quick picks (Community, EU qualified, Public CAs, EU, All,
  None, accuracy up to ±500 ms / ±1 s) only tick boxes in the list; group checkboxes
  and single boxes do the same. No separate "custom selection", nothing stored.
- Every visit starts with the community authorities; that group is listed first.
- Unusable authorities are collapsed at the end of the list, with their reasons.
- A sticky bar keeps "n authorities · m operators · quorum q" and the Stamp button in reach.
- Algorithm chips dropped: grouping by algorithm, with its group checkbox, covers them.
- Tabs: Stamp, Verify, Manual request, Trust, Statistics, How it works, API.
- Authority groups share one fixed column grid.
- Verify: card 1 is "Hash"; without the stamped file the verdict is orange ("receipt
  valid, file not matched yet").
- `?style=plain`: server-rendered pages without JavaScript or CSS (stamp, verify,
  trust, manual request), reached through the `reroute` hook.


## Iteration 9: no Python outside the import tools, no old configuration, salt step, Docker, Georgia archive

Status: **done 2026-11-27**.

Decisions (user, 2026-11-27):
- Python may remain only for importing new authorities (`tools/tl_check.py`,
  `tools/pin_anchor.py`, helper `tools/trustdoc.py`), with documentation of the import
  process. Everything else in TypeScript.
- docker-compose: the app only; TLS proxy outside, as documented.

### Steps

- [x] 1. Port `tools/terms_archive.py` to `tools/terms-archive.ts`; it reads the document list from the trust document.
- [x] 2. Schema: `terms.sources` becomes `[{url, title, version, lang}]`; migrate from `docs/terms/sources.json`; delete that file and the Python archive tool.
- [x] 3. Check that every value of the old `config/authorities.json` and `config/trust/*.pem` is in `config/services.json`; delete the backup.
- [x] 4. Salt step: the verifier reports the blinding; VerifyPanel and CLI show file hash, salt, formula, blinded hash, matched leaf.
- [x] 5. `Dockerfile` (multi-stage, non-root, read-only root filesystem) and `docker-compose.yml` (config read-only, data volume, healthcheck).
- [x] 6. Georgia archive refresh; quote checked against the archived copy; `clock.statements` points to the file.
- [x] 7. `tools/README.md`: importing a new authority, step by step. README, AGENTS, HISTORY; tests; e2e.

## Iteration 8: one trust document, stated accuracy only, own reference clock

Status: **done 2026-11-27**.

Decisions (user, 2026-11-27):
- Reference clock without `min_agreeing` sources: refuse to stamp (fail closed).
- SNTP from at least 3 high-quality sources first, then a Roughtime cross-check; all of it
  in a separate worker thread that only keeps the time. Regular re-checks.
- Receipts record the SHA-256 of the trust document; the document is published signed
  with the service key, on a page and through the API.
- Results and service lists show where an accuracy comes from (token, policy, not stated).
- Later (not this iteration): reflect the reference time onto the host clock, for the
  Docker production deployment (needs CAP_SYS_TIME or a sidecar; decide then).

### Goal

1. **One trust document, required at start.** Everything this instance trusts and contacts
   is defined in `config/services.json`: authorities (with their trust anchors inline,
   base64 DER), beacon, anchoring calendars and block explorers, and the clock sources.
   No API, UI or admin path can change it; a missing or invalid file stops the start.
   The archived terms documents stay in `docs/terms/<id>/`; the trust document references
   them by path and SHA-256.
2. **Accuracy only from statements.** Per authority, record what it states about its own
   clock: signed in its tokens, or written in its policy or practice statement (document,
   section, quote). Nothing is assumed. Where nothing is stated, the accuracy is "not
   stated" and the page says what that risks.
3. **Select by accuracy.** The authority lists show the stated accuracy; quick selections
   and API groups for "up to 500 ms", "up to 1 s", "not stated".
4. **Own reference clock.** An SNTP client (RFC 4330, over Node's built-in UDP) asks several
   independent time servers, keeps an in-memory estimate of the system clock's offset
   with its uncertainty, and every timestamp the service produces uses it: receipt times,
   batch schedule, health measurements, time-shift detection.

### Design

**Trust document** (`config/services.json`, validated with zod, fail closed):

```json
{
  "version": 2,
  "authorities": [{
    "id": "sigstore", "name": "...", "operator": "...", "url": "...", "country": "...",
    "quality": "community", "algorithm": {"signature": "ECDSA", "key": "P-384", "digest": "SHA-256"},
    "trust_anchors": [{"der_base64": "MIIB...", "sha256": "ab12...", "source": "operator"}],
    "clock": {
      "statements": [
        {"source": "token", "accuracy_ms": 1000, "observed": "2026-11-27"},
        {"source": "policy", "accuracy_ms": 1000, "document": "docs/terms/sigstore/2026-11-26_...md",
         "document_sha256": "...", "section": "...", "quote": "..."}
      ]
    },
    "terms": {"...": "as today", "documents": [{"path": "docs/terms/sigstore/...", "sha256": "...", "url": "...", "title": "..."}]},
    "default": true, "enabled": true
  }],
  "beacons": [{"id": "drand-quicknet", "chain": "...", "genesis_s": 1692803367, "period_s": 3, "endpoints": ["..."]}],
  "anchors": {"opentimestamps": {"calendars": ["..."], "allowed_calendar_domains": ["..."], "block_explorers": ["..."]}},
  "clock": {"ntp_servers": ["ptbtime1.ptb.de", "ptbtime2.ptb.de", "time.cloudflare.com", "time.nist.gov"], "min_agreeing": 3}
}
```

- **Effective stated accuracy** of an authority: the largest value among its statements
  (the signed token is checked per token at run time; a token stating more than the
  document wins for that token). No statements: "not stated".
- **Window for tokens without a stated accuracy:** time step only, as today, but each such
  token is flagged in the receipt (`accuracy_ms: null`) and the page explains the risk.
  Optional request field `max_accuracy_ms` (and groups `accuracy:500`, `accuracy:1000`,
  `accuracy:unknown`) let a requester use only authorities with a stated accuracy within a bound.
- **Reference clock:** query each server every few minutes; per answer offset
  θ = ((t1 − t0) + (t2 − t3)) / 2 and delay δ (RFC 5905 section 8); intersection of the
  ranges [θ − δ/2, θ + δ/2] over the servers (Marzullo); require `min_agreeing` sources,
  otherwise mark the clock unsynchronised. Time is `monotonic base + offset`, so a jump of
  the system clock does not move the service's time. Receipts record the clock's
  uncertainty and how many sources agreed.
- **CSP** for the browser generated from the same document at build time.
- `tools/tl_check.py` and `tools/pin_anchor.py` write trust-anchor entries in the new
  format; `tl_check.py` no longer imports the removed `timething.py`.

### Steps

- [x] 1. Trust document schema and loader; convert `config/authorities.json` and `config/trust/*.pem`; move drand, calendars, explorers out of the code; CSP from the document; remove the old files.
- [x] 2. Clock statements: research pass over the archived policy documents for the usable authorities (quotes, sections); token statements from a probe; document drift report in the health check.
- [x] 3. Accuracy in window, receipt (`accuracy_source`), verifier; request field `max_accuracy_ms`; accuracy groups.
- [x] 4. UI: stated accuracy and its source in the lists, accuracy quick selections, the risk note for "not stated".
- [x] 5. SNTP client, reference clock service, clock status in `GET /api/v1/service` and on the page; all service timestamps from it.
- [x] 6. Tools updated; README, HISTORY, AGENTS.
- [x] 7. Tests: document validation (missing file, bad anchor, duplicate ids), accuracy rules, groups, SNTP parsing and intersection with fake servers, clock fallback, unsynchronised state.

### Follow-ups

- [ ] Reflect the reference time onto the host clock in the Docker deployment (CAP_SYS_TIME or a sidecar).
- [x] Refresh the Georgia terms archive (done in iteration 9).
- [ ] Research clock statements of the blocked authorities if any becomes usable.

### Open questions (answered)

1. Behaviour when the reference clock cannot reach `min_agreeing` servers: refuse to stamp
   (fail closed, recommended for public instances), or continue with the system clock and
   mark receipts?
2. Plain SNTP is unauthenticated. Accept that with several independent sources (recommended
   now), or also add authenticated Roughtime (Cloudflare and others publish it) as a check?
3. Should receipts record which trust document the instance used (its SHA-256)?


## Iteration 7 (2026-11-27): honest window bounds

Status: **done 2026-11-27** (user: include the stated accuracy).

Problem: authorities sign whole seconds (truncated), so two edges inside one second showed
`831.000 .. 831.000`, claiming millisecond precision the tokens do not have.

Each token proves a range: `[genTime − accuracy, genTime + resolution − 1 ms + accuracy]`,
with resolution from the digits of its GeneralizedTime (whole seconds: 1000 ms; 3 digits:
1 ms) and accuracy from its TSTInfo `accuracy` field (RFC 3161 section 2.4.2; missing
parts count as zero; absent field: 0, recorded as absent). The lower edge uses each token's
earliest moment, the upper edge its latest; quorum logic unchanged. Time-shift detection
uses the same ranges. Each token entry in the receipt records `resolution_ms` and
`accuracy_ms`; the verifier recomputes them from the token and rejects a mismatch.

- [x] 1. Token parser: resolution from the raw GeneralizedTime, accuracy including micros.
- [x] 2. Policy: token bounds; window and time shift from bounds.
- [x] 3. Receipt schema (token entry fields), issuer, verifier.
- [x] 4. UI: bounds with milliseconds and Unix time, per-token "± accuracy" and resolution.
- [x] 5. Tests: whole-second and millisecond tokens (openssl `clock_precision_digits`), with and without accuracy; window width; verifier rejects edited fields.


## Iteration 6 (2026-11-27): one receipt format for one or many hashes, batched attestation

Status: **done 2026-11-27**. Changed during implementation: no v1 compatibility (user decision); blinding on by default; curl workflow with tickets and client-side salt documented and tested.

### Decisions

- **Receipt format v2 for everything.** A receipt covers one or more hashes of one request.
  All hashes of a batch are leaves of one Merkle tree (RFC 9162 section 2.1 hashing:
  0x00 leaf / 0x01 node prefixes); only the 32-byte root goes to the authorities. Each
  receipt holds, per hash, its random leaf nonce, index and inclusion path, so the client
  recomputes the root from its own hash. Instant mode is a batch of the request's own
  hashes. v1 receipts stay verifiable; v0 stays with `timething.py`.
  Leaf = SHA-256(0x00 || "timething/v2/leaf\0" || nonce(32) || hash(32)).
- **Modes.** `STAMP_MODE=instant|batched`. Batched: batches close exactly at the seconds of
  each minute listed in `BATCH_AT_SECONDS` (default `0,15,30,45`).
- **Tickets.** Batched mode: `POST /api/v1/stamps` returns `202` with a ticket (128-bit random),
  `ready_at` and its URL; `GET /api/v1/stamps/{ticket}` returns `202` while pending (with
  Retry-After), `200` with the receipt, or a problem document if the batch failed for it.
  Tickets live in `DATA_DIR/tickets.sqlite` for 24 hours; pending tickets of a restarted
  server are marked failed. Instant mode answers `201` with the receipt as before.
- **One batch per step for all requests.** The root goes to the union of the selected
  authorities; each receipt contains only the tokens of its own selection, its own window
  and quorum.
- **Optional evidence per batch.** One drand round per step (stored in every receipt of the
  step, because it is part of the signed lower edge). One Bitcoin anchor per step over a
  second tree of the anchored receipts; each receipt carries its path to that anchored root.
- **Requests.** `hash` or `hashes` (up to `MAX_HASHES_PER_REQUEST`, default 100). Batches
  hold at most `BATCH_MAX_LEAVES` (default 10000); beyond that the request is refused (503).
- **UI.** After submitting in batched mode the page shows the moment of the batch and a
  countdown, then fetches the receipt. Several files can be stamped in one request.

### Steps

- [x] 1. Core: Merkle tree, inclusion paths and verification (RFC 9162), pinned vectors.
- [x] 2. Receipt v2 schema and images; verifier for v1 and v2 (document check against any of the hashes; batch part in the report).
- [x] 3. Batch engine: one code path for both modes; scheduler aligned to `BATCH_AT_SECONDS`; per-request tokens, windows, quorums; beacon and anchor per batch.
- [x] 4. Ticket store (SQLite) and API: 202/201, `GET /api/v1/stamps/{ticket}`, OpenAPI; service info reports mode and schedule.
- [x] 5. Anchor upgrade (shared proof per batch).
- [x] 6. UI: several files, countdown, polling; verifier shows the batch part; manual commands fold the path.
- [x] 7. CLI verifier v2.
- [x] 8. Tests: tree vectors for sizes 1..33, tampered paths, multi-hash receipts, batch with mixed selections and quorums, beacon and anchor per batch, ticket lifecycle and restart, schedule alignment with a fake clock, e2e in both modes.
- [x] 9. README, HISTORY (format v2), AGENTS.

## Iteration 4 (2026-11-26): selection on the Stamp tab, service details and statistics

Status: **done 2026-11-26** (confirmed with the recommended defaults (node:sqlite, 90 days, own page, selection kept in the browser), plus: compare several services on the statistics page).

### Goal

- Stamp tab: show the authorities that are currently selected, below the selection controls.
- A selection made by hand on the Authorities tab is a "custom selection". The Stamp tab shows
  it exactly as defined and offers a button "Custom selection on Authorities" next to the quick
  selections, pressed while it is active.
- Authority details open by clicking the name as well as the `+`.
- Each authority gets "Service statistics": the results of the health checks as time series.

### Decisions (recommended defaults, change before confirming)

| Topic | Decision | Alternatives |
|---|---|---|
| Time-series storage | `node:sqlite`, built into Node (checked: 525,600 rows insert in 0.7 s, hourly aggregate in 40 ms). One file `DATA_DIR/health.sqlite`, behind a `HealthHistory` port; in-memory adapter for tests. | InfluxDB: a separate server to run, secure and back up, for about 1,500 rows a day; not worth it at this size. JSON lines per day: no dependency either, but aggregation in JS and no indexes. |
| What is stored per probe | time, authority, success, latency, clock offset estimate and its proven lower/upper bound, time-shift flag, observed algorithm, error code (no free text from the authority) | |
| Retention | `HEALTH_RETENTION_DAYS`, default 90; older rows deleted once a day | |
| Restart | the current health state is restored from the latest stored probe, so the page does not start with "not checked yet" | |
| API | `GET /api/v1/authorities/{id}/history?range=24h\|7d\|30d\|90d`: buckets (5 min / 1 h / 6 h / 1 day) with checks, successes, latency min/avg/max, offset min/avg/max and bounds, time-shift count. Schema in `schemas.ts`, entry in the API contract, so OpenAPI is generated as before. | raw points |
| Statistics UI | own tab and route `/statistics?authorities=a,b&range=7d` (deep link); pick up to 6 authorities to compare in the same charts; the details link opens it with one authority. Charts as inline SVG components, no chart library: availability per bucket, latency band, clock-offset band with the ±3 s limit drawn in, list of the latest failures. | modal on the Authorities tab |
| Custom selection | stored in the page state and in `localStorage` (per browser, wrapped in try/catch); a hand-made change on the Authorities tab makes it the custom selection. Quick selections on the Stamp tab do not overwrite it. | page state only (lost on reload) |
| Selected-authorities list | compact cards below the controls: name, operator, country, quality and terms badge, live status; a remove button per card | table |

### Steps

- [x] 1. `HealthHistory` port; `node:sqlite` adapter (schema, index on authority + time, retention, aggregation queries). Tests use SQLite `:memory:` instead of a separate memory adapter.
- [x] 2. Health monitor writes every probe; restores the latest state at start.
- [x] 3. History endpoint, schema, contract entry; range validated, unknown authority 404.
- [x] 4. Statistics tab with SVG chart components (availability, latency, clock offset with limit lines), up to 6 authorities compared, summary table per authority, times in UTC and local.
- [x] 5. Authority table: name opens details; details link to statistics.
- [x] 6. Stamp tab: selected-authorities list, custom-selection state and button, persistence.
- [x] 7. i18n en + de.
- [x] 8. Tests: store (insert, aggregate per bucket, retention, restart restores state), endpoint (ranges, 404, schema), selection logic; e2e: custom selection survives tab change and reload, statistics page renders.
- [x] 9. README (storage, retention, backup of `DATA_DIR`), AGENTS.md project section.

### Breaking changes

None for receipts or existing endpoints. New file `DATA_DIR/health.sqlite`.

## Iteration 3 (2026-11-26): unavailability reasons — done

Requested by the user, implemented directly from the request:
- [x] Prohibited by the terms: unavailable for automatic querying, reason "terms and conditions".
  Kept the existing rule (prohibited for the active mode), which includes prohibited/prohibited in every mode.
- [x] SHA-1: unavailable, reason "weak hashing algorithm".
- [x] Clock more than 3 s off (`MAX_TIME_SHIFT_SECONDS`): unavailable, reason "too much time shift (>3 s)";
  still probed, available again after a good probe; only proven shift counts.
- [x] Manual-request page shows commands for every authority, with the reason.
- [x] Tests: proven-shift arithmetic, unavailability and recovery, dropped answers; e2e updated.

Open: should authorities that are prohibited only for public use (dedicated: conditioned) be
usable in public mode after all? Currently not (fail closed).


## Iteration 2 (2026-11-26): registry completeness, terms status, tabs, manual requests

Status: **done 2026-11-26** (confirmed with these changes from the user:
- Keep the obtained terms documents locally, versioned, in folders per authority.
- Write the assumptions down in the overview markdown (`docs/terms/README.md`).
- Health history is out of scope here; it will be planned separately.
- Authorities without published terms get their own status (`no_terms_found`), shown separately.)

Open questions not answered explicitly were decided with the recommended default; see "Assumptions".

### Goal

- Review the terms of every authority we use or could use, not only the EU-qualified ones.
- Add the reachable authorities that are missing. Classify what we can; mark the rest `unknown`
  and still show their measured details (availability, clock shift, latency, algorithm).
- Let a stamp be composed by signature algorithm.
- Show authorities whose terms forbid our use in a separate, unselectable group
  "Disabled for legal reasons": listed, never contacted (no stamps, no health probes).
- Replace the single scrolling page with tabs (separate routes).
- New sub-page: pick an authority and get the manual commands (openssl, curl) to request
  and verify a token from it directly.

### Findings from the re-probe (2026-11-26)

29 of 40 known endpoints answer (earlier I wrote 30; it was 29). 14 are in the registry.
The 15 missing ones:

| Endpoint | Signer | Note |
|---|---|---|
| rfc3161timestamp.globalsign.com/advanced | GlobalSign R45 | alias of `globalsign` |
| timestamp.comodoca.com | Sectigo Public R37 | alias of `sectigo` |
| timestamp.entrust.net/TSS/RFC3161sha2TS | Sectigo Public R37 | alias of `sectigo` |
| rfc3161.ai.moda | Sectigo Public R37 | third-party proxy in front of Sectigo |
| tsa.quovadisglobal.com/TSS/HttpTspServer | DigiCert Europe (CH) | same "no public service" policy expected |
| zeitstempel.dfn.de | DFN-CERT | German research network |
| tsa.cesnet.cz:3162/tsa | CESNET | Czech research network |
| tsa.lex-persona.com/tsa | Lex Persona (FR) | |
| timestamp.acs.microsoft.com | Microsoft | Azure Trusted Signing |
| timestamp.apple.com/ts01 | Apple | signs with **SHA-1** |
| ca.signfiles.com/TSAServer.aspx | Signfiles | reportedly 1,000 requests/month |
| tsa.mesign.com | MeSince (CN) | reportedly 20 requests/IP/day |
| tsa.wotrus.com | WoTrus (CN) | |
| timestamp.gdca.com.cn/tsa | GDCA (CN) | |
| tsa.cra.ge/signserver/tsa?workerName=qtsa | Georgia, Ministry of Justice | |

So 11 new independent signers; 4 URLs are aliases of signers we already have.

### Decisions (recommended defaults, change before confirming)

| Topic | Decision |
|---|---|
| Terms archive | `docs/terms/<authority>/` holds every retrieved document version (`<date>_<title>.<ext>`) and a `manifest.json` (URL, title, version, retrieval date, SHA-256). `tools/terms_archive.py` fetches from `docs/terms/sources.json` and never overwrites: a changed document becomes a new file. The documents themselves are gitignored (third-party copyright); manifests are committed. |
| Terms status | `status`: `reviewed`, `no_terms_found` or `unreviewed`. Per reviewed authority: `permitted`, `not_addressed`, `conditioned`, `prohibited`, `unknown`; separately for a **public** and a **dedicated** (own use, low volume) deployment. Conditions as translatable codes with parameters (`rate_limit` {count, period}, `non_commercial`, `personal_use_only`, `contract_required`, `fees_above_quota`, `members_only`, `purpose_code_signing`), plus source URLs and the original quotes. |
| Deployment mode | New setting `DEPLOYMENT_MODE=public\|dedicated` (default `public`) selects which verdict applies. |
| Legal block | Verdict `prohibited` in the active mode: listed in group "Disabled for legal reasons", not selectable, rejected by the API (422), not probed. |
| Conditioned | Selectable, never in `default`, conditions shown next to the checkbox. |
| Quality | Add `unknown` to `qualified` / `public-ca` / `community`. |
| Aliases | Not separate authorities (same key, no extra vote). Shown as "also reachable at" in the details. The third-party proxy is left out. |
| SHA-1 (Apple) | Listed, "disabled for technical reasons"; the verifier rejects SHA-1 signatures. |
| Trust anchors | Pin from the EU trusted list, else the system store, else the root the operator publishes, else the top of the token's own chain. Record the source (`trusted-list`, `system-store`, `operator`, `first-use`) and show it. `first-use` implies quality `unknown`. |
| Algorithm selection | Structured algorithm per authority (signature family, key size or curve, digest). Groups `alg:rsa`, `alg:ecdsa`, `digest:sha256/384/512`; chips in the stamp form. The probe records the algorithm actually seen and flags a mismatch with the registry. |
| Health details | Out of scope (separate plan). This iteration only adds the algorithm observed in the latest probe. |
| Tabs | SvelteKit routes with a shared tab bar: `/` Stamp, `/authorities`, `/verify`, `/request`, `/how`, `/api`. State (selection, handed-over receipt) survives tab changes; deep links work (`/request?authority=digicert`). |
| Manual request page | Pick authority (grouped like the list), hash from file or text, optional nonce. Shows `openssl ts -query`, `curl` POST, `openssl ts -reply -text`, anchor download and `openssl ts -verify`, filled in. For legally blocked authorities: the terms summary instead of commands. |

### Steps

- [x] 1. Registry schema: `quality: unknown`, `terms` object (public/dedicated verdicts, condition codes, sources, quotes, reviewed date, contact), structured `algorithm`, `aliases`, `anchor_source`, `technical_block`. Migrate the 14 existing entries.
- [x] 2. Terms archive: tool, sources list, documents of both review rounds; overview `docs/terms/README.md` with results and assumptions (replaces `docs/terms-review.md`). Write the results into the registry.
- [x] 3. Add the 11 new signers with pinned anchors and recorded anchor source (`tools/tl_check.py` extended for the non-EU cases).
- [x] 4. Policy: `DEPLOYMENT_MODE`; derive usable / legally blocked / technically blocked; selection rejects blocked authorities; algorithm groups; groups report `selectable`.
- [x] 5. Health: skip blocked authorities, record the observed algorithm and flag a mismatch with the registry.
- [x] 6. Verifier: reject SHA-1 in token signatures (RFC 3161 tokens signed with SHA-1 are no longer acceptable evidence; cite NIST SP 800-131A).
- [x] 7. API: authority shape with terms, health statistics, algorithm; groups with `selectable`; OpenAPI regenerates.
- [x] 8. UI: tab layout and routes; authority tab with the blocked group, terms details, statistics; algorithm chips; manual request page.
- [x] 9. i18n en + de for all new texts, including condition codes.
- [x] 10. Tests: schema and the real registry file, blocked authorities never contacted (fake TSA request counter), 422 on selection, deployment modes, algorithm groups, SHA-1 rejection, i18n completeness, e2e over the tabs and the request page.
- [x] 11. README, AGENTS.md project section, HISTORY.md (legal block is security/compliance relevant).

### Follow-ups found during this iteration

- Public `default` group holds one authority (sslcom); decide between relaxing assumption 2, asking authorities for permission, or a contract.
- Enforce published rate limits for stamps, not only for probes.
- Ask for written permission where terms are conditioned (contacts in the registry).
- Health history (separate plan).

### Breaking changes

- `GET /api/v1/authorities` changes shape (new fields, `quality` gains `unknown`, `algorithm` becomes an object). Receipts are unchanged.
- Page URLs: sections become routes; `/#verify` style links stop working.
- Receipts containing SHA-1-signed tokens would stop verifying (none exist: Apple was never in the registry).

### Assumptions (open questions decided with the recommended default)

1. Separate verdicts for public and dedicated deployments; `DEPLOYMENT_MODE` (default `public`) selects the one that applies.
2. `conditioned` in the active mode: selectable, never in `default`. `prohibited`: listed, never contacted.
3. Aliases (same signing key under another URL) are shown in the details, not as entries. Third-party proxies are left out.
4. The manual request page shows the terms summary instead of commands for legally blocked authorities.
5. Authorities whose anchor can only be pinned from their own token chain are accepted as quality `unknown`, anchor source `first-use`.
6. `unreviewed` and `no_terms_found` authorities may stay in `default` only if they already were; new ones are added outside `default`.

## Iteration 1: SvelteKit rewrite (done)

## Goal

Replace the Python prototype (`timething.py`) with a SvelteKit application that is
structured for long-term change:

- An HTTP API that standard clients (curl) can use to submit a SHA-256 hash and get
  back a signed receipt proving a time window. The request selects the minimum quorum
  and which authorities or groups of authorities are asked.
- An OpenAPI 3.1 specification generated from the same schemas the code validates with.
- A browser page that does the same, plus structured, groupable lists of the
  authorities: quality level (e.g. listed as EU qualified timestamp service), operator,
  location, algorithms, health.
- Optional evidence layers (Bitcoin anchor via OpenTimestamps, drand beacon) are
  **off by default** and enabled per request.

## Decisions (recommended defaults, change before confirming)

| Topic | Decision | Alternatives |
|---|---|---|
| Language | TypeScript (strict) on Node 26 | JavaScript + JSDoc |
| Framework | SvelteKit 3 + Svelte 5, `adapter-node` | static UI + separate API server |
| Validation + OpenAPI | `zod` 4: one schema per request/response, `z.toJSONSchema()` feeds the OpenAPI document. No second library. | valibot, typebox, hand-written spec |
| RFC 3161 token verification | `pkijs` (+ its `asn1js` dependency) in `core`, one implementation shared by server, CLI and the in-browser verifier. Required because the browser has no openssl. | system `openssl` (kept as an independent oracle in the tests) |
| Hashing, Ed25519, HTTP | Node built-ins (`node:crypto`, `fetch`) | none needed |
| State | Stateless. The client keeps the receipt. No database. | persistence layer later behind an interface |
| Tests | `vitest`; hermetic integration tests against a local fake TSA built from `openssl ts -reply` with a throwaway CA | live-network tests only |
| UI styling | plain CSS with design tokens; translucent "glass" surfaces (`backdrop-filter`), light and dark theme, no component or CSS framework | Tailwind etc. |
| Translations | one JSON catalog per locale in `src/lib/i18n/locales/`, typed `t()` with fallback to English, no library. Adding a language = adding one file. Initial: `en`, `de`. | `paraglide`, `svelte-i18n` |
| Time display | every time shown twice: UTC and the browser's local zone (`Intl.DateTimeFormat`), via one shared component | UTC only |

Runtime dependencies: `zod`, `pkijs`. `core` uses only WebCrypto, so it runs unchanged
in Node and in the browser. Everything else is dev tooling (`svelte`, `@sveltejs/kit`,
`@sveltejs/adapter-node`, `vite`, `typescript`, `vitest`).

## Architecture

```mermaid
flowchart TB
  subgraph clients
    curl[curl / any HTTP client]
    browser[Browser page]
  end
  subgraph routes["src/routes (thin: parse, validate, map errors)"]
    api["/api/v1/*"]
    ui["/ (Svelte page)"]
    spec["/api/v1/openapi.json"]
  end
  subgraph services["src/lib/server/services"]
    stamp[StampService]
    registry[AuthorityRegistry]
    health[HealthMonitor]
  end
  subgraph core["src/lib/core (pure, no I/O)"]
    receipt[receipt format v1, canonical JSON]
    policy[selection + quorum + window]
    schemas[zod schemas]
  end
  subgraph ports["src/lib/server/ports (interfaces)"]
    P1[TimestampClient]
    P2[TokenVerifier]
    P3[Signer]
    P4[EvidenceModule]
    P5[RateLimiter]
  end
  subgraph adapters["src/lib/server/adapters"]
    A1[RFC 3161 over HTTP]
    A2[openssl CLI]
    A3[Ed25519 key file]
    A4[OpenTimestamps anchor]
    A5[drand beacon]
    A6[in-memory token bucket]
  end
  curl --> api
  browser --> ui --> api
  api --> stamp
  api --> registry
  spec --> schemas
  stamp --> policy
  stamp --> receipt
  stamp --> P1 & P2 & P3 & P4
  api --> P5
  health --> P1
  registry --> health
  P1 --> A1
  P2 --> A2
  P3 --> A3
  P4 --> A4 & A5
  P5 --> A6
```

Rules: `core` imports nothing from `server`. Routes contain no business logic.
Every external system sits behind a port, so it can be replaced (HSM signer, pkijs
verifier, Redis rate limiter, further evidence modules) without touching services.

### Stamp flow

```mermaid
sequenceDiagram
  participant C as Client
  participant S as StampService
  participant T as Selected TSAs
  participant E as Evidence modules (opt-in)
  C->>S: POST /api/v1/stamps {hash, quorum, groups, servers, evidence}
  S->>S: validate, resolve selection, check quorum is reachable
  opt evidence includes beacon.drand
    S->>E: fetch current round
  end
  S->>T: pre-stamp (fresh unpredictable value)
  T-->>S: tokens (lower edge)
  S->>T: stamp binding = H(hash, pre tokens)
  T-->>S: tokens (upper edge)
  S->>S: verify every token, compute window per operator quorum, sign (Ed25519)
  opt evidence includes anchor.bitcoin
    S->>E: submit receipt digest to OpenTimestamps calendars
  end
  S-->>C: 201 receipt
```

## API (v1)

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/v1/stamps` | Create a receipt. JSON body, or `text/plain` body holding only the hex hash with options as query parameters (curl-friendly). |
| GET | `/api/v1/authorities` | Authorities with operator, country, quality level + evidence, algorithms, health. |
| GET | `/api/v1/groups` | Named groups and their members. |
| GET | `/api/v1/service` | Service public key, receipt format version, limits, defaults. |
| POST | `/api/v1/receipts/upgrade` | Client sends a receipt with a pending anchor, gets it back completed if Bitcoin has confirmed. |
| GET | `/api/v1/authorities/{id}/trust` | The pinned trust anchor (PEM) of one authority, for manual and in-browser verification. |
| GET | `/api/v1/openapi.json` | Generated OpenAPI 3.1 document. |

Request fields for `POST /api/v1/stamps`:

- `hash` (required): 64 hex characters.
- `quorum` (default 2): minimum number of independent **operators** per edge.
- `servers`, `groups`: selection is the union; default is the group `default`.
- `on_shortfall`: `best_effort` (default: receipt issued with the quorum reached and
  `quorum_met: false`) or `fail` (503).
- `evidence` (default `[]`): any of `anchor.bitcoin`, `beacon.drand`.

Errors are `application/problem+json` (RFC 9457). Unknown fields are rejected.

Example:

```
sha256sum file.pdf | cut -d' ' -f1 | curl --data-binary @- -H 'Content-Type: text/plain' \
  'http://localhost:3000/api/v1/stamps?quorum=3&groups=qualified&evidence=anchor.bitcoin'
```

## Authority registry

A versioned data file (`config/authorities.json`, validated by a zod schema at startup,
fail closed on any error) with per authority: `id`, `name`, `operator`, `url`,
`country`, `region`, `quality` (`qualified` | `audited-ca` | `community`) with its
evidence (trusted-list country, provider, service name, date checked), pinned trust
anchor (file + SHA-256), observed signature algorithm, terms-of-use URL and review
status, `enabled`.

Groups are derived (`qualified`, `audited-ca`, `community`, `region:eu`, `country:ES`,
`operator:DigiCert`) plus explicit ones (`default`).

Maintenance commands (CLI, not part of the server):

- `registry:check`: probe every authority, re-match signing keys against the EU trusted
  lists, report differences to the data file. Port of the check done on 2026-11-26.
- `registry:pin`: write trust anchors, taking them from the trusted lists where available.

## Steps

- [x] 0. Repository hygiene: `.gitignore` (`service_key.pem`, `data/`, `.env`,
      `node_modules`, build output, `__pycache__`), `.env.example`, feature branch
      `feat/sveltekit-rewrite`.
- [x] 1. Scaffold SvelteKit + TypeScript + adapter-node + vitest.
- [x] 2. `core`: receipt format v1, canonical JSON, imprints with versioned domain
      tags, selection/quorum/window policy, zod schemas. Unit tests with fixed vectors.
- [x] 3. Ports and adapters: RFC 3161 client, openssl verifier, Ed25519 signer,
      rate limiter. Evidence modules: OpenTimestamps anchor, drand beacon (both opt-in).
- [x] 4. Authority registry + data file (10 current authorities + the 4 remaining
      qualified ones) + health monitor: probes every authority every
      `HEALTH_INTERVAL_MINUTES` (default 15), result kept in memory, exposed through
      `/api/v1/authorities`, refreshed on the page.
- [x] 5. `StampService` + API routes + problem+json errors + rate limiting.
- [x] 6. OpenAPI 3.1 generation from the zod schemas + a test that the served document
      matches the schemas and validates.
- [x] 7. Browser page: stamp form (file hashed locally, optional blinding salt),
      quorum and selection controls, evidence opt-ins, authority lists groupable by
      quality / country / operator with health, result view, receipt download.
      Verify view: load a receipt, verify it in the browser, show per part what it
      attests (document hash, service signature, each token on each edge, quorum,
      beacon, anchor). Manual verification commands (openssl, curl) filled in with the
      receipt's values. "How it works" section: what quorum sizes mean, what the Bitcoin
      anchor does, which data goes to whom.
      Modern translucent look, times in UTC and browser-local, all text through the
      translation catalogs (`en`, `de`), a test that every locale has every key.
- [x] 8. CLI: offline `verify` (`cli/verify.ts`). `upgrade` is available through the API and the page.
      Registry check and pinning: `tools/tl_check.py` (Python, not ported).
- [x] 9. Integration tests: fake TSA (openssl) covering create → verify, tampered
      receipt, relabelled token, one operator twice, shortfall in both modes, bad input,
      rate limit, evidence modules mocked. Opt-in live smoke test.
- [x] 10. `README.md` (usage, trust model, limits, deployment behind a TLS proxy with
      forwarded headers). `timething.py` stays for v0 receipts.
      `HISTORY.md` for security-relevant changes, fill the project section of `AGENTS.md`.
- [x] 11. Summary of changes, PR text, one-line commit message. No commit by me.

## Not done / follow-ups

- Terms of use of the authorities are unread (`terms_reviewed: false` everywhere).
- `tools/tl_check.py` is not ported to TypeScript and does not validate trusted-list signatures.
- The browser test (`npm run test:e2e`) is opt-in: it needs chromium, a running server and network access.
- drand BLS verification, certificate revocation checks, shared rate-limit store.

## Breaking changes

- New receipts are format v1. v0 receipts stay verifiable with `timething.py`, which
  remains in the repository for now. The new verifier handles v1 only.
- Bitcoin anchoring and the drand beacon change from always-on to opt-in.
- The registry check against the EU trusted lists is not ported in this change; it
  stays a Python tool under `tools/`.

## Security findings in the current prototype

- **WARNING: `service_key.pem` (Ed25519 private key) is in the working tree and not
  gitignored.** The repository has no commits yet, so it has not leaked. Fixed in step 0.
- **WARNING: `/stamp` has no rate limiting or authentication.** One request triggers
  about 20 outbound requests to third-party TSAs, so an open instance can be abused to
  load them. Addressed in step 5 (per-client and global limits).
- **WARNING: without the Bitcoin anchor a receipt has no protection against later TSA
  key compromise.** The offline verifier judges each certificate at the token's own
  claimed time and checks no revocation. With the anchor now opt-in, the default receipt
  carries this weakness; the API response and the page will state it.
- Trust anchors were pinned on first use from this machine's certificate store and two
  downloads. The trusted-list XML signatures were not validated.
- The drand round is only checked against the public API, not by its BLS signature.
- The Bitcoin anchor check relies on two public block explorers.
- The service sees the raw document hash (no blinding). Addressed in step 7 for the
  page; API clients can blind themselves.
- TSA requests go over plain HTTP for most authorities. Token integrity is protected by
  the TSA signature; the binding hash is visible on the network path.

## Answers received (2026-11-26)

1. Verification: manual commands on the page plus an in-browser verifier with a
   per-part overview. Consequence: `pkijs` instead of the openssl CLI.
2. v0 is kept for now (`timething.py` stays).
3. Government qualified endpoints: in group `qualified`, not in `default`.
4. Will be published behind a TLS proxy with forwarded headers. Setup instructions
   in the README. Rate limiting per client address, no API keys for now.
5. `POST /api/v1/receipts/upgrade` is kept (not objected to).
6. Languages: `en`, `de`.
7. Fake-TSA integration tests: accepted.
