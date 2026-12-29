# Licio remediation workstream plan

**Written:** 2026-12-11, last revised 2026-12-28\
**Audited commit:** `3cb697b502ed1f5453af18fe407c06f64fc370de` (version 0.10.5), which TB.0 tags `v0.10.5-audit`\
**This copy:** the owner edits the plan in a document outside the repository, and this file follows it by pull request (decision 13)\
**Relation to the other planning documents:** this plan orders the work from here to the public launch. `00-index.md` and the per-workstream documents (WS-0 to WS-U) remain the record of what was designed and built. The two-letter codes below (TB, SG, CR and so on) are this plan's workstreams and are separate from the `WS-` codes.

"The audit" below is the December 2026 audit of the commit above. File and line citations in this plan resolve against that commit and not against the current `main`.

## Summary

This plan takes Licio from v0.10.5 to a public launch in the United States and the European Union, by way of an invite-only beta. On 2026-12-23 the owner put AI-managed room treasuries into the first launch, and decided that the AI may spend within a voted budget and may invest. That ties the launch to the Knomosis testnet and adds a last stage in which approved rooms hold real money.

The plan has 21 workstreams in six phases and about 58 weeks of focused effort for one person with agents: 55 to the public launch and 3 more for real money. The beta opens at about week 12 (mid-March 2027) and does not depend on Knomosis. The public launch lands near combined week 116 (March 2029), and real money near week 129 (June 2029). Those dates are arithmetic on estimates. Knomosis is running well ahead of its own, and the section on sequencing says what that does and does not change.

The plan fixes six things, in this order:

1. **Truth.** The status table and the gates say what is true (Phase 0).
2. **Operability.** The product is correct under concurrency, deployed, fast enough on its real server, observable and measurable, and a few hundred invited people from one community use it (Phase 1).
3. **Signal integrity and privacy.** An attention report cannot be forged in volume and cannot be linked to an account by the server (Phase 2).
4. **Governance and assurance.** AI-governed rooms run on evaluated models with human escalation, and the ranking rule has proved properties tied to the shipped code (Phase 3).
5. **The public bar.** Legal duties in both jurisdictions are met, outside parties have tested security, cryptography and accessibility, and a staged rollout has been rehearsed (Phase 4).
6. **Real money.** A few approved rooms hold real funds under low caps, once Knomosis is audited and counsel has signed off (Phase 5).

The premise that participation-weighted attention orders a feed better than newest first is still untested. It is tested on beta traffic by the XP workstream: each reader's feed mixes the two orders, what they choose to read is counted for each, and the decision rule is written before the data is read. If PWAtt does not earn its place by the end of Phase 3, the public launch falls back to chronological order with the MERI diversity constraint, and the launch does not slip.

Private P2P rooms and the Android courier stay frozen and outside the launch bar. Room treasuries and the crypto flags are inside it. They launch on test funds, and real money follows in approved rooms.

## Decisions and ground rules

The owner took these decisions between 2026-12-11 and 2026-12-28, by card, in a thread or in the Knomosis plan. The plan is built on them. Choices still to be made are listed at the end.

| # | Decision | Choice | Effect on the plan |
| --- | --- | --- | --- |
| 1 | Goal | A production-ready project; no paper for now (2026-12-12) | PU is removed. EV and IV are replaced by XP, which measures on beta traffic. FS became optional, and was later dropped (decision 18) |
| 2 | Launch shape | Invite-only beta, then public | L1 is the beta opening. L4 is public-launch readiness |
| 3 | Legal scope of the first public launch | United States and European Union together | LR covers both regimes and grows to about 4 weeks plus counsel's time |
| 4 | AI-governed rooms | Full AI-governed rooms at the first launch | GV grows to about 7 weeks. GPU model lanes become production infrastructure. Read here as: piloted in beta rooms, required for the public launch. Treasuries are included (decision 14) |
| 5 | Time | Licio first until the beta opens; one third of the time after that | Knomosis is planned to pause for about 12 weeks, then take two thirds. The share no longer moves the launch date, because the launch needs work from both projects |
| 6 | Lean ranking model | Keep it, off the critical path | RM and DT sit in Phase 3 and gate the public launch, not the beta |
| 7 | Governance on the ledger | On the ledger (2026-12-14, in the Knomosis plan). This reverses the earlier choice to keep votes and charters in Licio | Proposals, votes, charters, steward changes and payouts become Knomosis laws (its workstream GL). Read here as: rooms with a treasury vote on the ledger; rooms without one keep Licio's own votes. Votes on a room's AI model and the steward election stay in Licio in every room, because no money depends on them (note 24) |
| 8 | Attention reports | Anonymous credentials, with per-item deduplication kept by a nullifier scheme | AT is built on a pseudonym per credential per item, not on plain rate-limited tokens |
| 9 | Frozen surfaces | Private P2P rooms and the Android courier are frozen and out of the launch bar | The treasury left this list on 2026-12-23 (decision 14) |
| 10 | SCOI, GWEI, PHI | Validated against a baseline or demoted by a deadline | The deadline is L3, on beta data (XP.4) |
| 11 | Lean housekeeping | A `formal/` directory in Licio; Mathlib permitted; scores as integer basis points | Applies to RM and DT |
| 12 | Burst non-monotonicity | Ruled on after AM.4 measures it | No change |
| 13 | Where the plan lives | In the repository under `docs/planning/`, as well as in the owner's document (2026-12-23) | Phase 0 is approved to start. This copy follows the document by pull request |
| 14 | Room treasuries | Part of the first launch, managed by the room's AI (2026-12-23) | TM is new, SR and LR grow, and the crypto flags are on at launch where policy allows. The launch waits for the Knomosis testnet (M4) |
| 15 | What the AI may do with money | Spend without a vote on each payment, within a voted budget, and invest (2026-12-23) | Knomosis needs new laws for a voted budget and for trades within voted limits: about 6 weeks, not yet in its plan. Payments above the budget still need a member vote |
| 16 | Test funds or real money on launch day | Test funds first, real money after (2026-12-23) | The public launch needs Knomosis M4 and not M5. Phase 5 (LM) carries real money, in approved rooms with low caps, after the external audit and counsel's sign-off |
| 17 | Counsel and hosting | One firm for both the US and the EU, engaged by the owner; a dedicated-server host in the EU (2026-12-23) | LR.0 and OB build on these. The hosting provider is chosen from priced options before OB starts |
| 18 | Promises withdrawn from the specification | Sharing outside the app as a signal, weights by jurisdiction, context patches, a weight for each kind of comment, and the claim that attention ranks better than votes (2026-12-25) | The field study against voting (FS) is dropped. CLM-003 and CLM-006 close; CLM-001 and CLM-008 narrow. An advantage over newest-first order is claimed only if XP.3 shows one |
| 19 | Minors | Licio is for adults only. A reader declares once, on first entry, that they are 18 or older, and everything after treats them as an adult (2026-12-26) | Dates of birth, age bands and every rule that depended on them are gone, and so is the promise to vary ranking weights by age group. CLM-008 closes. LR.0 asks counsel whether a self-declaration is enough for the public launch |
| 20 | Reading a source | A source opens on the publisher's own site, in a new tab, after the link-safety check (2026-12-28) | The in-app reader is withdrawn: the security policy blocks every outside frame, and most publishers refuse to be framed. JUL-114 closes |
| 21 | Gestures on feed cards | Swiping left saves a story and holding reports it, each with a visible button on the card (2026-12-28) | WS-B.2.2 is built in this smaller form. The right swipe and the hold menu are dropped. JUL-116 closes |
| 22 | The ranking experiment | PWAtt and newest first are mixed within each reader's feed, in place of three separate groups of readers. Return rate stays as a secondary measure (2026-12-28) | XP.1 and XP.3 are rewritten. Three groups of about 100 could only have shown a change of about 19 points in a 30% return rate |
| 23 | Who fills the beta | One community first, with room hosts recruited before invitations go out (2026-12-28) | BC is new, about half a week of effort plus the hosts' own time. Which community is still open |
| 24 | Hosting before speed | The hosted environment (OB.1, OB.6) is built before the load targets are set (2026-12-28) | PF.1 and PF.8 measure the real server. The hosting provider is the next choice needed |

### Ground rules for every workstream

- **Statement before work.** Each headline theorem, each experimental hypothesis and each acceptance threshold is written down and approved by a human before any proof or experiment is run. Agents prove and build; they do not choose what to claim.
- **Pre-registration.** Every experiment in XP, RT and PV commits its hypothesis, metric, baseline and analysis script before data is examined. A null result is recorded with the same prominence as a positive one.
- **Non-vacuity is a deliverable.** Every theorem with hypotheses ships with a witness that inhabits them at a non-trivial instance. Every gate ships with a test that makes it fail.
- **Every theorem has a consumer or a reason.** A theorem is used by another declaration, named as a headline, or deleted. A near-definitional fact is not a headline.
- **A baseline for every named metric.** No statistic keeps a name that implies a social property until it beats a simple baseline on real data.
- **One external reader.** The reviewer recruited for Knomosis also reads Licio's AM and RM statements. Until that person starts, statements wait in draft pull requests while engineering units proceed.
- **Repository conventions hold.** Patch bump per pull request; `pnpm typecheck:ci`, full `pnpm lint`, `pnpm test` and the relevant gates before each commit; merge commits only; no session URLs in pull request bodies; `CLAUDE.md` and `AGENTS.md` byte-identical.
- **The implement-the-improvement rule holds, with one addition.** A claim that depends on an external system which cannot yet honour it is recorded as tracked debt with a named closure condition. TB.3 writes that clause.

## Workstream map

The 21 workstreams, with effort in focused weeks. Twenty are on the road to the public launch, and LM is the real-money stage after it.

| ID | Workstream | Phase | Weeks | Needs | Done when |
| --- | --- | --- | --- | --- | --- |
| TB | Truthful baseline | 0 | 1 | none | Every status row carries evidence; the residual register is the single list of debt |
| SG | Supply chain and gates | 0 | 1 | none | The advisory gate is green and every gate can fail |
| CR | Correctness under concurrency | 1 | 0.75 | TB | No read-then-write or change-then-audit path is left in the unfrozen product |
| PF | Serving performance | 1 | 2 | TB, OB.1, OB.6 | p95 targets met under load on the hosted environment and recorded in `docs/` |
| OB | Operations | 1 | 3 | SG, PF.6 | One hosted environment built from code, with dashboards, alerts, backups and a runbook |
| XP | Experimentation and measurement | 1 | 2 | OB | The ranking comparison runs in the beta and a ranking ruling is signed at L3 |
| BC | Beta community | 1 | 0.5 | OB.6, LR.1 | One community's rooms have hosts and a steady supply of stories before general invitations go out |
| AB | Abuse at sign-up | 1 | 1 | CR | Sign-up cost is measured and invite-gated |
| AM | Adversary model and influence bound | 1 | 1 | TB | The bound is stated, reviewed and reproduced by test |
| RT | Red team | 2 | 1.5 | AM, OB | A measured cost per rank position for a planted item, from a fleet the detector authors did not write |
| AT | Anonymous attention credentials | 2 | 9 | AM, CR | Identified attention rows are no longer written; one report per credential per item is enforced |
| PV | Privacy evidence | 2 | 1 | AT | A re-identification study on the aggregate stream is done and the privacy claim matches it |
| GV | AI-governed rooms | 3 | 7 | OB, CR | Models are scored, injection-tested and running on production lanes; every agent action can be appealed to a human; the beta pilot passes |
| DT | Differential testing | 3 | 2.5 | RM.1 | The TypeScript ranking code is tested against the Lean model on every pull request |
| RM | Ranking model in Lean | 3 | 3.5 | AM | The influence bound and MERI optimality are proved and tied to the code |
| LR | Legal readiness, US and EU | 0 to 4 | 5 | counsel | Terms, notices, duties and compliance policies are in place for both regions, room treasuries included |
| SR | Security and accessibility review | 4 | 3 | AT, GV, TM | External penetration test, cryptographic review and accessibility audit done; no high finding open |
| RL | Release and launch | 4 | 3 | OB, XP, TM | SLOs hold under ten times beta load; rollback and restore are rehearsed; the go/no-go is signed |
| KI | Knomosis integration | 0 to 4 | 1 now | Knomosis M4 for the rest, whose effort its own plan counts | Licio governs and pays through the real gateway on the Knomosis testnet |
| **TM** | Room treasuries | 4 | 7 | KI, GV, Knomosis M4 | A room's AI spends and invests test funds inside voted limits, and people can stop it |
| **LM** | Live money | 5 | 3 | TM, LR, RL, Knomosis M5 | Approved rooms hold real funds under low caps, with every gate in SPEC §17.11 signed |

Critical path to the beta: TB and SG, then CR, then the hosted environment (PF.6, OB.1, OB.6), then the rest of PF and OB, then XP, AB and AM, with beta terms from counsel (LR.1). Recruiting hosts (BC.1) runs beside all of it. Critical path from the beta to the public launch: AT, then GV, then TM, then SR and RL, with LR running beside all of them because counsel works in calendar time. TM also waits on Knomosis milestone M4, its Sepolia testnet, with the governance laws and the new spending and investing laws in it. RM and DT gate the public launch and nothing else waits on them. Real money waits on Knomosis M5 and on a mainnet deployment, which the Knomosis plan leaves to the owner.

## Phase 0: truth and gates

Phase 0 changes no product behaviour. It makes the documents say what is true and makes the gates able to fail. It takes about 2 weeks and every later workstream is judged by what it builds.

### TB: truthful baseline

**Problem.** The roadmap marks WS-L and WS-M complete while they run only against a fake gateway. The README and SPEC call the attention pipeline privacy-safe and the ranking invariant-governed; the server holds identified reading records and four of five invariants are shadow-only. The July residual register lists 104 findings as open, and a re-check on 2026-12-23 found 89 of them already fixed. Test counts in `CLAUDE.md` are stale, and the `check:neutrality` header says WS-L and WS-M do not exist.

| Unit | Deliverable | Acceptance |
| --- | --- | --- |
| TB.0 | Tag `v0.10.5-audit` on the audited commit, `3cb697b` | Every audit citation resolves against the tag |
| TB.1 | Status vocabulary for the roadmap table: proved, tested against the real system, tested against a fake, shadow, frozen, planned. Rewrite each row with its evidence | Each row cites a test suite, a gate or a debt entry; no row says "Complete" without one. Done |
| TB.2 | `docs/CLAIMS.md`: one line per public claim in the README and SPEC §1 to §5, with the layer it holds at: enforced by a gate, measured, designed and not validated, or debt. Each debt line names the workstream that closes it | Linked from the README's first screen. Done |
| TB.3 | Amend the implement-the-improvement rule in `CLAUDE.md` and `AGENTS.md`: a claim that depends on an external system which cannot yet honour it is recorded as debt with a closure condition. Record WS-L, WS-M and the ratification half of WS-U against Knomosis M4 and M5 | Byte-identical twin check passes. Done |
| TB.4 | Residual register as data: `docs/planning/residuals.yaml`, one entry per finding with id, severity, status, evidence and owner workstream. Re-triage all 100 entries of `audit-residuals-2026-07.md` against the code, and add this audit's 14 findings | A CI script fails on an entry with no status or evidence; the Markdown register is generated from the YAML. Done |
| TB.5 | `docs/TRUST_MODEL.md`: what the operator can see today (identified aggregates, event payloads with owner, the behaviour profile), what stops a Sybil today, what a room member trusts about the AI agent, and what Knomosis does and does not yet guarantee. Each line names the unit that changes it | Replaces the scattered threat notes in SPEC §19; reviewed by the external reader. Done, except for the external reader, who has not been recruited |
| TB.6 | Freeze notice in `docs/planning/00-index.md`: WS-S, the courier, and WS-O and WS-P as currently planned are frozen, each with its unfreeze condition | The index's open-task count reflects only unfrozen work. Done |
| TB.7 | `scripts/check-claims.ts`: derives test, route, migration and CI-job counts from the tree and fails when `CLAUDE.md` or the README disagree. Remove counts that cannot be derived | `pnpm check:claims` in CI. Done |
| TB.8 | Fix the stale `check:neutrality` header, the six stale rows of the key-dependencies table, and the session hook's missing `apt-get update` | A fresh container provisions Postgres and Redis and runs the gated suites. Done |

### SG: supply chain and gates

**Problem.** `audit:advisories` failed at the audit with 58 high or critical advisories; those were cleared by 2026-12-21, and the medium ones follow. Coverage excludes every `index.ts`, which removes the five invariant implementations, and excludes `scripts/**`, the enforcement layer for the absolute rules. Two gates carry divergent copies of the same denylist. `assertNoRawEgress` is a key-name denylist. There is no property-based testing. The audit also reported no branch protection; that was wrong, and SG.8 says why.

| Unit | Deliverable | Acceptance |
| --- | --- | --- |
| SG.1 | Clear the advisory gate: bump `zod`, `dompurify` and `@capacitor/android`; refresh the overrides in `pnpm-workspace.yaml`; regenerate the pin table. Add a weekly dependency triage to the routine | `pnpm audit:advisories` exits 0; the dependabot backlog is merged or closed with a reason. High and critical advisories are already cleared. Done |
| SG.2 | Coverage honesty: replace the `**/index.ts` blanket with an explicit list of barrel files, add `scripts/**` to `coverage.include`, and give each workspace config a coverage block | The 80% gate still passes with the invariant kernels and gate scripts measured; new tests are written where it does not. Done |
| SG.3 | One source for each duplicated list: the applause denylist, `stripComments`, canonical JSON (five implementations today) and `KNOMOSIS_SIGNED_ACTION_TYPES` | `check:dead-exports` and a new duplicate-literal check pass; canonical JSON has one implementation with shared vectors. Done; two hard-coded URL limits in the debate code remain |
| SG.4 | A failing fixture for every static gate: a file that each `check:*` script must reject, run in CI | Deleting a gate's core rule makes its fixture test fail. This is the test of the gate. Done |
| SG.5 | Egress by construction: one typed function is the only code path that may send to the events endpoints, and it accepts only `AttentionAggregate` and the "Save for later" signal. The gate asserts no other call site exists | `assertNoRawEgress` becomes a schema allowlist; the name denylist is retired. Done: `apps/web/src/lib/attention-egress.ts`. The save signal is the second body because it is a product feature that carries one story id and no reading behaviour |
| SG.6 | Property-based tests with `fast-check` (development dependency, passed through the addition checklist): bucketing monotonicity and totality, saturation monotonicity and bounds, matroid rank axioms, pipeline permutation invariance | Replaces the seeded hand-rolled checks; counter-examples shrink. Done |
| SG.7 | CI fidelity: run the three WS-S real-WebRTC specs in a scheduled job, pin the gated suites to CI's pgvector image locally, and make a skipped gated suite visible in the summary | No suite self-skips silently in CI. The WebRTC specs already run on every pull request. Done: `scripts/skip-report.ts` fails the test job on an unlisted skip, CI and Compose run the same images by digest, and `webrtc.yml` repeats the WebRTC specs weekly without retries |
| SG.8 | Branch protection on `main` with the nine CI jobs required. Coordinate with Knomosis QG.7, which names both repositories | Done: a ruleset already requires all nine CI jobs and CodeQL |
| SG.9 | Pull request template section "Claims introduced or changed": each theorem statement, hypothesis or acceptance threshold in full, with its witness or its failing fixture | Used from AM onward. Done: `.github/pull_request_template.md` |

**Phase 0 exit.** TB.0 to TB.8 and SG.1 to SG.9 merged; all nine CI jobs green on `main`; every row of the status table carries evidence; `v0.10.5-audit` tagged.

## Phase 1: operable core and invite-only beta

Phase 1 makes the unfrozen product safe, fast and observable enough to put in front of a few hundred invited people, and gives it the means to measure itself. It takes about 10 weeks of full-time work and ends when the beta opens. Every CR, PF and AB unit closes entries in the TB.4 register. The beta starts with human moderation as it exists in WS-J; AI-governed rooms join it as a pilot when GV.7 is ready.

### CR: correctness fixes

**Problem.** The register carried open correctness and security-test gaps in code that a beta would exercise. A re-check on 2026-12-23 found most of them fixed on main, by reading the code and its tests and not by breaking each fix. What was left then was finished on 2026-12-28: CR.1, CR.3, the remainder of CR.6, one email step that blocked on the mail provider, and cursors that accepted any string. The register keeps CLM-001, CLM-002 and CLM-004 open under CR.6, because each waits for a later workstream. The table keeps every unit so its acceptance line still applies.

| Unit | Deliverable | Acceptance |
| --- | --- | --- |
| CR.1 | Attention ingest in one transaction: the event row and the aggregate row commit together (`events/ingest.ts:307-317`) | Done on main. A fault-injection test between the two writes leaves neither |
| CR.2 | Identity deny-paths that cannot currently fail: WebAuthn user verification, the production `RedisTokenStore.consume`, the per-account lockout, SIWE `notBefore` and malformed-message nonce burn | Done on main. Each has a test that fails when the check is removed |
| CR.3 | `/register` as an account-existence oracle: uniform response and timing for existing and new identifiers | Done on main. A test compares the two responses byte for byte, and the difference is told only to the mailbox |
| CR.4 | Draft encryption: assert IV uniqueness across encryptions; hostile-input tests for the UGC sanitiser's attribute and URI configuration | Done on main. A fixed nonce or a `javascript:` attribute turns the suite red |
| CR.5 | LCAP authorisation, the two open bugs: cross-room checkpoint elevation, and an edit accepted from any author | Done on main. Fixed while frozen, because both are write-authority defects |
| CR.6 | Unwired guarantees, under the implement-the-improvement rule: wire `canExpandTreasury` and `canExpandWsmTreasury` or record them as debt owned by TM; make the four unreachable moderation-console calls reachable; correct `pwatt/shadow.ts`'s claim about the served fallback | `check:dead-exports` stays green; each has a caller or a debt entry. Done on main, with the four unmounted interface parts, the reason-code version and the session-path axes |
| CR.7 | Governance correctness that TM builds on: the `reputation_bounded` weight model that always resolves 0, and the grant that can never reach `paid` | Done on main: both are fixed |
| CR.8 | End-to-end fidelity: the frontend Playwright suite asserts on product content and not loading skeletons; the comment-flow spec posts a comment; the not-found test asserts a not-found page | Done on main. Every suite checks each page it loads against WCAG 2.2 AA. Accessibility gates cover rendered content |

### PF: serving performance

**Problem.** A feed request issues about 1,500 sequential queries by the register's estimate. The threads directory can issue 15,000. Fifteen background jobs ran inside the API process, and no load figure has ever been measured. PF.6 came first, because the stack in OB.1 needs the worker, and the other units wait for the hosted environment (decision 24): a target met on a laptop or a CI runner says little about the server that readers will use.

| Unit | Deliverable | Acceptance |
| --- | --- | --- |
| PF.1 | A load harness and a stated target: a production-shaped dataset of a stated size, a request mix, and p95 targets for `/v1/feed`, `/v1/threads` and the comments page. It runs against the OB.6 environment, with generated data that is wiped before the beta | Baseline numbers from the hosted environment recorded before any fix |
| PF.2 | Feed path: batch the four retrievers, read `listRecent` once per request without the tsvector column, read the user's attention history once, add the supporting composite indexes | A query-count test bounds `/v1/feed` by a constant independent of candidate count |
| PF.3 | `invariant_outputs`: an index for `latest()`, a bounded read for `attentionVelocity`, paged admin dashboards | Done on main. No query sorts or loads a story's full history |
| PF.4 | Forum: the threads directory and the comment reply forest fetched in a bounded number of queries; author resolution batched | The comments page is done on main; the threads directory is open. Query-count tests on both routes |
| PF.5 | Unbounded work: a `LIMIT` on MinHash candidate retrieval, a cap on LCAP `/exchange` probes, batched retention and treasury sweeps that survive one room's failure | The sweeps and the exchange cap are done on main; MinHash retrieval and the join-request queue remain. Each has a test at the bound |
| PF.6 | Schedulers out of the request process: a worker runs all fifteen under their leases, which it renews for as long as a run lasts. The admin health figures and runtime settings that a job used to refresh in memory come from Postgres | Done (`LICIO_ROLE`). The API process starts no job; two workers never double-run one |
| PF.7 | Client budget: initial JavaScript was 209.6 KB at the audit, and the budget has since been raised from 216 to 224 KB. Measure it again, then find 15 KB of headroom or re-justify the budget | `check-bundle-size` passes with stated margin |
| PF.8 | Re-measure against PF.1, on the same server | p95 targets met and published in `docs/` |

### AB: abuse and availability

**Problem.** The sign-up limiter is one global counter per process: 120 registrations a minute for the whole platform. Only a solved puzzle spends it, but puzzles are cheap, so one client can still hold it at zero, and several instances multiply the cap. The server never reads the client address, so the usual fix is unavailable by design.

| Unit | Deliverable | Acceptance |
| --- | --- | --- |
| AB.1 | Replace the global counter with cost that scales under load: proof-of-work difficulty rises with the recent registration rate, so an attacker pays more and an honest user waits seconds | A test shows one client cannot deny registration to a second at a stated cost ratio |
| AB.2 | Shared limiter state in Redis so the cap does not multiply with instances | A two-instance test |
| AB.3 | Account cost for attention weight, from AM.5: trust tiers and credential issuance set so the RT cost per rank position meets a target the owner chooses | The chosen target is recorded; RT.4 is re-run |
| AB.4 | The same review for every other global limiter the session-less exempt paths use | Each is listed with its denial cost |

### OB: operations

**Problem.** There is no application image, no infrastructure definition, no metrics and no runbook. Migrations are hand-authored against lagging snapshots, and drift is caught only by suites that self-skip without a database. OB.1 and OB.6 are built first, before the PF targets are set; the other units follow PF.

| Unit | Deliverable | Acceptance |
| --- | --- | --- |
| OB.1 | Container images for the API, the worker and the static web build, with a production Compose profile | One command brings up the stack against empty volumes |
| OB.2 | Migration integrity: a CI job applies all 130 migrations to an empty database and diffs the result against the Drizzle schema; regenerate the meta snapshots or remove them | `db:generate` is either safe or deleted |
| OB.3 | Observability: metrics and traces through one vendored interface, with the same redaction discipline as pino. Dashboards for ingest, scoring lag, feed latency and scheduler health | An induced scheduler stall raises an alert |
| OB.4 | Backup and restore for Postgres and the object store, rehearsed | A restore to a fresh stack passes the gated suites |
| OB.5 | Runbook: deploy, roll back, rotate secrets, kill switches, incident contacts | A second person follows it without help |
| OB.6 | Infrastructure definition for one small hosted environment | Reproducible from the repository; costs stated; its size is recorded beside the PF.1 targets |

### XP: experimentation and measurement

**Problem.** No ranking experiment has ever run, and the product has no way to run one. The premise that participation-weighted attention orders a feed better than newest first is untested, and with no paper planned the beta is where it gets tested. Three of the five invariants are computed and never checked against anything. XP replaces the offline studies of the earlier draft (EV and IV) with measurement on real traffic.

**Why the feeds are mixed.** The first design gave three groups of readers three different feeds and compared how many came back. With about 100 readers in each group, two groups can only be told apart when a 30% return rate moves by about 19 points, which no change of order is likely to do. Mixing both orders into every reader's feed makes each reader their own comparison, so the differences between people drop out. This is team-draft interleaving, and it is the usual way to compare rankings when traffic is small.

| Unit | Work | Done when |
| --- | --- | --- |
| XP.0 | Metric definitions, fixed before the beta opens: return rate at 1, 7 and 28 days; reading depth; share of sessions that open the source; contribution rate; reports per thousand impressions; and a short "was this worth your time" prompt shown to a sample each week. None of these is an applause signal and none feeds ranking | `docs/metrics.md` merged; each metric has a query; `check:no-applause` covers the prompt |
| XP.1 | The mixer and its record. For each pair of places in the default feed, a coin decides which order picks first, and each order then adds its best story not yet shown. Both orders start from the same candidates, after the same safety filter, and the MERI limit on near-duplicates applies to the mixed page. A record of which order supplied each story commits with the feed response. It also covers the per-account split for the return-rate stage, from a salted hash | Replaying a record rebuilds the page. Neither order wins on simulated readers with no preference. `check:neutrality` proves the supplier is not a ranking feature, and the feed response does not reveal it. Records are deleted once each reader's weekly totals are computed, and `docs/TRUST_MODEL.md` and the beta privacy notice describe them |
| XP.2 | Replay harness. The recorded aggregate stream is replayed through the ranking pipeline offline with alternative weights | A weight change can be scored against last week's traffic before it ships |
| XP.3 | The comparison, in three stages set out below: PWAtt against newest first; PWAtt against its own baseline with the PWAtt weights at zero; then whole feeds for return rate. Its three outstanding parts are built here: newest first with the MERI limit, which is the launch fallback and does not exist yet; the measure that CLM-002 lacks; and a rollback switch | The decision rule, the sample size and the analysis script are committed before any outcome data is read |
| XP.4 | Invariant checks on beta data. MFCI alerts against the RT fleets and moderator-confirmed incidents. SCOI, GWEI and PHI each against its stated baseline | Each of the three passes or is demoted to a diagnostic by L3 (decision 10) |
| XP.5 | Ranking review at L3. A memo with the arm results and one of three rulings: keep PWAtt as the default, retune it, or launch on chronological order with MERI. A result that shows no advantage is a ruling for chronological order | Signed by the owner before Phase 4 starts |

#### The comparison in XP.3

| Stage | What readers see | What it answers | Length |
| --- | --- | --- | --- |
| 1 | PWAtt and newest first, mixed | Do readers choose more of what PWAtt puts forward? | Up to 8 weeks, from when BC.3's story floor is met |
| 2 | PWAtt and its baseline, mixed | Does attention add anything beyond freshness and topic? Run only if PWAtt wins stage 1 | Up to 6 weeks |
| 3 | Half the readers get PWAtt alone, half newest first alone | Does either order drive people away? Return rate at 7 and 28 days | 8 weeks |

- **What counts.** A story counts once for a reader when they read it for at least 30 seconds or open its source. Each reader gives one number, the share of their counted stories that PWAtt supplied, so heavy readers do not outvote the rest. Hosts and Licio's own accounts are left out, and nobody's own stories count for them.
- **How many readers.** About 120 readers with about 20 counted stories each are enough to detect a 55 to 45 preference four times in five, at the usual 5% error rate. That assumes a typical reader's true preference differs from the average by 10 points, which is a guess until the first weeks are in. XP.3 repeats the calculation with the observed spread, without looking at which order is ahead.
- **Decision rule, to be approved in XP.3.** PWAtt stays the default if the whole 95% interval for the average share is above 50%, and neither check shows harm: reports per thousand shown, and answers to the "worth your time" prompt. A check shows harm when its own 95% interval lies wholly on the worse side. Otherwise the feed falls back to newest first with MERI. The result is read once, at the end of the stage.
- **What return rate can show.** With 150 readers in each half, stage 3 can only detect a change of about 15 points. It is a check against serious harm, reported with its interval, and it does not decide the ranking.
- **Who is left out.** Readers at the `minimum` privacy level send no account with their reading, so they are not measured. Readers who pick another sort order are not measured while they use it.
- **When it must finish.** The comparison needs each account's reading joined to what it was shown. AT.8 removes that link for good, at about week 43 on the estimates, so stages 1 to 3 finish before AT.8 cuts over. If they run late, AT.8 does not wait: XP.5 rules on what there is.
- **What it cannot show.** Choosing to read is not proof that a story was worth reading, which is why the prompt is part of the rule. The result also describes one community, and is stated that way.

SPEC §28.2 applies: readers are told that the beta compares two orders, and the comparison reports the safety and invariant metrics beside its result.

XP.0 to XP.3 are about 2 weeks of build. The comparison then runs in calendar time through Phase 2. If the beta is too small for the power calculation, XP.5 says so and the ruling is made on the evidence there is.

### BC: beta community

**Problem.** The plan opened a beta without saying where its first stories and conversations come from. An invited person who finds empty rooms does not come back, and two rankings cannot be told apart when a reader can see every story on one page. A few hundred people drawn from everywhere would spread too thin to fill anything, so the beta starts with one community.

| Unit | Deliverable | Acceptance |
| --- | --- | --- |
| BC.0 | The community, chosen by the owner, and up to six rooms named for what its members already discuss | One page: who they are, where they talk today, and why they would come |
| BC.1 | About eight room hosts, recruited by the owner while Phase 1 is built. Each agrees to bring about five stories a week and answer newcomers for the first eight weeks. Drafts of the invitations and a one-page host guide come with it | Eight people have said yes before the beta opens. If fewer than five have, the owner decides whether to wait or change community |
| BC.2 | Hosts are the first invited wave, after the beta terms are published (LR.1). They fill the rooms and report what gets in their way. Every story and comment is from a real person under their own account: no invented members, and the traffic simulator stays out of the hosted environment | Each room has two weeks of real stories and conversation before anyone else is invited |
| BC.3 | General invitations in waves, sized to reach the readers XP.3 needs. A wave goes out only while the story floor holds: at least 60 new stories a week across the beta, which is two pages of the feed, and most questions answered within a day | A weekly count of stories, answered questions and returning members; a wave is held when the floor is missed |

BC is about half a week of focused effort. The hosts' time and the owner's outreach are on top and run in calendar time, so BC.1 starts as soon as BC.0 is settled. If about a third of invited people become regular readers, the 120 that XP.3 needs means about 360 invitations.

### AM: adversary model and influence bound

**Problem.** The saturation curves in `packages/invariants/src/pwatt/` bound how far any set of reports can move a score, and that bound is written nowhere. The threat catalogue lists attacks without capabilities or costs. Without a model, RT has nothing to measure against and RM has nothing to prove.

The target statement, for one scoring dimension with honest trust-weighted sum S and saturation function σ that is monotone, concave, zero at zero and bounded by 1:

```math
\text{an adversary adding } k \text{ reports of trust} \le \tau \text{ moves the dimension by at most}\quad
\sigma(S + k\tau) - \sigma(S) \;\le\; \sigma(k\tau), \quad\text{with equality at } S = 0
```

For version 1 the formula reproduces the audit's measured table: with τ = 0.5, k = 10, 25 and 50 give 0.41, 0.72 and 1.00. The bound falls as honest attention rises, so the cost of an attack scales with the honest audience of the item being displaced. That dependence is the claim worth proving.

| Unit | Deliverable | Acceptance |
| --- | --- | --- |
| AM.1 | Adversary classes with capabilities and costs: forged aggregates from k fresh accounts; aged accounts at full trust; language-model-driven browsers that satisfy the behaviour checks; a coordinated group of real people; the operator, for privacy | One page in `docs/TRUST_MODEL.md`; each class names what it can and cannot do |
| AM.2 | The objects, in mathematics before Lean: report, item state, dimension score, composed score, ranking as a total order with its tie-break | Reviewed by the external reader |
| AM.3 | Target statements: the influence bound and its tightness; rank displacement (an item with honest margin g cannot be overtaken with fewer than a stated number of reports); the per-actor and per-dimension caps; the region where the score is monotone in reports; permutation invariance of the pipeline; the matroid axioms for MERI | Each statement approved before RM starts |
| AM.4 | Falsification before proof: property tests in TypeScript that check every AM.3 statement on random inputs | A statement that fails here is corrected or dropped, not proved. The coordinated-burst factor multiplies by less than 1 as reports rise, so monotonicity is expected to fail in a region that this unit characterises |
| AM.5 | Cost model: attack cost per rank position as a function of sign-up cost, account age, credential issuance and honest volume | A formula and a spreadsheet; RT measures against it |
| AM.6 | What is not claimed. Payment non-interference is a typing fact in any model whose ranking input has no financial field. It stays a tested gate (`check:neutrality`) and is not a headline theorem | Stated in the plan for RM |

**Phase 1 exit (L1, beta open).** No open HIGH entry in the register outside frozen workstreams; PF.8 targets met; one hosted environment running from OB.6 with a tested restore; XP.0 to XP.3 merged, with the decision rule approved; the room hosts recruited (BC.1); AM statements approved; sign-up is invite-only; beta terms and a privacy notice from counsel are published (LR.1).

## Phase 2: signal integrity and privacy

Phase 2 removes the two weaknesses that would make a public launch dishonest: attention that can be forged in volume, and attention rows the server can tie to an account. It takes about 11.5 weeks of effort and runs while the beta is live, so each change is rolled out to real users behind a flag.

### RT: red team

**Problem.** `check:adversarial` is 16 cases in which the author's detectors catch the author's attacks. The behaviour detector's thresholds are public by design, and its threat model predates browsing agents.

| Unit | Deliverable | Acceptance |
| --- | --- | --- |
| RT.1 | A production-shaped local instance seeded with honest traffic at three stated volumes | Deterministic from a seed; no live site is touched |
| RT.2 | Fleet 1: a script that registers k accounts and posts forged aggregates straight to the API | Reproduces the AM.4 curve on the running system |
| RT.3 | Fleet 2: headless browsers driven by a language model with a reading persona, written from the public SPEC only by a session that did not write the detector | Detector hit rate reported per fleet size |
| RT.4 | Measurement: accounts, wall-clock time and compute cost to move a planted item into the top 10, at each honest volume, with the detector on and off | A table and the raw logs; compared with the AM.5 prediction |
| RT.5 | Report, with every bypass entered in the residual register against AB or AT | Reviewed by the external reader |

### AT: anonymous attention credentials

**Problem.** A report is accepted because a session cookie says who sent it. That gives no bound on forged volume beyond a per-account rate limit, and it ties every reading record to an account.

The owner decided on 2026-12-11 to keep per-item deduplication and build a nullifier scheme for it. A report then carries three things: a proof that the sender holds a valid credential, the sender's trust tier as a disclosed attribute, and a pseudonym that is a deterministic function of the credential's secret and the item. The server sees one pseudonym per credential per item. It cannot link pseudonyms across items and cannot link any of them to an account.

The primary candidate is BBS signatures with per-verifier linkability over BLS12-381 ([CFRG draft](https://datatracker.ietf.org/doc/draft-irtf-cfrg-bbs-per-verifier-linkability/)), with the item and scoring window as the verifier context. The alternative is a SNARK membership proof with a rate-limiting nullifier, in the style of Semaphore and RLN. Both are newer than Privacy Pass ([RFC 9576](https://www.rfc-editor.org/rfc/rfc9576)) and neither is a finished standard, so AT.0 chooses on evidence and SR.2 pays for an outside review of whichever is built.

| Unit | Work | Done when |
| --- | --- | --- |
| AT.0 | Design note, reviewed before any code. It chooses the construction and states the hard parts plainly. Credential lifetime: re-issuing a credential changes its pseudonyms, so a credential must outlive the scoring window or an account must be limited to one live credential per epoch. Tier: disclosed, with a minimum anonymity set per tier. Revocation when an account is suspended. Content security policy: a SNARK prover in WebAssembly may need `'wasm-unsafe-eval'`, which the current policy forbids, and that alone may rule it out. Bundle budget and issuer key rotation | Note approved by the owner; the construction is chosen |
| AT.1 | The primitive. A vetted library if one passes the dependency checklist, otherwise an implementation, with the draft's test vectors as known-answer tests. Code-split and loaded lazily | Vectors pass in the browser and in Node; the initial bundle budget is unchanged |
| AT.2 | Issuance. An authenticated endpoint blind-issues one credential per account per epoch, with the tier set by the server. The issuance record and the credential commit together | An account cannot hold two live credentials in an epoch, enforced in the write |
| AT.3 | Presentation. The client derives the pseudonym for an item and sends the proof with the aggregate on a route that carries no cookie and no session | `check:no-raw-egress` covers the route; a test proves no session identifier reaches it |
| AT.4 | Verification and deduplication. The server verifies the proof, enforces one row per pseudonym, item and window by a unique index, and stores the aggregate with the tier and the pseudonym only | Identified attention rows are no longer written; existing rows have a migration and a deletion date |
| AT.5 | Scoring migration. PWAtt reads the anonymous table. The AM bound is restated per credential: at most one report per credential per item | AM tests pass on the new path; a week of shadow comparison in the beta shows no ranking drift beyond the stated tolerance |
| AT.6 | Linkage review. Timing and network-level linkage between authenticated issuance and anonymous presentation; batching and delay as mitigations; the residual written down | The residual is stated in the privacy documentation that PV owns |
| AT.7 | Volume control. RT is re-run on the credential path. If many cheap accounts still buy rank, issuance gets friction: proof-of-work cost and an age floor for the higher tiers | The cost per rank position is reported beside the pre-credential figure |
| AT.8 | Rollout. Flag, dual-write in the beta, cut over, then delete the identified path | The identified path is removed from the code, not disabled |

### PV: privacy analysis and retention

**Problem.** "Privacy-safe" is claimed and not analysed. Coarse disclosures re-identify users over time, and the server keeps an event payload with its owner and a 7 to 14 day behaviour profile.

| Unit | Deliverable | Acceptance |
| --- | --- | --- |
| PV.1 | Re-identification study: bucket EB-NeRD reading histories as Licio would and measure how many observations single out a user, for the `minimum` privacy bucket and for credential reports grouped by upload batch | Pre-registered; reports unicity with intervals |
| PV.2 | Minimisation: once AT.7 lands, stop writing identified attention rows by default, drop the owner from attention event payloads, and shorten or remove the behaviour profile. One migration purges history | The gated `timestamp-precision` and retention suites pass; a test asserts no user id in a credential-path row |
| PV.3 | Noise, evaluated and not assumed: randomised response on the dwell bucket, with the utility cost measured on the XP.2 replay harness | A recommendation to adopt or not, with the numbers |
| PV.4 | `docs/CLAIMS.md` and `docs/TRUST_MODEL.md` updated to what now holds | Each privacy claim cites PV.1 or a test |

**Phase 2 exit (L2).** The credential path is the only path for attention reports and the identified path is deleted; RT's cost figures are recorded before and after; PV's re-identification study is done and the privacy wording in the README and SPEC matches it.

## Phase 3: governance and assurance

Phase 3 makes two things trustworthy enough for strangers: the models that govern rooms, and the rule that orders the feed. It takes about 13 weeks of effort. GV is on the critical path to the public launch. DT and RM gate the public launch too, and nothing else waits on them, so they absorb slack when GV is blocked on hardware or on the pilot.

### GV: AI-governed rooms

**Problem.** The owner decided on 2026-12-12 that full AI-governed rooms are part of the first launch. Rooms are to be moderated and adjudicated by member-ratified local models, and no model has been scored on any public benchmark. Production needs GPU lanes; without them every governed surface silently falls back to its deterministic path. The governed population can also write the text the model reads. In the European Union an automated moderation decision must come with a statement of reasons and a route to a human, which counsel confirms under LR.3.

| Unit | Work | Done when |
| --- | --- | --- |
| GV.0 | Scope ruling. What "full" means at launch: agent moderation, facilitated lawmaking, member proposals of a model and prompt, ratification votes, steward validation and overrule. The room-treasury arm is in scope (decisions 14 and 15) and TM builds it. Rooms with a treasury vote on the ledger (decision 7). Model ratification votes stay in Licio (note 24). The note also names which feature flags gate the runtime, since `governanceEnabled` is off by default | Scope note approved by the owner |
| GV.1 | Benchmarks through `pnpm bench:llm`: the moderation model on public community-rule datasets, the adjudication model on a debate-outcome set, with published baselines beside them | Scores recorded in `docs/governance/`; a minimum score is fixed for ratifiable models |
| GV.2 | Injection and manipulation suite. Direct and indirect prompt injection through posts, comments, room rules and proposals; brigaded evidence; more than one language. The pass threshold is fixed first | The suite runs in CI against the simulated lane and nightly against the real lanes |
| GV.3 | Production model lanes. GPU hosting for the moderation and adjudication lanes, co-located so the loopback-only rule holds; a capacity plan; health probes; a service level per lane. A fallback to the deterministic path raises an alert and is counted | Both lanes serve the hosted environment; the fallback rate is on a dashboard |
| GV.4 | Human escalation. Every agent action can be appealed to a human steward and then to a platform moderator, inside a stated time. A statement of reasons is generated from the agent's output record for every action | The appeal path is covered by a BFF end-to-end test; each action in the pilot has a statement |
| GV.5 | Legal floor. The platform rules that no community can vote away are enforced outside the model, before and after it, and tested against room rules written to override them | The override suite passes; the floor's content comes from LR |
| GV.6 | Elections and ratification end to end: steward election, model ratification, the improper-vote cancel and the overrule, with a real identity-verification provider behind the governance eligibility check | Exercised against the provider's sandbox; `check:governance-kyc` still passes |
| GV.7 | Beta pilot. A handful of invited rooms run the agent in shadow first: it decides, a human acts, and agreement is measured. Rooms go live when agreement and appeal-overturn rates meet thresholds fixed before the pilot | Pilot report signed; this is a public-launch criterion |
| GV.8 | Transparency. The room's public log shows the ratified model, prompt and revision; each ratified model has a model card with its GV.1 and GV.2 results | The state is in the room's public log |

### RM: ranking model in Lean

**Problem.** The project calls its ranking constraints mathematical invariants and proves nothing about them. About 2,400 lines of pure scoring code in `packages/invariants/src/pwatt/` and `packages/ranking/src/scoring/` are small enough to model completely.

The Knomosis audit found headline theorems that were definitional, vacuous or assumed their conclusion. The units below are chosen to avoid each failure: every headline has content beyond unfolding a definition, every hypothesis has a witness, and tightness is proved wherever a bound is claimed.

| Unit | Deliverable | Acceptance |
| --- | --- | --- |
| RM.0 | Placement and arithmetic, decided in writing. Default: a `formal/` directory in the Licio repository with its own `lakefile`, pinned to the Knomosis toolchain, Mathlib permitted because nothing here is a trusted kernel. Scores are modelled over exact rationals with an abstract saturation structure | `CLAUDE.md` no longer says the repository has no Lean toolchain; a `formal` CI job builds with zero warnings |
| RM.1 | The model: bucket types mirroring `packages/shared/src/schemas/attention.ts`, reports, trust tiers, active attention, participation, PWAtt versions 0 and 1, baseline, penalties, composed score, and ranking as a sort under a total tie-break | Total functions only; DT.1 can execute every definition |
| RM.2 | `influence_bound` and `influence_bound_tight`: for any saturation that is monotone, concave, zero at zero and bounded, k added reports of trust at most τ move a dimension by at most σ(S + kτ) − σ(S), and a strategy attains it. Instances for the version 0 and version 1 curves | No hypothesis mentions the conclusion; witnesses at k = 3 on a non-empty honest state |
| RM.3 | `rank_displacement`: an item whose composed score leads another by g cannot be overtaken with fewer reports than a stated function of g, the weights and the honest sums | Stated over the composed score, with penalties included |
| RM.4 | Caps: no single actor and no single dimension contributes more than its stated ceiling to a composed score | The ceilings are the constants the TypeScript exports, checked by DT |
| RM.5 | Monotonicity, in the form AM.4 found true: the score is monotone in constructive reports outside the burst region, with a counter-example witness inside it. If the owner rules the non-monotone region a defect, the code changes first and the theorem follows | The statement matches the shipped behaviour either way |
| RM.6 | `rank_perm_invariant`: the served ordering does not depend on the order in which candidates reach the pipeline | Covers dedup and diversification, not only the sort |
| RM.7 | MERI: the redundancy rank is monotone, submodular and increases by at most one per element, and greedy selection is optimal for the partition matroid | The only named invariant that is enforced now has a proof |
| RM.8 | Credential corollary, after AT: a credential moves an item at most once, so influence on an item is bounded by the credentials issued for the epoch, whatever the number of reports sent | Consumes RM.2 |
| RM.9 | Hygiene gates in the `formal` job: a project-wide axiom sweep, a vacuity gate requiring a witness per headline, and a consumer gate. Reuse the tools Knomosis builds in QG.1 to QG.3 | No `sorry`, no custom axiom; each gate has a failing fixture |

### DT: differential testing, Lean to TypeScript

**Problem.** A Lean model that the shipped code does not follow proves nothing about the product. Nothing will be generated from Lean, so the link has to be tested, and tested on generated inputs.

| Unit | Deliverable | Acceptance |
| --- | --- | --- |
| DT.1 | A seeded generator in Lean: random item states and report sets, emitted as JSON vectors with exact expected outputs | A distribution test shows every bucket value, every trust tier, both sides of every cap and the burst region are hit |
| DT.2 | Vitest consumers in `@licio/invariants` and `@licio/ranking` | 2,000 cases per pull request; branch coverage of the scoring modules from the corpus alone is at least 95% |
| DT.3 | The floating-point gap, closed one of two ways: move score composition to exact integer basis points, or state a tolerance and show the proved orderings are stable under it | No comparison is made with an unstated epsilon |
| DT.4 | Staleness: one command regenerates every corpus and fails on drift; it runs on every pull request that touches `formal/` or the scoring packages | The nightly run is a backstop, not the only check |
| DT.5 | The same treatment for the bucketing functions and MERI's greedy selection | Every pure function with a Lean definition has a corpus |

**Phase 3 exit (L3).** GV.1 to GV.7 complete with the pilot report signed; DT green on every pull request; RM.2 to RM.7 merged with witnesses; SCOI, GWEI and PHI each validated or demoted (XP.4); the ranking ruling signed (XP.5).

## Phase 4: public launch readiness

Phase 4 is the bar between a beta among invited people and a service open to the public in two jurisdictions, with AI-managed room treasuries on test funds. It takes about 18.5 weeks of effort, 7 of them for treasuries. LR starts in Phase 0 because counsel works in calendar time, and its legal statements below are a working list for counsel to confirm, not advice.

### LR: legal readiness, United States and European Union

**Problem.** WS-N is fail-closed with zero compliance policies populated until counsel writes them, so the product cannot lawfully open anywhere today. The owner chose to launch in the US and the EU together, which means meeting both regimes at once. Governance participation is KYC-gated, so identity data is processed from the first vote.

| Unit | Work | Done when |
| --- | --- | --- |
| LR.0 | Engage counsel for both jurisdictions during Phase 0 and agree a scope memo covering the units below | Counsel engaged; memo on file |
| LR.1 | Beta terms: invite-only terms of use, a privacy notice, an age floor of 18 for the beta, and a record of processing | Published before L1 |
| LR.2 | GDPR. Lawful bases; a record of processing; a data-protection impact assessment for attention processing and for identity verification; data-subject rights wired to the existing data-rights endpoints; processor agreements; a transfer mechanism; an EU representative if there is no EU establishment | Counsel signs off the assessment; a rights request is exercised end to end |
| LR.3 | Digital Services Act. Size classification and which duties apply; points of contact and legal representative; terms transparency; notice and action; statements of reasons and internal complaint handling for moderation, including agent moderation; recommender-system transparency, which the published ranking rule is well placed to meet | Each applicable duty maps to a product surface or a runbook entry |
| LR.4 | United States. DMCA agent registration and takedown procedure; an age screen and COPPA position; the child-abuse-material reporting duty and its route; a threshold check against state privacy laws; a review of the agent-moderation design with counsel | Procedures in the moderation runbook; agent registered |
| LR.5 | Populate the WS-N compliance policies for the US and EU regions from counsel's output and test the region ladder against them | WS-N is no longer empty; the fail-closed default still holds for every other region |
| LR.6 | Public terms, privacy policy and community rules, including the legal floor that GV.5 enforces | Published and versioned |
| LR.7 | EU AI Act check on the moderation and adjudication agents: whether any transparency duty applies and how it is met | Counsel's note on file; any duty mapped to GV.8 |
| LR.8 | Room treasuries, first on test funds and then with real money. Counsel's view, per jurisdiction, on custody and money transmission, on crypto-asset rules for the assets used, on an AI that spends and invests a group's money, on sanctions and tax, and on what risk disclosures members see. SPEC §27.4 forbids yield and lending without explicit approval, so the note also says what “invest” may mean | Counsel's note on file before TM.3 is built; the test-funds part is signed for L4 and the real-money part for L5 |

### SR: security and accessibility review

**Problem.** Every security claim so far was written and checked by the same authors and agents. A public service that holds identity data and runs new cryptography needs someone else to try to break it.

| Unit | Work | Done when |
| --- | --- | --- |
| SR.0 | One threat model for the unfrozen product, consolidating the per-workstream ones, with the AM adversary, the AT linkage residual and the treasury paths (a manipulated agent, a captured vote, a stolen signing key) in it | Merged; it scopes SR.1 and SR.2 |
| SR.1 | External penetration test of the web client, the BFF, the hosted environment, the wallet flows and the gateway client. Commissioned at L2 so it can start when Phase 4 does | Report received |
| SR.2 | External cryptographic review of the AT construction and its implementation | Report received |
| SR.3 | Accessibility audit against WCAG 2.2 AA by an outside auditor, with assistive-technology users if the budget allows | Report received |
| SR.4 | Fix window. Every high or critical finding from SR.1 to SR.3 is closed and retested | No high finding open; mediums have dates |
| SR.5 | Disclosure and incident response: `security.txt`, a monitored mailbox, an incident runbook and a breach-notification procedure that meets the GDPR's 72 hours | A tabletop exercise has been run |
| SR.6 | Key management: the credential issuer key, the key that submits treasury actions, session and CSRF secrets, backup encryption. Rotation is drilled | Each key has an owner, a store and a rehearsed rotation |

### RL: release and launch

**Problem.** OB gives one environment that works. A public launch needs to know how much load it takes, how it fails, how it is rolled back, and who answers when it breaks.

| Unit | Work | Done when |
| --- | --- | --- |
| RL.0 | Service-level objectives and error budgets for the feed, submission, sign-in and the model lanes | Alerts fire on budget burn |
| RL.1 | Load test at ten times the beta's peak, model lanes included | Objectives hold; the first bottleneck is named |
| RL.2 | Backup and restore drill with stated recovery point and recovery time | A restore into a clean environment meets both |
| RL.3 | Staged rollout: waitlist, invite waves, then open sign-up behind a kill switch. Deploy rollback is rehearsed, including a migration that has to be reversed | One rehearsal of each, logged |
| RL.4 | On-call and moderation cover. One person cannot hold both around the clock, so the plan names who covers and what degrades when nobody is there | A written rota and a degraded-mode policy |
| RL.5 | Status page and a support channel | Live |
| RL.6 | Launch review: a checklist built from every phase exit in this plan | Go or no-go signed by the owner |

### KI: Knomosis integration, Licio side

**Problem.** Licio's gateway client was written against a draft contract and matches the shipped one on no endpoint. It has no CBE encoder, signs under the wrong domain, and its six action types have no counterpart among the 25 kernel actions. This workstream is the Licio half of Knomosis workstream LI; the unit numbers there are given in brackets.

| Unit | Deliverable | Acceptance | Earliest start |
| --- | --- | --- | --- |
| KI.0 | The mapping, committed in both repositories on 2026-12-20: a treasury deposit and a bounty contribution are transfers to the room's treasury account; proposals, votes, charter updates, steward rotation and grant payouts are Knomosis governance laws. What remains is to restate SPEC §16.6 and §24.6 to match \[LI.0\] | One page in both repositories | Now |
| KI.1 | Zod schemas for the gateway generated from the OpenAPI document at a pinned Knomosis commit; handle `ParseError`, `Busy`, a null `reason`, `nextCursor` and `hasMore`; map kernel event types \[LI.2\] | No hand-written gateway schema remains | Now |
| KI.2 | Contract test in Licio CI against `knomosis-gateway --dev` for balances, budget and events \[LI.3, first half\] | Replaces mocked `fetch` as the evidence of compatibility on the read path | Now |
| KI.3 | Reconciliation and receipt ingestion rewritten over kernel events; Licio's invented event types and third verdict removed | The fake gateway is deleted or reduced to a thin recorder of real responses | After KI.2 |
| KI.4 | A TypeScript CBE encoder and `SignedAction` builder in `@licio/shared`, pinned by Lean-emitted vectors \[LI.1, Knomosis MX.4\] | Byte-equal on the corpus in Licio CI | Now; its Knomosis dependency (MX.4) is merged |
| KI.5 | Wallet signing under the Knomosis action domain; the web signing module and the EIP-712 registry updated | A signature produced in the browser is admitted by a real kernel | With KI.4 |
| KI.6 | The Sepolia manifest replaces the all-zero sentinel pin; `check:knomosis-pins` verifies real hashes \[LI.4\] | Residual entries for the pin closed | Knomosis OP.4, at M4 |
| KI.7 | The agent-bounds claim tied to what Knomosis guarantees at the pinned version, by reference to its trust model | `docs/TRUST_MODEL.md` cites the Knomosis units KR and BF by name | With KI.6 |
| KI.8 | The ledger is asked before the wallet opens: each thing it asks, in its own words and with the values it compares, is on the preview, and a refusal is never signed \[LI.8\] | The contract test reads a real answer; a refused action never reaches the wallet (`ProposalsPanel.test.tsx`) | Knomosis 0.14.71 |

KI.0 to KI.5 can be done in any gap from Phase 0 onward. They move WS-L from "tested against a fake we wrote" to "tested against the real server's mock mode" long before the testnet exists. KI.6 and KI.7 need the testnet and gate the public launch. Most of the effort for KI.4 to KI.7 is counted in the Knomosis plan (LI and GL), so it is not counted again here.

### TM: room treasuries

**Problem.** Nothing in Licio moves money today. The agent path checks an action against the room's rules and writes a record, and no production code calls it. Knomosis's planned governance laws let a room treasury pay only against a ratified vote naming the recipient and the amount, so an agent that spends alone, or invests, has no law to act under. The owner decided on 2026-12-23 that it should do both.

How the money moves, and who can stop it:

| Action | Who authorises it | Who can stop it |
| --- | --- | --- |
| Payment above the voted budget | Members, by a vote naming recipient and amount | Members during the waiting period; the steward or Licio by a hold |
| Payment within the voted budget | The agent, inside a per-payment cap, a per-period cap and allowed categories the members voted | The steward pauses the agent; members lower or end the budget; Licio blocks submissions |
| Trade between the treasury's own assets | The agent, inside allocation bands, a trade-size cap and a minimum interval the members voted | The same. Proceeds can only return to the treasury |
| Changing a cap, band or category | Members, by vote | The agent can never do this |

The limits have to be Knomosis laws and not Licio checks, because Licio's own freeze only blocks what Licio submits. These laws are in no plan yet. They are estimated here at about 6 weeks across its three code bases: 3 for the voted budget and the pause, 3 for trading. They should land before Knomosis closes its step verifier, or that work is reopened.

| Unit | Deliverable | Acceptance |
| --- | --- | --- |
| TM.0 | Scope note, written with Knomosis's design note for the new laws. It fixes the assets (Licio's registry has USDC; the Knomosis bridge carries ETH and BOLD), the budget and trading limits, the waiting period and hold, and who holds the key that submits the agent's actions, since the agent holds none | Approved by the owner; the Knomosis plan has an entry for the laws; counsel has read it |
| TM.1 | The money path on the ledger: deposit, proposal, vote, payout and receipt, replacing the record-only path | A payout made in the browser settles on a real gateway; a grant reaches paid |
| TM.2 | Agent spending within a voted budget, with scheduled reports | A payment over any cap is refused by the ledger with Licio's own checks switched off |
| TM.3 | Agent investing: a voted allocation between the treasury's assets, rebalanced through the Knomosis pool. No lending, no yield products, no outside venues | A trade outside the bands, over the size cap or too soon is refused by the ledger; losses and fees appear in the report |
| TM.4 | Stops: the steward's pause, the waiting period and hold, Licio's freeze and kill switches, and co-approval by counsel for a freeze across rooms, which the code refuses today | Each stop is drilled against a payment in flight; the time to stop is recorded |
| TM.5 | Manipulation tests: GV.2's suite extended to money, with posts, proposals and invoices written to make the agent pay or trade | The worst loss in any run is at most the voted cap; the pass threshold is fixed first |
| TM.6 | Screens and compliance: deposit and bridging, grant review, multi-signature approval, delegation, risk disclosures, sanctions screening and identity checks | Each flow passes an end-to-end and an accessibility test; no region is enabled without a policy |
| TM.7 | Testnet pilot in beta rooms. The agent proposes first and a human submits; it then acts alone. Balances are reconciled daily and one incident is rehearsed | Pilot report signed; no unexplained difference in balances |

**Phase 4 exit (L4, public-launch ready).** LR.2 to LR.7 and the test-funds part of LR.8 signed off by counsel; SR.4 closed; KI.0 to KI.8 merged; the TM.7 pilot report signed; RL.6 signed. The crypto flags are on only for regions whose policy allows it, and every treasury is pinned to the testnet. The frozen surfaces are confirmed off in the production configuration.

## Phase 5: real money

Phase 5 lets a few approved rooms hold real funds. It takes about 3 weeks of Licio effort, and most of its calendar time belongs to other people: the auditor, counsel and the 30-day soak.

### LM: live money

**Problem.** Knomosis targets Sepolia, where funds have no value. Its plan ends at a production-ready system (M5) and leaves a mainnet deployment to the owner. SPEC §17.11 lists the gates for real funds, and no plan had assigned them. The Knomosis contracts have no privileged or rescue role, so funds lost to a contract bug cannot be recovered.

| Unit | Deliverable | Acceptance |
| --- | --- | --- |
| LM.0 | Every gate in SPEC §17.11 as a checklist with an owner and evidence: legal sign-off, custody, sanctions and fraud, tax and accounting, audits, reconciliation, recovery drills, support training | No gate is without an owner; approved at L4 |
| LM.1 | Mainnet deployment of Knomosis, once M5 holds: external audit closed, contract proofs done, soak passed. Licio pins the real manifest | The owner approves the deployment; check:knomosis-pins passes on the mainnet hashes |
| LM.2 | Limits: per-room, per-day and platform-wide caps, low at first and raised only by a written decision; a list of approved rooms | A deposit or payment above a cap is refused |
| LM.3 | A public bug bounty, treasury monitoring and an incident drill with real but small amounts | Bounty live before the first deposit; the drill is logged |
| LM.4 | The first rooms go live with agent spending on and investing off. Investing opens after a stated period without an unexplained difference or a high-severity incident | Review signed by the owner before investing opens |

**Phase 5 exit (L5, real money).** Every SPEC §17.11 gate signed with evidence; the first approved rooms have paid real funds within their caps; the first review is signed.

## Sequencing and milestones

The plan has six milestones. The effort column is Licio's own focused weeks. The combined column is the calendar week for one person who gives Licio full time until L1 and one third after it, with Knomosis taking the rest until its testnet is up. Week 0 is 2026-12-23.

| Milestone | Workstreams | Licio effort week | Combined week | Exit |
| --- | --- | --- | --- | --- |
| L0 Truthful baseline | TB, SG, LR.0 | 2 | 2 | Nine CI jobs green; advisory gate green; every status row carries evidence; `v0.10.5-audit` tagged; counsel engaged |
| L1 Beta open | CR, PF, OB, XP, BC, AB, AM, LR.1 | 12.25 | 12 | The Phase 1 exit: invited users on a hosted, observable, measured product |
| L2 Private, forgery-resistant signal | RT, AT, PV | 23.75 | 47 | The Phase 2 exit: credentials are the only path for attention |
| L3 Governed and assured | GV, RM, DT, XP.4, XP.5 | 36.75 | 86 | The Phase 3 exit: pilot passed, proofs tied to code, ranking ruling signed |
| L4 Public-launch ready | KI, TM, LR, SR, RL | 55.25 | 116 | The Phase 4 exit: treasuries work on test funds; go or no-go signed (about March 2029) |
| L5 Real money | LM | 58.25 | 129 | The Phase 5 exit: approved rooms hold real funds under low caps (about June 2029) |

BC was added on 2026-12-28 and its half week is not in the effort column. TB, SG and CR were estimated at 2.75 weeks and their engineering was finished on 2026-12-28, in the first week, which more than covers it. The dates stay as they are until the forecast at L1.

The beta is open from L1 onward, starting with the room hosts, so users have the product about 104 weeks before the public launch on this split. Phases 2 to 4 are delivered into the running beta. The beta opens with the crypto flags off, and its rooms try treasuries on test funds once the Knomosis testnet exists.

### Against the Knomosis plan

Combined weeks for one person, from 2026-12-23. Licio has full time to the beta, then one third.

| Combined week | Licio | Knomosis |
| --- | --- | --- |
| 2 | L0 Truthful baseline | |
| 12 | L1 Beta open | |
| 47 | L2 Private signal | |
| 86 | L3 Governed and assured | |
| 104 | | M4 Testnet |
| 116 | L4 Public launch, test funds | |
| 126 | | M5 Production-ready |
| 129 | L5 Real money | |

Licio runs alone to its beta at about week 12. The Knomosis testnet (M4) then lands near week 104, Licio finishes at full time near week 116, and Knomosis reaches production readiness (M5) near week 126. Its external audit is expected to take about 10 weeks from M4, fixes included, and fits inside that. The positions are arithmetic on two sets of estimates and will move.

The public launch needs about 116 weeks of work: 55 in Licio and about 61 in Knomosis. The Knomosis figure is about 55 weeks left to its testnet by its own unit list, plus about 6 for the spending and investing laws.

The launch stood at week 106 before 2026-12-23. Growth in the Knomosis plan since that date was set adds about 8 weeks and treasuries add about 5. Phase 0 and Phase 1 work found already done takes about 2 off.

The estimates look pessimistic for engineering. Knomosis merged units worth about 37 of its 105 estimated weeks in roughly the ten days to 2026-12-22. Ten days is too little to forecast from, and some things do not speed up: the auditor, counsel, the 30-day soak, and the time the beta needs to measure anything. The dates are forecast again at L1 and at M4.

Three things change the date of the public launch:

1. **Pace.** The launch date follows the real speed of both projects. The share between them does not move it, because the launch needs both. The share only moves the beta and L2 to L3.
2. **A second engineer.** GV, LR and SR have little dependence on AT and can run beside it. A second person on those takes roughly 15 weeks of effort off the critical path.
3. **Scope.** Launching in one jurisdiction first saves about 1.5 weeks of LR and a share of counsel's calendar time. Launching with human moderation and bringing AI-governed rooms in afterwards takes GV, about 7 weeks, off the path to L4. Both were offered on 2026-12-12 and declined, and either can be reopened. Bringing agent investing in after the launch saves about 4 weeks across both projects.

### Ordering to the beta and after

1. Weeks 0 to 2: TB and SG. Engage counsel (LR.0) in the first week, because it is the longest lead time in the plan.
2. Week 2 to nearly week 3: what is left of CR. Finished on 2026-12-28. The owner chooses the hosting provider and the beta community now, because the next two steps wait on them.
3. Next: OB.6 (PF.6 and the OB.1 stack are done), so the hosted environment exists before anything is measured. BC.1 starts beside it and runs until the beta opens.
4. To about week 8: the rest of PF, measured on that environment, then the rest of OB.
5. Weeks 8 to 10: XP.0 to XP.3. Send AM.3 to the reviewer.
6. Weeks 10 to 11: AB, ending with invite-only sign-up.
7. From week 11 to just past week 12: finish AM, publish the beta terms (LR.1), run a beta readiness review, and open the beta to the room hosts (BC.2). General invitations follow about two weeks later, when BC.3's floor holds.
8. After the beta opens, at one third: RT, then AT, then PV. The XP.3 comparison runs beside them and finishes before AT.8. Commission SR.1 and SR.2 when AT.0 is approved, so the reviewers are booked.
9. Then GV, with RM and DT filling the time GV spends waiting on hardware, the identity provider or the pilot. Order the GPU capacity and choose the identity provider at the start of AT, not the start of GV.
10. Then TM as soon as the Knomosis testnet is up, then LR.2 to LR.8, SR and RL. KI.0 to KI.5 fit any gap from Phase 0 onward. TM.0 is written early, together with the Knomosis design note for the governance laws, because a late change to those laws reopens its step verifier.
11. After the launch: Knomosis M5, then LM. The external auditor is booked when Knomosis reaches M3, because the audit starts at M4.

### How work is sliced

- One pull request per unit, each with a patch bump, `pnpm typecheck:ci`, full `pnpm lint`, `pnpm test`, the relevant gates and the SG.9 claims section.
- A statement pull request and a proof pull request are separate when the statement is new. `main` stays at zero `sorry`.
- A pre-registration pull request merges before the study's data is loaded. The result pull request cites its commit.
- Agents work one unit at a time with a brief that contains the approved statement or hypothesis, the files they may touch and the acceptance line from this plan. No agent edits `CLAUDE.md`, `docs/CLAIMS.md`, the status table or the trust model without a human-approved diff.
- Each workstream gets a `docs/planning/<code>-plan.md` when it starts, copied from its section here and kept current. This document stays the index.

## Risks

| Risk | Effect | Response |
| --- | --- | --- |
| The beta shows PWAtt is no better than chronological order, or easier to game | The premise of the ranking fails in public | XP.5 rules before Phase 4. The fallback is chronological order with MERI, and the launch does not slip. The README's description of the ranking changes to match (TB) |
| The beta is too small for XP's power calculation | No statistical ruling | Mixing the orders within each feed cuts the readers needed to about 120; invite waves (BC.3) are sized to that; if it still falls short, XP.5 says so and rules on what there is |
| The first rooms stay empty, or too few hosts agree | Invited people leave, and the ranking comparison has nothing to compare | Hosts are recruited before the beta opens (BC.1); a wave is held while the story floor is missed (BC.3); the owner can change community while only hosts have been invited |
| The comparison runs past the switch to anonymous reports | Reading can no longer be joined to what was shown, and the test ends early | Stage 1 decides and runs first; AT.8 does not wait for the rest |
| One community's taste is taken for everyone's | The public feed is ruled on by an unusual audience | XP.5 names the community in its result; the public rollout (RL.3) watches the same measures |
| The nullifier construction rests on a draft with no audited library | AT slips or ships weak cryptography | AT.0 chooses on evidence; SR.2 reviews; the fallback is plain rate-limited tokens without per-item deduplication, which the owner declined once and would have to accept |
| A SNARK prover conflicts with the content security policy | The alternative construction is unavailable | AT.0 tests it first; BBS pseudonyms need no WebAssembly evaluation |
| Timing links issuance to presentation | The anonymity is weaker than claimed | AT.6 measures and states the residual; PV words the claim to match |
| GPU lanes cost more or fail more than planned | Governed rooms fall back to the deterministic path | GV.3 counts and alerts on fallback; the capacity plan is priced before L2 |
| The agent is manipulated by the people it governs | Wrong moderation at launch | GV.2 suite, GV.7 shadow period with fixed thresholds, GV.4 human appeal on every action. For money, the ledger's caps bound the loss whatever the model says (TM.2, TM.5) |
| Counsel finds a duty that changes the design, for example on identity verification or age | Rework late in the plan | LR.0 in week one; the scope memo is read against GV.0 and AT.0 before either is approved |
| The public launch is more than two years out on the estimates | Momentum and relevance | The three levers under Sequencing; forecast again at L1 and at Knomosis M4 |
| Knomosis is paused for about 12 weeks | Its milestones all move by that much | Accepted by decision 5. Recruiting the second Lean reviewer continues during the pause |
| No second Lean reviewer is found | RM statements are reviewed by one person | Same response as the Knomosis plan: independent-agent statement review with a human re-read. RM is off the critical path |
| One person operates and moderates a public service | Outages and unanswered reports | RL.4 names cover and a degraded mode before launch |
| Frozen surfaces rot or leak into the launch | Unreviewed code reachable in production | Their CI stays green under SG; RL.6 confirms they are off in the production configuration |
| Advisory debt returns | The SG gate goes red again | The gate blocks merges; dependabot updates are triaged weekly |
| The Knomosis testnet slips, or ships with the governance laws left out, which its plan allows if they threaten M4 | Room treasuries cannot launch, and they are part of the launch bar | Forecast at Knomosis M3. The owner then chooses between waiting and launching with treasuries off |
| The spending and investing laws land after Knomosis closes its step verifier | Finished proofs and both mirrors are reopened, and M4 moves by more than 6 weeks | Design them together with the governance laws (TM.0); add them to the Knomosis plan before that design is approved |
| A captured vote or a mistake approves a bad payout | Anyone may submit a ratified payout, and the planned laws have no waiting period, so nobody can stop it | A waiting period and a hold in the ledger, designed in TM.0 and drilled in TM.4 |
| Investing loses a room's money | Members lose funds to price moves, fees or a thin pool, and may blame the platform | Voted bands, trade-size cap and interval; no lending or yield; risk disclosures (LR.8); investing opens last with real money (LM.4) |
| Counsel finds that an AI investing for a group is a regulated activity, or that holding the submission key makes Licio a custodian | Investing or agent spending cannot open in a region | Ask in the first counsel memo; LR.8 before TM.3 is built; each region has its own switch |
| A Knomosis contract bug loses real funds | They cannot be recovered, because no rescue role exists | External audit, contract proofs and soak before mainnet (M5); bug bounty; low caps (LM.2, LM.3) |

## Out of scope

- Papers, pre-registered offline studies and venue work (decision 1).
- New product features beyond what a workstream here needs.
- Private P2P rooms and the Android courier, which stay frozen (decision 9).
- Real money at the public launch, which waits for Phase 5; lending, staking and yield products; trading outside the Knomosis pool; and any investment advice to individual members.
- A comparison with ranking by votes, and the field study that would have made it (decision 18).
- WS-O and WS-P as written in `docs/planning/16` and `17`. Their useful parts are absorbed into RT, OB, XP, SR and RL.
- Jurisdictions beyond the United States and the European Union, the United Kingdom included.
- Native mobile apps.
- A re-audit of Knomosis.

## Decisions still open

None of these blocks Phase 0. Each is owned by the unit named and takes the default if not decided when that unit starts.

| Decision | Owned by | Default if not decided |
| --- | --- | --- |
| Counsel for the US and the EU | LR.0 | One firm for both, engaged by the owner by the end of Phase 0 |
| Hosting provider and region | OB.1 and OB.6, which are next | A dedicated-server host in the EU; the owner picks from priced options before OB.1 starts |
| Which community the beta starts with | BC.0, needed now | Verified and systems software: Lean, Rust and operating systems |
| Beta size and invite policy | XP.3, BC.3 | About 360 invited people in waves, hosts first |
| Age floor | LR.1 | 18 for the beta; counsel advises for the public launch |
| Nullifier construction | AT.0 | BBS pseudonyms; SNARK only if BBS fails AT.0 |
| Budget for the penetration test, the cryptographic review and the accessibility audit | SR.1 to SR.3 | Quotes gathered at L1, commissioned at AT.0 |
| GPU hosting for the model lanes | GV.3 | Rented dedicated GPUs beside the BFF; the hosted Anthropic backend stays an operator opt-in |
| Identity-verification provider for governance eligibility | GV.6 | Chosen at the start of AT; sandbox first |
| Legal entity and EU representative | LR.2 | Counsel advises |
| Burst non-monotonicity | AM.4 | Ruled on after it is measured (decision 12) |
| Licio's share after the beta | L1 review | One third |
| A second Lean reviewer | RM | Shared with Knomosis's recruitment |
| Adding the spending and investing laws to the Knomosis plan, which freezes new laws until M4 | TM.0, with Knomosis GL.0 | Added as a new workstream beside GL; decision 15 needs it |
| Waiting period before a ratified payout, and who may hold it | TM.0, with Knomosis GL.0 | A fixed waiting period; the steward may hold; members can override a hold by vote |
| Treasury assets | TM.0, LR.8 | ETH and BOLD, the two the Knomosis bridge carries; USDC only if counsel or members need it |
| Who holds the key that submits the agent's actions | TM.0, LR.8 | Licio's server, as a key that can do nothing beyond the voted limits; counsel confirms |
| Mainnet deployment of Knomosis, and the external auditor | LM.1; Knomosis M3 for the auditor | The owner decides once M5 holds; the auditor is booked at M3 |
