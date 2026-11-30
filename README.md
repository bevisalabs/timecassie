# TimeCassie

**Cryptographic Attestation of Stamps Signed by Independent Eyewitnesses**

Acknowledges a SHA-256 hash between two moments. Each edge of that window is confirmed
by a quorum of independent RFC 3161 timestamp authorities, several of them listed as
qualified timestamp services in the EU trusted lists. The result is a self-contained
receipt that anyone can verify offline.

- HTTP API for any client (`curl`), described by a generated OpenAPI 3.1 document
- Browser page in tabs: stamp (with the selected authorities and a custom selection kept in the browser), authorities (quality, terms, location, algorithm, live status), statistics comparing up to six authorities over time, in-browser verification, manual requests to one authority, explanations
- Offline CLI verifier
- Optional evidence, off by default: Bitcoin anchor (OpenTimestamps), drand beacon

## How a receipt is built

```mermaid
sequenceDiagram
  participant C as Clients
  participant S as TimeCassie
  participant T as Selected authorities
  C->>S: one or more hashes each, quorum, selection, evidence
  Note over S: instant: now; batched: at the next configured second of the minute
  S->>S: leaf per hash = H(0x00, tag, nonce, hash); Merkle root (RFC 9162)
  S->>T: sign SHA-256(pre image)          (fresh random value)
  T-->>S: tokens = lower edge, "not before"
  S->>T: sign SHA-256(bind image)         (root + all lower-edge tokens)
  T-->>S: tokens = upper edge, "not after"
  S->>S: per request: verify tokens, compute window, sign receipt (Ed25519)
  S-->>C: receipt per request, with the path from each of its hashes to the root
```

The window is the quorum-th latest lower time and the quorum-th earliest upper time,
counted per independent operator. Only the 32-byte root reaches the authorities, however
many hashes the batch holds; a client recomputes the root from its own hash and path.
The random nonce in each leaf keeps a path from revealing other people's hashes. The exact
byte layout is in [`src/lib/core/receipt.ts`](src/lib/core/receipt.ts) (format
`timecassie-receipt-v1`, the only format).

## Modes

| `STAMP_MODE` | Answer to `POST /api/v1/stamps` | Use |
|---|---|---|
| `instant` (default) | `201` with the receipt; the request is a batch of its own hashes | dedicated instances, low volume |
| `batched` | `202` with a ticket; the batch closes at the next second listed in `BATCH_AT_SECONDS` (default `0,15,30,45`) | public services: one request per authority per step, however many users |

In batched mode fetch the receipt with `GET /api/v1/stamps/{ticket}`: `202` (with
`Retry-After`) while pending, `200` with the receipt, or a problem document if the batch
failed for this request. Tickets are kept for `TICKET_RETENTION_HOURS` (24) in
`DATA_DIR/tickets.sqlite`; tickets still pending when the service restarts are failed.

## Quick start

Requires Node 24 or newer. `openssl` is needed for the tests only.

```
npm install
npm run build
npm start
```

Then open `http://127.0.0.1:3000`, or:

```
sha256sum file.pdf | curl --data-binary @- 'http://127.0.0.1:3000/api/v1/stamps?groups=all' > receipt.json
node cli/verify.ts receipt.json --file file.pdf
```

In batched mode the first command prints a ticket; fetch the receipt with
`curl http://127.0.0.1:3000/api/v1/stamps/TICKET > receipt.json` after `ready_at`.

### Salted hashes with curl

The salt is applied on the client, so the service never sees the real hash. The receipt
file then carries the salt, in the same format the page downloads:

```
FILE=file.pdf
SALT=$(openssl rand -hex 32)
HASH=$(sha256sum "$FILE" | cut -c1-64)
BLIND=$({ printf 'timecassie/v1/blind\0'; printf %s "$SALT$HASH" | xxd -r -p; } | sha256sum | cut -c1-64)
ANSWER=$(curl -s -w '\n%{http_code}' --data-binary "$BLIND" 'http://127.0.0.1:3000/api/v1/stamps?groups=all')
CODE=$(tail -n1 <<<"$ANSWER"); BODY=$(sed '$d' <<<"$ANSWER")
if [ "$CODE" = 202 ]; then
  URL=http://127.0.0.1:3000$(jq -r .url <<<"$BODY")
  sleep $(( ($(jq .ready_at_ms <<<"$BODY") - $(date +%s%3N)) / 1000 + 2 ))
  until ANSWER=$(curl -s -w '\n%{http_code}' "$URL"); [ "$(tail -n1 <<<"$ANSWER")" != 202 ]; do sleep 2; done
  CODE=$(tail -n1 <<<"$ANSWER"); BODY=$(sed '$d' <<<"$ANSWER")
fi
[ "$CODE" = 200 ] || [ "$CODE" = 201 ] || { echo "$BODY"; exit 1; }
jq -n --argjson receipt "$BODY" --arg salt "$SALT" --arg name "$FILE" --arg hash "$BLIND" \
  '{timecassie: 1, receipt: $receipt, blinding: {salt: $salt}, documents: [{name: $name, hash: $hash}]}' > "$FILE.receipt.json"
node cli/verify.ts "$FILE.receipt.json" --file "$FILE"
```

Development server: `npm run dev`.

## API

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/v1/stamps` | Attest one or more hashes: receipt (instant) or ticket (batched) |
| GET | `/api/v1/stamps/{ticket}` | Receipt of a batched request |
| POST | `/api/v1/receipts/upgrade` | Complete a pending Bitcoin anchor |
| GET | `/api/v1/authorities` | Authorities with quality, location, health |
| GET | `/api/v1/authorities/{id}/trust` | Pinned trust anchor (PEM) |
| GET | `/api/v1/authorities/{id}/history?range=24h\|7d\|30d\|90d` | Health checks as time series (buckets) |
| GET | `/api/v1/groups` | Groups usable in a request |
| GET | `/api/v1/service` | Public key, defaults, limits |
| GET | `/api/v1/openapi.json` | OpenAPI 3.1 document |

`POST /api/v1/stamps` takes JSON, or text with one hash per line and the options in the
query string (lists comma separated). The output of `sha256sum`, also for several files,
is accepted as it is.

| Field | Default | Meaning |
|---|---|---|
| `hash` / `hashes` | one of them | 64 hex characters / up to `MAX_HASHES_PER_REQUEST` (100) distinct ones |
| `quorum` | 2 | Independent operators required per edge |
| `servers` | `[]` | Authority ids |
| `groups` | `[]` | Group ids; selection = union of servers and groups; both empty = `default` |
| `on_shortfall` | `best_effort` | `best_effort`: receipt with the quorum reached, `quorum_met: false`. `fail`: 503 |
| `evidence` | `[]` | `anchor.bitcoin`, `beacon.drand` |

```
sha256sum file.pdf | curl --data-binary @- \
  'http://127.0.0.1:3000/api/v1/stamps?quorum=3&groups=qualified&evidence=anchor.bitcoin&on_shortfall=fail'
```

Groups: `default`, `all`, `qualified`, `public-ca`, `community`, `unknown`, `region:<r>`,
`country:<CC>`, `operator:<slug>`, `alg:rsa`, `alg:ecdsa`, `digest:sha256|sha384|sha512`,
`terms:<verdict>`. `unavailable:terms` and `unavailable:weak-algorithm` are listed but not selectable. Errors are `application/problem+json` (RFC 9457).

## Verifying

- **Page:** tab "Verify". Runs in the browser, shows per part what it attests, and
  prints shell commands (jq, xxd, curl, openssl) filled in for the loaded receipt.
- **CLI:** offline, trust list from `./config`.

```
node cli/verify.ts receipt.json [--file FILE ...] [--quorum N] [--service-key HEX] [--online]
```

The verifier applies its own quorum and its own trust list. The quorum stored in a
receipt only says what was requested.

## Configuration

Environment variables, see [`.env.example`](.env.example). Invalid values stop the start.

| Variable | Default | |
|---|---|---|
| `HEALTH_INTERVAL_MINUTES` | 15 | Default probe interval; an authority's `probe.interval_minutes` in the trust document overrides it |
| `HEALTH_RETENTION_DAYS` | 90 | Days of probe history kept in `DATA_DIR/health.sqlite` |
| `DEFAULT_QUORUM` | 2 | |
| `RATE_LIMIT_PER_MINUTE` / `RATE_LIMIT_BURST` | 12 / 6 | Per client address |
| `MAX_CONCURRENT_STAMPS` | 8 | |
| `TSA_TIMEOUT_MS` / `UPPER_EDGE_PATIENCE_MS` | 4000 / 2000 | |
| `MAX_TIME_SHIFT_SECONDS` | 3 | Authorities whose clock is proven further off are unavailable until a probe shows them back in range |
| `CORS_ALLOW_ORIGINS` | empty | |
| `DEPLOYMENT_MODE` | `public` | `public` or `dedicated`; selects which terms verdict applies |
| `STAMP_MODE` | `instant` | `instant` or `batched` |
| `BATCH_AT_SECONDS` | `0,15,30,45` | Seconds of each minute at which a batch closes |
| `BATCH_MAX_LEAVES` | 10000 | Hashes per batch; requests beyond it get 503 |
| `MAX_HASHES_PER_REQUEST` | 100 | |
| `TICKET_RETENTION_HOURS` | 24 | |
| `CONFIG_DIR` / `DATA_DIR` | `./config` / `./data` | |
| `AUTH_MODE` | `off` | `off` or `password`: every page and API request needs a user |
| `AUTH_USERS_FILE` | `/run/timecassie/users` | htpasswd file, bcrypt lines only |
| `AUTH_SESSION_HOURS` | 12 | Lifetime of a browser session |
| `SOURCE_URL` | this repository | Source link in the footer and `/api/v1/service` (AGPL-3.0 section 13); point it to your fork if you run changed code |

The receipt-signing key is `DATA_DIR/service_key.pem` (Ed25519, PKCS#8, mode 0600),
created on first start. Back it up; never commit it.

Every health probe is stored in `DATA_DIR/health.sqlite` (SQLite through Node's built-in
`node:sqlite`, no extra service): time, success, latency, clock offset with its proven
range, time-shift flag, observed algorithm and a short error code. After a restart the
last state is restored from it. Copy it with `sqlite3 health.sqlite ".backup copy.sqlite"`
or while the server is stopped. Losing it only loses statistics.

## Authentication

With `AUTH_MODE=password`, every page and every API request needs a user. Only the
login page, `GET /healthz` (answers `ok`) and the build files (`/_app/`) are open.

```mermaid
flowchart LR
  R[request] --> G{gate}
  G -- session cookie --> P[page / API]
  G -- Authorization: Basic --> P
  G -- browser --> L[/login/] --> S[(sessions.sqlite)]
  G -- API client --> U[401 WWW-Authenticate: Basic]
```

- **Users file:** Apache htpasswd format with bcrypt lines only (`htpasswd -B` works too).
  Other schemes (`$apr1$`, `{SHA}`, crypt, plain) and a bcrypt cost below 10 stop the start;
  so do a missing or empty file. A file changed into an unusable one refuses every login
  until it is fixed. Removing a user ends their sessions at once.
  ```
  mkdir -p secrets
  node tools/auth-user.ts add secrets/users NAME     # asks for the password (15+ characters)
  node tools/auth-user.ts list secrets/users
  node tools/auth-user.ts remove secrets/users NAME
  ```
  `docker-compose.yml` mounts `./secrets` read-only at `/run/timecassie`; the container
  user (uid 1000) must be able to read the file.
- **Browsers:** login page (both styles), then a session cookie: 256 random bits, only
  their SHA-256 stored in `DATA_DIR/sessions.sqlite`, `HttpOnly`, `SameSite=Lax`, behind
  HTTPS `__Host-` and `Secure`. "Sign out" ends the session on the server.
- **API and scripts:** HTTP Basic (RFC 7617) on every request, e.g. `curl -u NAME`.
  Put passwords for scripts in `~/.netrc` (`curl --netrc`), not on the command line.
- **Brute force:** at most 10 attempts per minute per client address and 5 per user name
  (bursts 20 / 10), then 429; an unknown name costs the same bcrypt time; every failure
  has the same text.
- Other methods (OAuth / OIDC, users in a database) plug in behind the `PasswordProvider`
  and `SessionStore` ports (`services/auth.ts`); the gate does not change.

## License

TimeCassie is free software under the [GNU Affero General Public License v3.0](LICENSE)
(AGPL-3.0-only). Source: https://github.com/bevisalabs/timecassie. If you run a modified
version as a network service, section 13 requires offering its source to its users: set
`SOURCE_URL` to where your version is published.

## Version

The program version comes from git at build time (`tools/version.ts`):
`<tag>-<commits since the tag>-<short hash>[-dirty]`, for example `0.0.1-3-7b22bd4-dirty`;
a leading `v` of the tag is dropped, and without any tag it is `0.0.0-<commits>-<hash>`.
It is shown in the page footers (full and plain), logged at start, returned by
`GET /api/v1/service` (`version`) and recorded in every receipt as
`service.software` (covered by the service signature).

```
npm run version:print     # the version of the working tree
npm run docker:up         # container build with the version passed in
git tag 0.0.1             # start numbering from a release
```

Container builds have no `.git`; the version is passed as `TIMECASSIE_VERSION`
(`npm run docker:up` does that). A plain `docker compose build` gives `0.0.0-unknown`.

## Plain style (no JavaScript, no CSS)

Add `?style=plain` to any page address (`/?style=plain`, `/verify?style=plain`,
`/trust?style=plain`, `/request?style=plain`; `&lang=de` for German). The same service
is then served as plain server-rendered HTML: no script, no stylesheet, no style
attribute. Stamping and verifying work through ordinary forms:

- **Stamp:** enter SHA-256 hashes (sha256sum output is accepted), tick authorities,
  set quorum and evidence. The receipt comes back with a download link; in batched mode
  a ticket page reloads itself (`<meta http-equiv="refresh">`) until it is ready.
  Without JavaScript the browser cannot hash or blind a file, so only hashes are
  entered and no blinding is offered (the server would otherwise see the hash).
- **Verify:** upload the receipt file and optionally the plain file hashes. The check
  runs on the server with the same verifier; the page says so. For a check that never
  leaves the device, use the full page or `cli/verify.ts`.

The plain routes live in `src/routes/plain/` and are reached through the `reroute` hook
(`src/hooks.ts`); the address keeps its form. Rate limits and all rules are the API's.

## Docker

```
cp .env.example .env      # optional: ORIGIN, proxy headers, limits
docker compose up -d --build
docker compose exec -T timecassie node cli/verify.ts /dev/stdin < receipt.json
```

The image is built in stages: compiling happens in a build stage, production
dependencies are installed cleanly in a second one, and the runtime is plain Alpine with
only the Node binary, its three runtime libraries, the build output and the production
dependencies (about 165 MB, 64 MB compressed). It contains no npm, npx, corepack, yarn
or apk. Both base images are pinned by digest; to update, pull `node:26-alpine` and
`alpine:3.24` and replace the digests at the top of the `Dockerfile` (same Alpine release
in both). The container runs as an unprivileged user on a read-only root filesystem with
all capabilities dropped. `config/` is mounted read-only (the trust document); the signing
key, health history and tickets live in the `timecassie-data` volume; back it up, the key
cannot be recreated. The app listens on `127.0.0.1:3000` of the host only: put the TLS
proxy below in front. Outbound UDP 123 and 2002 must be allowed for the reference clock.

The container does not set the host clock; the service keeps its own time either way.

## Deployment behind a TLS proxy

The Node server speaks plain HTTP and must only be reachable through the proxy.

```
HOST=127.0.0.1
PORT=3000
ORIGIN=https://stamp.example.org
PROTOCOL_HEADER=x-forwarded-proto
HOST_HEADER=x-forwarded-host
ADDRESS_HEADER=x-forwarded-for
XFF_DEPTH=1
```

`ADDRESS_HEADER` and `XFF_DEPTH` decide which address the rate limiter sees. `XFF_DEPTH`
is the number of trusted proxies in front of the server. If it is wrong, or if the Node
port is reachable directly, clients can forge their address and evade the rate limit.

Caddy:

```
stamp.example.org {
	reverse_proxy 127.0.0.1:3000
}
```

nginx:

```
server {
	listen 443 ssl;
	http2 on;
	server_name stamp.example.org;
	ssl_certificate     /etc/letsencrypt/live/stamp.example.org/fullchain.pem;
	ssl_certificate_key /etc/letsencrypt/live/stamp.example.org/privkey.pem;
	add_header Strict-Transport-Security "max-age=31536000" always;
	client_max_body_size 512k;

	location / {
		proxy_pass http://127.0.0.1:3000;
		proxy_set_header Host              $host;
		proxy_set_header X-Forwarded-Host  $host;
		proxy_set_header X-Forwarded-Proto $scheme;
		proxy_set_header X-Forwarded-For   $remote_addr;
		proxy_read_timeout 30s;   # batched mode answers with a ticket at once; no long requests
	}
}
```

With `X-Forwarded-For $remote_addr` nginx overwrites whatever the client sent, which
matches `XFF_DEPTH=1`.

systemd:

```
[Unit]
Description=TimeCassie
After=network-online.target

[Service]
User=timecassie
WorkingDirectory=/opt/timecassie
EnvironmentFile=/opt/timecassie/.env
ExecStart=/usr/bin/node build
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/opt/timecassie/data
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

The server needs outbound HTTP and HTTPS to the authorities in `config/services.json`,
outbound UDP to its time sources (NTP port 123, Roughtime port 2002), and, if the
optional evidence is used, HTTPS to the OpenTimestamps calendars and drand.

## Trust document

`config/services.json` is the one definition of everything this instance trusts or
contacts. It must exist and be valid at start, otherwise the server does not start; there
is no API, page or admin function that changes it.

| Part | Holds |
|---|---|
| `authorities` | every timestamp authority: URL, operator, quality, algorithm, terms verdicts, its pinned certificates (`trust_anchors`, base64 DER with SHA-256, checked at load) and what it states about its clock (`clock.statements`) |
| `beacon.drand` | chain, genesis, period, endpoints |
| `anchoring.opentimestamps` | calendars, domains a pending proof may name, block explorers |
| `time` | NTP servers, Roughtime servers with their Ed25519 keys, agreement rules |

The archived terms documents stay files under `docs/terms/<id>/`; statements quote them
by path, section and URL. The browser security policy (CSP `connect-src`) is generated
from the document, so a host is never allowed in one place and missing in another.

The document is published signed with the service key (`GET /api/v1/trust`, Trust tab):
`digest = SHA-256("timecassie/v1/trust\0" || canonical JSON)`, and the Ed25519 signature
covers the same bytes. Every receipt names the digest in `service.trust_document`.

### Clock accuracy, only as stated

Each authority's `clock.statements` records only what was found: the accuracy stated in
its own policy (`policy`), in a regulation it operates under (`regulation`), or observed
in its signed tokens (`token`), with document, section and quote. Nothing is assumed.

Every token in a receipt counts with the larger of what the token itself states and what
the documents state (`accuracy_ms`, `accuracy_source`): a token proves
`[genTime - accuracy, genTime + step - 1 ms + accuracy]`. A token whose authority states
nothing counts as exact within its time step. That is a risk, named on the page: if such
a clock drifts, the real moment can lie outside the window, and nothing the authority
stated bounds the drift. A quorum of two or more operators limits it: one drifting
authority alone cannot move an edge. Select by stated accuracy with the groups
`accuracy:500ms`, `accuracy:1s`, `accuracy:not-stated`.

A verifier applies the accuracy of its own trust document and reports a difference
(`token_accuracy_differs`); a receipt may never claim less than the token states.

### Reference clock

The service does not trust the host clock. A worker thread asks the NTP servers of the
trust document (RFC 4330 client, offset and delay as in RFC 5905 section 8), keeps the
range that at least `min_agreeing` independent operators agree on, and confirms it with
signed Roughtime answers (draft-ietf-ntp-roughtime-19; `min_roughtime_agreeing`
operators, more confirming than contradicting). The time base is the monotonic clock, so
a jump of the host clock does not move the service's time. Receipt times, batch closing
and every time-shift measurement use it; the clock's uncertainty widens the time-shift
check, so it never counts against an authority.

Stamping pauses (503) until the clock is confirmed, immediately when sources disagree,
and when the uncertainty, which grows by 100 ppm between rounds, exceeds
`max_uncertainty_ms`. Status and every source: `GET /api/v1/service` (`clock`) and the
Trust tab.

Plain NTP is unauthenticated; several independent operators plus the Roughtime
signatures limit what an attacker on the path can do. The authorities' signed times are a
third, independent check at every stamp.

## Authority registry

A token only counts for the authority whose pinned certificate it chains to. The quorum
counts `operator`, not `id`.

Each authority also carries the result of a review of its terms of use (`terms`), with a
verdict for a public deployment and one for a dedicated own-use instance. The full
review, the archived documents and the assumptions are in
[`docs/terms/README.md`](docs/terms/README.md).

An authority is unavailable for automatic querying (stamps) for one of three reasons. It
stays listed, and the manual-request page still shows the commands to query it yourself.

| Reason | When | Probed? |
|---|---|---|
| Terms and conditions | verdict `prohibited` for the active deployment mode | no |
| Weak hashing algorithm | signs with SHA-1 | no |
| Too much time shift (>3 s) | the latest probe proved its clock more than `MAX_TIME_SHIFT_SECONDS` away; single answers that prove it are dropped too | yes, available again after a good probe |

Selecting an unavailable authority by name returns 422; members of groups that are
currently time-shifted are left out.

| Verdict in the active mode | Effect |
|---|---|
| `prohibited` | Unavailable (terms and conditions) |
| `conditioned` | Selectable; never in the `default` group |
| `not_addressed`, `permitted` | Selectable; in `default` if the entry says so |
| status `no_terms_found` | Nothing published; selectable, shown separately |

Health probes are spaced so that they use at most a quarter of any published rate limit.

**Probe schedule and request budgets.** Every authority has its own schedule:

- **Interval:** `probe.interval_minutes` in the trust document (Belgium and Georgia: 6 h,
  as they state volume limits without a number), else `HEALTH_INTERVAL_MINUTES`, never
  below the published-limit rule. Each due time gets ±10 % jitter; after a start, first
  and overdue probes are spread over two minutes, never fired in one second.
- **Backoff:** an authority that refuses (HTTP 429 or a "not granted" status) is
  `rate_limited`: it is left out of stamps, and the next probe waits twice as long each
  time (at least as long as `Retry-After` asks), up to one day. The first success resets it.
- **Budget:** probes and stamps together count against one budget per authority: the
  trust document's `requests` (Belgium 48 and Georgia 96 per day; our own conservative
  numbers, not the operators'), else a published rate limit. Nothing is sent beyond it;
  an authority without room for a stamp's two requests is left out of that stamp.
  Per-second pacing rules allow one stamp's two edges back to back.

The authority details show when each one is checked next.

**With the current review, a public deployment has one authority in `default`.** Stamps
without an explicit selection therefore cannot reach the default quorum of 2.

Quality levels:

| Level | Meaning |
|---|---|
| `qualified` | Signing key or issuing CA is listed as granted `TSA/QTST` service in an EU trusted list (evidence recorded in the file) |
| `public-ca` | Operated by a publicly trusted certificate authority |
| `community` | Non-profit or individual operator |
| `unknown` | Cannot be classified, for example because the anchor could only be pinned on first use |

Anchors are pinned from the EU trusted list (`tools/tl_check.py --pin`), the system store
or the token's own chain (`tools/pin_anchor.py`), or the operator's publication; the
source is recorded per anchor (`trust_anchors[].source`). Both tools write into
`config/services.json`; the entry must exist.

Archive the terms documents again (versioned, nothing overwritten):

```
node tools/terms-archive.ts [authority ...]
```

Importing a new authority (anchor pinning, trusted-list check, terms, clock statements)
is described step by step in [`tools/README.md`](tools/README.md). The two import tools
are Python; nothing else is.

The tool does not validate the XML signatures of the trusted lists. `terms_reviewed`
is `false` for every authority: nobody has read their terms of use yet. The government
and regional qualified endpoints are therefore not in the `default` group.

## Translations

One JSON file per language in `src/lib/i18n/locales/`. To add a language, copy
`en.json` to `<code>.json` and translate the values. It is picked up automatically;
`npm test` fails if keys or placeholders differ from English.

## Tests

```
npm test
npm run check
```

The integration tests run the whole flow against throwaway authorities created with
`openssl ts`, with no network access.

Opt-in browser test against a running server and the real authorities (needs `chromium`):

```
PORT=3210 node build &
npm run test:e2e -- http://127.0.0.1:3210
```

## Layout

```
src/lib/core/      receipt format, policy, RFC 3161, OpenTimestamps, verifier (runs in Node and browser)
src/lib/server/    ports, adapters, services, API contract and OpenAPI generation
src/lib/ui/        page components
src/lib/i18n/      translations
src/routes/        page and thin API routes
cli/               offline verifier
config/            authority registry and pinned anchors
tools/             registry maintenance (Python)
tests/             unit and integration tests
```

## Limits

- **Not checked:** certificate revocation. Certificates are judged at the time the token states.
- **Without the Bitcoin anchor** nothing protects a receipt against an authority key
  stolen later. The anchor is opt-in.
- **Lower edge:** proves the binding was made after that time, not that the content is new.
- **Clock resolution:** authorities sign whole seconds.
- **Legal:** qualified tokens in a receipt cover the binding hash, not the document hash
  directly. No claim is made about how a court weighs that.
- **Online checks** of the anchor trust two public block explorers; the drand round is
  compared with the public API, its BLS signature is not verified.
- **OpenTimestamps proofs** using operations other than SHA-256, append and prepend are rejected.
- **CMS encoding:** unsigned parts of a token can be re-encoded without invalidating it.
  The receipt signature and the bind image cover the exact token bytes.
- **Rate limiting** is in process memory: one instance only.

## Old formats

Only `timecassie-receipt-v1` is issued and verified. The first prototype (`timething.py`,
format v0) is gone.
