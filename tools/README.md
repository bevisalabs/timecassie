# Tools

| Tool | Language | Purpose |
|---|---|---|
| `terms-archive.ts` | TypeScript | Retrieve the terms documents listed in the trust document into `docs/terms/` (maintenance) |
| `tl_check.py` | Python | Match an authority's signing certificate against the EU trusted lists; pin the listed certificate (import only) |
| `pin_anchor.py` | Python | Pin an anchor from the system store or the token's own chain (import only) |
| `trustdoc.py` | Python | Shared helpers of the two import tools: read/write `config/services.json`, RFC 3161 request |

The Python tools are used only when a new authority is imported. They are not part of the
running service, the verifier or the build. They need Python 3.11+, the `cryptography`
package and the `openssl` command:

```
python3 -m venv .venv && . .venv/bin/activate && pip install cryptography
```

Every tool changes files on disk only. The server reads `config/services.json` at start;
restart it (or rebuild the image) after a change.

## Importing a new timestamp authority

### 1. Find the endpoint and check it answers

```
openssl ts -query -data README.md -sha256 -cert -no_nonce -out q.tsq
curl -sS -H 'Content-Type: application/timestamp-query' --data-binary @q.tsq https://tsa.example.org/tsr -o r.tsr
openssl ts -reply -in r.tsr -text
```

Note the signer, its algorithm (SHA-1 signers are not acceptable), `Accuracy` and the
policy OID.

### 2. Add the entry to `config/services.json`

Add an object to `authorities` with every field of an existing entry. Rules:

- `id`: lowercase, digits, dashes; unique.
- `operator`: the independent legal entity. Two endpoints of one company share an
  operator, so they never count twice towards a quorum.
- `quality`: `unknown` until step 3 proves more.
- `trust_anchors`: leave one placeholder entry; step 3 replaces it.
- `clock.statements`: empty for now (step 5).
- `terms`: `status: "unreviewed"`, both verdicts `null`, until step 4.
- `default: false`, `enabled: true`.

### 3. Pin the trust anchor

If the authority may be EU qualified, check the trusted lists and pin from them:

```
python3 tools/tl_check.py https://tsa.example.org/tsr
python3 tools/tl_check.py --pin example=https://tsa.example.org/tsr
```

`--pin` writes the listed certificate (granted `TSA/QTST` service) with `source:
"trusted-list"`. Record the evidence the tool prints in `quality_evidence` and set
`quality: "qualified"`. The tool does not validate the XML signatures of the lists.

Otherwise pin from the system store, or as a last resort from the token itself:

```
python3 tools/pin_anchor.py example=https://tsa.example.org/tsr
```

`source: "first-use"` only proves the authority answered with this chain on that day;
keep such authorities at `quality: "unknown"`.

### 4. Review and archive the terms

Add the policy, practice statement, terms of use and service page to `terms.sources`
(`url`, `title`, `version`, `lang`, `archive: true`), then retrieve them:

```
node tools/terms-archive.ts example
```

Read them and set the verdicts (`public`, `dedicated`), `conditions`, `summary`,
`reviewed`. Write the reasoning into `docs/terms/README.md`. A `prohibited` verdict in
the active deployment mode means the authority is never contacted.

### 5. Record what it states about its clock

Only explicit statements, never an assumption (`docs/terms/README.md`, "Clock accuracy
statements"):

- `policy` or `regulation`: `accuracy_ms`, `document` (the archived file), `url`,
  `section`, `quote` (original language), `translation`, `found`.
- `token`: the `Accuracy` from step 1 (`accuracy_ms`, `resolution_ms`, `observed`).

An audit rule ("adjustments of one second or more are logged") is not an accuracy.

### 6. Check and restart

```
npm test            # the shipped trust document must stay valid
npm run build && npm start
```

The server refuses to start on any error in the document. After the start, the
authority appears on the Authorities tab; the first health probe shows whether it is
usable.
