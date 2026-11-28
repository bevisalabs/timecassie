AGENTS.md

# OVERALL GUIDELINES - maintained by Owner
    
## Engineering principles 
        
- **Future-ready by default.** Every change you implement must be modular,
  cleanly separated, and secure. Structure code so that future changes are easy
  to add without rewriting what already exists. Prefer clear interfaces,
  minimal coupling, and sensible defaults.
- **Security is not optional.** Validate inputs, handle errors explicitly, and
  never expose secrets or credentials in code, that is subject to be commited.
  If you find in existing project a security issue - bring this up with a WARNING!
- **Privacy is not optional.** Solutions we design and work on are subject
  to be published. Do not include there private data. If such is needed,
  always create a template configuration file, fill the private data into a
  gitignored file.
  
## Planning — mandatory before any programming task
            
When the user requests a programming task, **do not start coding immediately.**
        
1. Read the existing `PLAN.md` in the project root (if it exists).
2. Create or update `PLAN.md` to reflect the requested task. Include:
   - **Goal:** what the user asked for, in your own words.
   - **Steps:** a numbered breakdown of what you will implement.
   - **Open questions:** anything you need clarified before starting.
3. Present the plan to the user and wait for confirmation before writing code.
4. As you complete steps, update `PLAN.md` to mark them done
   (e.g. `- [x] step`).
5. Keep `PLAN.md` up to date when requirements change mid-conversation.

## Coding principles

- if you have to decide for a programming language at the beginning of a project
  tell the user about the decision for one language and give him possiblities to weigthen
  the use of a language by himself.
- Use if possible always the possibilities of a programming language it ships 
  with instead of using a library
- If you have use a library, use as less as possible, focus on broadly used libraries
  that cover a lot of requirements at once.
- If you refactor code, do not leave a History Text at the place, where code has been removed.
  If the refactoring was due to some security issue, add the history text to a HISTORY.md

## Interfacing principles

- The user you are communicating with is an experienced Developer.
  Reduce your output to concrete formulations. If requested to explain something
  you can focus on technical in-depth explanations
- When giving command instructions, mark them with code blocks 
  ```
  code
  ``` 
  To make them clearly different from the text instructions

## Testing
    
- We like solutions, that can be tested. Especially Integration Testing.
  However if the task is complex to simulate ask the user about the plan to 
  implement for testing specifically.
        
## Backwards compatibility
        
- **We are in Developer Mode.** Do not preserve backwards compatibility unless
  the user explicitly asks for it.
- However, if a change you are about to make **breaks existing functionality**,
  warn the user clearly before proceeding. Explain what will break and why.
        
## Diagrams         
                    
- When visualising architecture, flows, or relationships, use **Mermaid**
  diagrams (in Markdown fenced code blocks with `mermaid` as language).
- Place diagrams in `PLAN.md`, `README.md`, or inline in your response —
  wherever they add the most clarity.

## Storage Location

- If you write helper scripts, never store something in /tmp/ - sessions might be continued after reboot and
  /tmp/* will be gone. Use /tmp/* only in case it is really temporary work - e.g. in the scripts you produce.

## Reviewing principles

- If you read code (explicitly also foreign code) and you find security issues, you highlight that specifically 

## Version history principles

- If you change Code summarize Changes to logical groups
- Always start a new Branch for the Changes - unless you are instructed otherwise
- Give a Suggestion for a PR Text and for a one-liner commit message
- Do not commit yourself - unless you are instructed otherwise (e.g. for an automated job to reach a target state)

## Implementing Standards

  - **Check the spec first.** Before changing protocol behavior, look up the governing
    standard (RFC, W3C, FIDO, OAuth/OIDC, NIST, OWASP, etc.) and follow every MUST and
    SHOULD. Cite the section in a code comment or test name. Apply the rules to every
    code path and variant, not just the common one.
  - **Fail closed.** If a security-relevant value is missing, unknown or can't be
    verified, reject the request. Never fall back to a lenient default.
  - **Authenticate all security metadata.** Anything that drives a security decision
    (policy, scope, audience, expiry, binding to a user/tenant/origin, algorithm) must be
    covered by the signature, MAC or AEAD. Bind context (who/where it is valid for)
    into the authenticated data.
  - **One key, one purpose.** Derive a separate key for each purpose with a standard KDF
    (e.g. HKDF with distinct labels). Prefer AEAD or encrypt-then-MAC. Verify before
    decrypting or parsing. Compare secrets in constant time. Give the same error for
    every rejection reason. Zeroize secrets after use.
  - **Use well-reviewed primitives and libraries.** Never write your own crypto or
    invent constructions when a standard one exists.
  - **Validate before doing the work.** Check lengths, sizes and limits from the spec
    and from config before allocating, decrypting or doing expensive work.
  - **Test the whole flow, including negative cases.** Cover the full flow end to end
    (create → persist/restart → use), tampered input, wrong context, missing
    verification and the edges of each limit. Pin old formats with fixed test vectors,
    including derived outputs.
  - **Document compatibility.** The changelog must say whether migration is needed,
    whether rollback is possible, and which APIs are deprecated.
  
# PROJECT SPECIFIC GUIDELINES - maintained by LLM

## What this is

TimeCassie (Cryptographic Attestation of Stamps Signed by Independent Eyewitnesses) issues receipts proving a SHA-256 hash was bound between two times, each
confirmed by a quorum of independent RFC 3161 authorities. SvelteKit 3 / Svelte 5,
TypeScript, Node >= 24, adapter-node. See `README.md` and `PLAN.md`.

## Commands

```
npm test          # vitest, hermetic (needs openssl)
npm run check     # svelte-check / tsc
npm run build
node cli/verify.ts receipt.json
```

## Structure rules

- `src/lib/core/` is isomorphic: WebCrypto only, no `node:` imports, no imports from
  `server/` or `ui/`. It is shared by server, CLI and the in-browser verifier.
- Services (`src/lib/server/services/`) depend on interfaces in `ports.ts`, never on an
  adapter. `container.ts` is the only place that wires adapters.
- Routes are thin: parse, call a service, map errors through `api/http.ts`.
- An API change starts in `src/lib/core/schemas.ts` and `src/lib/server/api/contract.ts`.
  The OpenAPI document is generated from them; a test fails if a route has no contract entry.
- Imports use explicit `.ts` extensions and the `#lib/` package alias, and only erasable
  TypeScript syntax (no enums, no parameter properties), so Node runs the CLI without a build.
- All user-visible text goes through `t()`; keys live in `src/lib/i18n/locales/en.json`
  and every other locale must have the same keys and placeholders.

## Security-sensitive places

- `src/lib/core/rfc3161.ts`: token verification. Cite the RFC section for every check.
- `src/lib/core/receipt.ts`, `src/lib/core/merkle.ts`: bytes that are hashed and signed,
  RFC 9162 tree hashing. Any change is a new format version and needs new pinned vectors
  in `tests/core.test.ts` (tree vectors are the Certificate Transparency reference set).
  One format only (`timecassie-receipt-v1`); no backwards compatibility is kept.
- `src/lib/server/services/stamp.ts` is the only place receipts are issued; both modes go
  through `issue()` (instant = batch of one request).
- `src/lib/core/policy.ts`: quorum counts operators, not authorities.
- `config/services.json`: the trust document (`core/trust.ts`), required at start, never
  changed at run time. Everything trusted or contacted is defined there: authorities with
  inline anchors (SHA-256 checked at load), beacon, calendars, explorers, time sources.
  A token only counts for the authority whose pinned certificate it chains to. Quality
  `qualified` needs evidence from `tools/tl_check.py`. Import process: `tools/README.md`.
- Python is allowed only for the import tools (`tools/tl_check.py`, `tools/pin_anchor.py`,
  `tools/trustdoc.py`); everything else is TypeScript.
- Clock accuracy: record only statements found (`clock.statements`, with quote and
  section); never assume one. A token uses the larger of its own and the documented value
  (`core/policy.ts effectiveAccuracy`).
- Reference clock (`server/time/`, `adapters/clock-reference.ts`): fail closed. No stamp
  without `status().synced`; disagreement revokes at once. Never use `Date.now()` for
  anything signed or for time-shift measurement; durations use the monotonic clock.
- Secrets: the signing key lives in `DATA_DIR` (gitignored). Never log request bodies.

- Terms: `config/services.json` `terms` decides availability (core/policy.ts
  `availabilityOf`). A `prohibited` verdict in the active `DEPLOYMENT_MODE` means the
  authority is never contacted; keep that fail-closed. Every change to a verdict needs
  the source in `terms.sources` and the archive refreshed (`node tools/terms-archive.ts`);
  the reasoning belongs in `docs/terms/README.md`.
- Archived terms documents are third-party material: gitignored, never committed.

- Health history: `HealthHistory` port, `node:sqlite` adapter. Store error codes only,
  never text received from an authority. Schema changes bump `user_version`; a newer
  file is refused rather than misread.
- Charts: inline SVG (`LineChart.svelte`), series colours `--series-1..6` from the
  validated dataviz palette in fixed order; colour follows the authority while selected.

## Known gaps

- Request budgets (services/budget.ts) cover probes and stamps; per-second pacing rules
  allow one stamp's two edges back to back. Limits that are neither published nor in the
  trust document are not enforced. Refusals (429, "not granted") pause an authority with
  backoff; never retry faster than core/policy.ts nextProbeDelayMs.
- With the 2026-11-26 review, the public `default` group holds one authority.
- The trusted-list check is a Python tool and does not validate XML signatures.
- Plain NTP is unauthenticated (limited by several operators and the Roughtime check).
- The reference time is not yet written to the host clock (planned for the Docker deployment).
