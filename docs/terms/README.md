# Terms of use of the timestamp authorities

Reviewed 2026-11-26. This is research, not legal advice. The machine-readable result is
the `terms` object of each entry in [`config/services.json`](../../config/services.json);
this page explains it.

## Method

One research agent per group of authorities read the published policy, practice
statement, terms of use, subscriber or relying-party agreement and service page of each
authority, in the original language, and quoted them. Agents sent no requests to the
timestamp endpoints. Every document that could be retrieved is archived in this folder.

The question asked, for two deployments:

- **Public:** a free service open to everyone. It sends 2 RFC 3161 requests per stamp to
  each selected authority (the imprints are derived hashes, not user data), without an
  account, plus 1 health probe every 15 minutes, and hands the tokens to its users,
  who may show them to third parties. Volume: up to thousands of stamps per day.
- **Dedicated:** one person or organisation stamping its own documents at low volume.

## Archive

```
docs/terms/
  README.md            this overview
  <authority>/
    manifest.json      every retrieved version: URL, title, version, date, SHA-256, file
    <date>_<title>.pdf|html
```

The documents to retrieve are listed per authority in the trust document
(`terms.sources`, `archive: true`). Run `node tools/terms-archive.ts [authority ...]` to
retrieve again; a known version whose file is missing locally is written again. A document whose
content changed is stored as a new file next to the old one; nothing is overwritten.
Each URL is fetched at most once per day, because dynamic pages differ on every fetch.

## Results

Verdicts: **prohibited** (never contacted in that mode), **conditioned** (selectable, never
in the default group), **not addressed** (the documents are silent; that is not a
permission), **permitted**. **No terms found**: nothing published governs use of the
endpoint.

| Authority | Public | Dedicated | Decisive text |
|---|---|---|---|
| identrust | prohibited | prohibited | Agreement: requests must be signed with a TrustID code-signing certificate; no service bureau; timestamps only for internal purposes, not made available to others; request data may be made public |
| apple | prohibited | prohibited | CPS 2.10.1: responses may only be used or relied upon by Apple. Also SHA-1 (technical block) |
| quovadis, quovadis-ch | prohibited | conditioned | TSP/PS 5.3: only contracted Subscribers; "does not provide public Time-stamp services" |
| sectigo (+ Comodo, Entrust URLs) | prohibited | conditioned | Code Signing CPS 6.8: "intended only for use in signing software ... with a Sectigo Code-signing Certificate" |
| globalsign | prohibited | conditioned | Subscriber Agreement 3.5: free for code signed with a GlobalSign certificate, "used reasonably" |
| accv | prohibited | conditioned | Free only for personal use by citizens; professional use needs a contract; uncontracted professional use is cut off |
| dfn | prohibited | conditioned | Commercial use not permitted; only within the DFN-Verein statutes; access restricted to X-WiN |
| cesnet | prohibited | conditioned | Intended for research and educational institutions and registered users |
| lex-persona | prohibited | conditioned | Internal platform service; qualified variant needs a contract |
| digicert | conditioned | not addressed | No timestamp terms; general MSA forbids service-bureau use if it applies to anonymous users |
| sectigo-qualified | conditioned | not addressed | eIDAS documents allow any application; 15 s between scripted requests; fees possible |
| certum | conditioned | conditioned | Free for private persons and non-profits, others per price list; damages announced against users without agreement |
| microsoft | conditioned | conditioned | Documented for Artifact Signing customers; relying-party agreement forbids monitoring |
| sigstore | conditioned | permitted | Reasonable use, no service level |
| freetsa | conditioned | permitted | 1 request per second per IP; a public service can exceed it |
| izenpe | conditioned | conditioned | Subscribers accepting conditions; monthly cap, then fees |
| belgium | conditioned | conditioned | Intended for non-commercial use; unstated volume limits |
| portugal | conditioned | conditioned | 20 requests per 20 minutes without authentication, then 24 h block |
| signfiles | conditioned | conditioned | Presented as a demo for testing before purchase |
| mesign | conditioned | conditioned | 20 calls per IP per day, for individual Adobe Reader users |
| sslcom | not addressed | not addressed | CPS recommends it for signed code; no terms for the endpoint |
| georgia | permitted | permitted | Order No. 315 Art. 29: free with limited throughput, no application needed |
| wotrus | no terms found | no terms found | Free offer withdrawn from the page; paid access needs an agreement |
| gdca | no terms found | no terms found | Only called "free timestamp address" in PDF signing guides |

Contacts for asking permission are in the `contact` field of each registry entry.

### Consequence for a public deployment

With these verdicts, the default group of a public deployment contains **one** authority
(sslcom), so the default quorum of 2 cannot be reached without an explicit selection.
Every other usable authority is conditioned or has no terms. This follows from
assumption 2 below and is the main decision left open.

## Assumptions

1. **Classification rule.** *Prohibited* when the documents restrict use to a group or
   purpose that the deployment does not belong to (contract holders, members, code-signing
   customers, the operator itself, personal use only), or explicitly exclude a public
   service. *Conditioned* when use is allowed under limits the deployment can plausibly
   meet or negotiate (rate or volume caps, non-commercial use, reasonable use, fees above
   a quota, testing purpose). For a **dedicated** instance, a group restriction counts as
   *conditioned*, because the operator may belong to the group (for example hold a
   contract); a restriction to the TSA operator itself (Apple) or to its own signed
   requests (IdenTrust) stays *prohibited*.
2. **Fail closed.** Where an agent leaned between two verdicts ("conditioned, leaning
   prohibited"), the stricter one was taken for the public deployment (ACCV, Sectigo,
   GlobalSign, DFN, CESNET, Lex Persona). Conditioned authorities are never in the default
   group.
3. **Policy statements count.** A practice statement that says it creates no contractual
   relationship (DigiCert Europe) is still treated as the operator's stated position on
   who may use the service.
4. **General terms may apply.** General customer terms (DigiCert MSA, Sectigo United Terms,
   Microsoft relying-party agreement) are taken into account although it is unclear
   whether they bind an anonymous user of a free endpoint; they make a verdict
   *conditioned*, not *prohibited*.
5. **Silence is not permission.** *Not addressed* is a separate verdict.
6. **This deployment is non-commercial.** TimeCassie is free and open source and charges
   nobody; "non-commercial" conditions (Belgium, Certum, DFN) were read with that in mind,
   but none of them defines the term.
7. **Volume.** Up to thousands of stamps per day for a public deployment, a few per day
   for a dedicated one; 2 requests per selected authority per stamp, 4 health probes per
   hour per usable authority.
8. **Aliases share the terms of their signer.** The Comodo and Entrust URLs return tokens
   from Sectigo's public signer and are treated as Sectigo. The third-party proxy
   `rfc3161.ai.moda` (no published terms, forwards to several authorities) is not used.
9. **Retrieval date is the review date.** Documents were read as published on 2026-11-26;
   later changes are not reflected until the archive is refreshed and reviewed again.
10. **The documents are not republished.** Archived files are third-party material and are
    gitignored; only manifests (URL, version, date, hash) are committed.

## Clock accuracy statements (2026-11-27)

The 15 usable authorities' archived documents were searched for what each states about
the accuracy of its own clock. Only explicit statements are recorded, in
`clock.statements` of `config/services.json`, with section and quote; nothing is
assumed. Tokens were also probed once on 2026-11-27 (`source: "token"`).

| Authority | In its documents | In its tokens | Applied per token |
|---|---|---|---|
| Certum | 100 ms, up to 200 ms under heavy load (policy 1.7 §6.1.2): recorded as 200 ms | ±1 s | ±1 s |
| Izenpe | ±1 s (policy §6.8.5) | ±1 s | ±1 s |
| Portugal | ≤ 1 s (POL26 §3.5.4, per ETSI EN 319 421) | ±1 ms (10 ms step) | ±1 s |
| Sectigo Qualified | ±1 s (disclosure statement, Limits of use) | ±1 s | ±1 s |
| Sigstore | 1 s or better (timestamp-authority policy, baseline for TSAs using it) | ±1 s | ±1 s |
| Georgia | ±1 s, from the regulation it operates under (Order No. 315, Art. 28 §2) | none | ±1 s |
| Microsoft | none (third-party CPS §6.8: sync every 24 h, adjustments of 1 s or more are audited) | ±500 ms | ±500 ms |
| MeSign | none | ±1.501 s | ±1.501 s |
| Belgium, SSL.com | none (SSL.com: same audit rule as DigiCert) | ±1 s | ±1 s |
| DigiCert, FreeTSA, GDCA, Signfiles, WoTrus | none (DigiCert: audit rule only) | none | not stated |

Decisions:

- **An audit threshold is not an accuracy.** DigiCert, SSL.com and Microsoft say that
  clock adjustments of one second or more are auditable events. That says when a
  correction is logged, not how far the clock may be off, so it is not recorded.
- **The worst stated case counts.** Certum states 100 ms normally and 200 ms under load;
  200 ms is recorded.
- **A regulation is not the operator's statement.** Georgia's ±1 s comes from a
  ministerial order binding qualified providers; it is recorded as `regulation` so the
  page does not present it as the authority's own promise. The first archived copy was
  missing locally; the quote was first taken from the
  live page. The archive was refreshed on 2026-11-27 and the quote checked against the
  archived copy (the page differs on every fetch, so each retrieval is a new version).
- **Sigstore's policy is a baseline** for TSAs built on its software, not phrased as a
  statement about this instance; recorded as its policy, with that caveat here.
- **Larger value wins per token.** Portugal's tokens state ±1 ms but its policy only
  promises 1 s; the window uses 1 s, so it never claims more than the authority promises.
- WoTrus defers its UTC deviation to an internal policy; MeSign and GDCA name their time
  source (NTSC) without a bound. None of that is a stated accuracy.

## Not found or not read

- DigiCert Europe Timestamping Authority Subscriber Agreement (not published).
- ACCV CPS and tariff; Izenpe conditions of use and tariff; Certum Annex 1 agreement.
- Belgian time-stamp policy for OID 2.16.56.13.6.3.1.1000; the 2019 terms predate the
  2023 signing unit.
- Entrust's own pages (HTTP 403 to automated retrieval); no statement on the status of
  the Entrust URL after the sale to Sectigo.
- Portuguese portal page (TLS handshake failure on retrieval; read by the agent earlier).
- Numeric limits for Izenpe, Belgium, Georgia and the Sectigo, GlobalSign, DigiCert
  free endpoints.
- A search snippet suggested Izenpe's qualified timestamps are being removed from the
  Spanish trusted list; not checked.
