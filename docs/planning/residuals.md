# Residual register

<!-- GENERATED from docs/planning/residuals.yaml by `pnpm check:residuals --write`. Do not edit. -->

Every known defect and piece of debt, with the plan unit that owns it and the files that show its state. The evidence is checked in CI: each entry in the YAML names a string its files must contain, so an entry cannot stay as it is once the code it cites changes. Owners are units of [the remediation plan](./23-remediation-plan.md). An `EXT-` entry is a claim that waits for a system outside this repository.

| Status | Critical | High | Medium | Low | Total |
|---|---|---|---|---|---|
| open | 2 | 9 | 16 | 14 | 41 |
| partial | 0 | 0 | 3 | 2 | 5 |
| accepted | 0 | 0 | 0 | 1 | 1 |
| closed | 0 | 15 | 40 | 44 | 99 |

## Open

| Id | Severity | Owner | Finding | Evidence |
|---|---|---|---|---|
| DEC-001 | critical | AT | Attention is self-reported and the cost of a Sybil account is near zero. *Bounded by AM, AT and AB.3. Until then no text may say the ranking resists Sybils.* | `apps/api/src/events/ingest.ts` |
| DEC-002 | critical | XP.5 | The core hypothesis has never been evaluated against a baseline. *The absence was established by search in the audit.* | `docs/planning/23-remediation-plan.md` |
| JUL-041 | high | PF.2 | Feed serving path issues one query per candidate story across four retrievers (~1500 sequential round-trips per /v1/feed request). *Room reads are memoised per serve. The per-story reads remain.* | `apps/api/src/ranking/retrievers.ts` |
| JUL-043 | high | PF.4 | /v1/threads directory scan: three uncached queries per scanned thread, up to 15,000 per page request. *Three reads per scanned thread, one thread at a time, up to 25 batches of 200.* | `apps/api/src/routes/forum.ts` |
| DEC-004 | high | AT.4 | Privacy is coarsening only: the server holds identified, per-story aggregates | `packages/shared/src/schemas/attention.ts` |
| DEC-005 | high | AB.1 | The global sign-up limiter lets one client deny registration to everyone | `apps/api/src/routes/auth-register.ts` |
| DEC-007 | high | OB.1 | No deployment artefacts: no application image, infrastructure definition, runbook, metrics or tracing. *The Compose file covers development services only.* | `docker-compose.yml` |
| DEC-008 | high | PF.2 | Feed serving does not scale as written, and the schedulers run in the API process. *PF.6 owns the schedulers.* | `apps/api/src/ranking/retrievers.ts` |
| EXT-001 | high | KI.6 | Wallet, treasury and room-vote actions have only ever settled on a local Knomosis ledger. *CI already runs the client against the real gateway in demo mode. No testnet deployment exists to run against.* **Waits for Knomosis M4.** Closes when: Knomosis unit OP.4 publishes the Sepolia manifest, `pin.config.json` holds its real hashes, and the Knomosis contract suite passes against that deployment. | `apps/api/src/knomosis/pin.config.json`, `CLAUDE.md`, `README.md`, `docs/knomosis/README.md` |
| EXT-002 | high | TM.2 | The limits on what a room's AI may do with a treasury are checked by Licio alone, and no ledger law enforces them. *Today the AI can only draft a payout, which the members vote on. Spending within a voted budget needs the ledger to hold the limits. The spending and trading laws are in no Knomosis plan yet. TM.0 writes the scope note that puts them there.* **Waits for Knomosis M4.** Closes when: The ledger refuses an agent payment over the voted cap and a trade outside the voted bands, with Licio's own checks switched off. | `apps/api/src/treasury/payout-limits.ts`, `CLAUDE.md`, `README.md`, `docs/governance/README.md` |
| EXT-003 | high | LM.1 | Real-money treasuries rest on a ledger that has had no external audit and has no production deployment. *The crypto flags are off by default and no production deployment is pinned.* **Waits for Knomosis M5.** Closes when: The Knomosis readiness review (OP.8) is signed, its external audit has no critical or high finding open, and Licio pins the mainnet manifest. | `docs/knomosis/audit-scope.md`, `docs/knomosis/README.md`, `README.md`, `docs/treasury/README.md` |
| JUL-049 | medium | PF.2 | The user's 30-day attention history is re-queried three times per feed serve, with no supporting composite index. *Three separate reads per serve, and the only owner index has no time column.* | `apps/api/src/ranking/services.ts`, `packages/db/drizzle/0003_ws_e_events.sql` |
| JUL-050 | medium | PF.5 | MinHash candidate retrieval has no LIMIT — a hot LSH band degenerates the "sub-linear" dedup screen | `apps/api/src/ingestion/drizzle-ingestion-stores.ts` |
| JUL-063 | medium | WS-S | The §15.3.2 announce-jitter, cover-record and risk-tier discovery mitigations have no runtime consumer, so the rendezvous server sees an exact, un-decoyed, synchronized per-room online-device count. *Only the package and its own test use the mitigations. Frozen with WS-S; it closes before any other work when WS-S restarts.* | `packages/private-p2p/src/sync/rendezvous.ts` |
| JUL-068 | medium | CR.3 | POST /v1/auth/register is an account-existence oracle: the duplicate-email branch returns the same body but omits the session cookie the new-account branch sets. *The body and the timing match. Only a new account receives a session cookie, so the two answers still differ.* | `apps/api/src/routes/auth-register.ts` |
| JUL-112 | medium | AM | The MFCI cheap-intake statistic is window-global but attributed to the flagged item. *Needs the MFCI definition to rule on attribution.* | `apps/api/src/invariants/services.ts` |
| JUL-119 | medium | CR | Some cursor parameters accept any string, so a malformed cursor silently restarts pagination. *Each decoder needs its grammar written as a schema first.* | `apps/api/src/routes/forum.ts`, `apps/api/src/routes/rooms.ts` |
| DEC-010 | medium | CR.1 | Ingest is not atomic: an event row can exist with no aggregate row | `apps/api/src/events/ingest.ts` |
| DEC-011 | medium | OB.2 | Migrations cannot be regenerated from the schema | `CLAUDE.md` |
| DEC-012 | medium | GV.6 | No identity-verification or compliance provider is configured, so governance eligibility has no real check | `CLAUDE.md` |
| CLM-001 | medium | CR.6 | SPEC §5.3 gives eight kinds of contribution their own ranking effect, and scoring is told of three. *A comment scores as an explanation or as low in information, and a correction as a correction. Weights for bridge comments and steward actions exist, and nothing emits either.* | `apps/api/src/forum/contributions.ts` |
| CLM-002 | medium | CR.6 | The context-coherence weight holds 10 to 15% of the PWAtt score and has no input. *Every story loses the same share, so the order is unaffected. It closes when a context-coherence measure feeds the weight in served scoring, before the XP.3 arms run, so that the arms test the formula SPEC §5.4 states.* | `packages/invariants/src/pwatt/profiles.ts` |
| CLM-004 | medium | CR.6 | SPEC §5.3 conditions a report's weight on its reporter's reputation, and no reporter record exists. *The coordination half is built. A wave of reports from new accounts delays enforcement.* | `docs/SPEC.md`, `apps/api/src/moderation/config.ts` |
| CLM-005 | medium | LR.3 | SPEC §5.4 promises readers an explanation of why a story ranks where it does, and none is shown. *The line on the card was removed as a product decision. The Digital Services Act's rules on recommender transparency bear on what replaces it.* | `packages/shared/src/schemas/feed.ts` |
| CLM-007 | medium | XP.4 | The README and SPEC §1 say the invariants bound the feed, and only MERI does. *The rest are computed and logged. Each is promoted on evidence or demoted to a diagnostic by L3.* | `apps/api/src/lib/demo-seed.ts`, `CLAUDE.md` |
| CLM-008 | medium | LR.5 | SPEC §5.5 varies the ranking weights by age group and jurisdiction, and the shipped profiles vary them by neither. *The comment on the evergreen profile says minors always get it. They get the breaking-news profile on breaking stories, because its age-group list is empty and an empty list matches everyone.* | `apps/api/src/ranking/service.ts`, `packages/ranking/src/schemas/profile.ts` |
| TRU-001 | medium | PV.2 | The operator can tie an attention event sent at the Minimum privacy level back to its account for about a week. *The stored event drops the account but keeps its nonce, and the replay key pairs that nonce with a keyed hash of the account that the operator can recompute. The accepted log line also names the account at the moment the row is stored. Closes when neither a stored key nor a log line pairs the account with a Minimum event.* | `apps/api/src/events/ingest.ts` |
| JUL-105 | low | SG | Exports used only inside their own file, reported by the internal-exports survey. *Run the survey for the count. Not a gate.* | `package.json` |
| JUL-106 | low | SG | Unchanged barrel re-exports, reported by the barrel survey, need a decision per barrel | `package.json` |
| JUL-107 | low | CR.6 | The reason-code registry is called versioned but carries no version. *Decide whether an `InvariantOutput` carries the registry version it was validated against.* | `docs/invariants/README.md` |
| JUL-108 | low | CR.6 | The session-path axes (topic, action, time, engagement) are a specification vocabulary the runtime does not use. *Decide whether the axes are the source of the dimension count.* | `packages/invariants/src/pathsig/index.ts` |
| JUL-110 | low | SG.2 | Route pages are measured by the coverage gate but several have few or no tests. *`security.tsx` first, then `privacy-data.tsx`, `profile.tsx` and `auth.tsx`.* | `vitest.config.ts` |
| JUL-113 | low | LR.4 | Block and mute cannot be reached from a comment, because the payload carries only a handle. *Needs a block API keyed by handle. The safety settings page offers both today.* | `apps/web/src/components/safety/SafetyRelations.tsx` |
| JUL-114 | low | CR.6 | `SourceReader` has no extracted source text to show, so reader mode is not mounted | `apps/web/src/components/reader/SourceReader/SourceReader.tsx` |
| JUL-115 | low | CR.6 | `Attachment` and `CitationCapture` are not used by the composers | `apps/web/src/components/composer/ComposerAffordances/CitationCapture.tsx` |
| JUL-116 | low | CR.6 | `SwipeableStoryCard` is not mounted in the feed | `apps/web/src/components/story/SwipeableStoryCard/SwipeableStoryCard.tsx` |
| JUL-117 | low | CR.6 | `ScrollArea` and `SafeArea` are not mounted | `apps/web/src/components/ui/SafeArea/SafeArea.tsx` |
| JUL-118 | low | LR.6 | The plain-language copy review has not been done | `docs/planning/audit-residuals-2026-07.md` |
| CLM-003 | low | CR.6 | SPEC §5.3 lists sharing outside the app as a low-weight signal, and nothing records it. *The absence was established by search. The client has no share control.* | `docs/SPEC.md` |
| CLM-006 | low | CR.6 | SPEC §3.3 lists the context patch as a core object, and no such object exists. *The absence was established by search.* | `docs/SPEC.md` |
| CLM-009 | low | CR.8 | The README says every end-to-end page load is checked with axe, and eight of the 18 suites never run it. *The offline, performance, CSP, key-interoperability and WebRTC suites do not.* | `README.md` |

## Partial

| Id | Severity | Owner | Finding | Evidence |
|---|---|---|---|---|
| JUL-048 | medium | PF.2 | Five identical `stories.listRecent()` scans per feed serve, each transferring the generated tsvector column. *One read per serve now. The read still selects the generated tsvector column.* | `apps/api/src/ranking/retrievers.ts`, `apps/api/src/ingestion/drizzle-ingestion-stores.ts` |
| JUL-095 | medium | CR | `await services.mailer.sendCode(...)` is unguarded on four auth routes — asymmetric with the sibling login route that deliberately fire-and-forgets — so an SES hiccup 500s registration after the account row is already created. *The registration, resend and add-address routes are guarded. The step-up email route still awaits the send.* | `apps/api/src/__tests__/auth-extended.test.ts`, `apps/api/src/routes/auth-credentials.ts` |
| DEC-009 | medium | WS-S | WS-S was launch-blocking with open metadata leaks, and WS-R had two open authorisation bugs. *WS-S left the launch bar and both WS-R bugs are fixed. The metadata mitigations stay unwired.* | `CLAUDE.md`, `packages/lcap/src/__tests__/records.test.ts` |
| JUL-021 | low | CR.8 | smoke.test.ts and routing.spec.ts drop the wcag21aa tag every other spec includes. *`routing.spec.ts` is fixed. `smoke.test.ts` still omits `wcag21aa`.* | `apps/web/e2e/routing.spec.ts`, `apps/web/e2e/smoke.test.ts` |
| JUL-053 | low | PF.5 | /rooms/:roomId/join-requests: unbounded SELECT plus one user lookup per pending request. *Handle lookups are batched. The queue read itself has no limit.* | `apps/api/src/__tests__/rooms.test.ts`, `apps/api/src/forum/drizzle-forum-stores.ts` |

## Accepted

| Id | Severity | Owner | Finding | Evidence |
|---|---|---|---|---|
| JUL-111 | low | SG | The TypeScript 7 native host prints `context canceled` noise on teardown. *Blocked upstream. Revisit when the TypeScript API exposes child stdio control or a reusable host.* | `scripts/ts-source.ts` |

## Closed

| Id | Severity | Owner | Finding | Evidence |
|---|---|---|---|---|
| JUL-001 | high | CR.7 | Delegated voting weight is counted twice when one member splits an `all` and a `type:` delegation across two different delegates. *First fixed in the tally, then removed. Delegation is gone since pull request 231, and the ledger counts one member, one vote.* | `packages/db/drizzle/0132_room_votes_on_the_ledger.sql` |
| JUL-002 | high | CR.7 | Revoking a delegation after the delegate has voted lets the delegator cast the same unit a second time. *First fixed in the tally, then removed. Delegation is gone since pull request 231, and the ledger counts one member, one vote.* | `packages/db/drizzle/0132_room_votes_on_the_ledger.sql` |
| JUL-003 | high | CR.7 | Steward-election turnout denominator is read live at settle | `packages/db/drizzle/meta/_journal.json` |
| JUL-004 | high | CR.7 | WS-M proposal quorum denominator is recomputed at settle | `packages/db/drizzle/meta/_journal.json` |
| JUL-007 | high | CR.2 | WebAuthn `requireUserVerification: true` cannot fail — every test fixture hard-codes the UV flag | `apps/api/src/identity/__tests__/webauthn-user-verification.test.ts` |
| JUL-016 | high | SG.7 | The three WS-S launch-gate real-WebRTC specs are never executed by any CI job. *Runs on every pull request, which is stronger than the scheduled job SG.7 asks for.* | `.github/workflows/ci.yml` |
| JUL-022 | high | SG.2 | `**/index.ts` is an unexplained blanket that removes five entire WS-H invariant implementations — including the anti-gaming detectors — from coverage. *Closed by pull request 228. Barrels are measured too, since they have no statements to miss.* | `vitest.config.ts` |
| JUL-023 | high | SG.2 | `scripts/**` — 15,067 lines of CI static-gate logic with 24 test files — is absent from coverage.include, so the enforcement layer for the project's ABSOLUTE invariants is never measured. *Closed by pull request 228. Two local-model operator tools are left out by name.* | `vitest.config.ts`, `scripts/gate-trees.test.ts` |
| JUL-026 | high | CR.6 | WS-L §28.3 treasury-expansion gate `canExpandTreasury` has zero production call sites — five sibling comments reason about it as if it were live | `apps/api/src/treasury/readiness.ts`, `apps/api/src/__tests__/treasury-governance-foundation.test.ts` |
| JUL-033 | high | SG.3 | Two spellings of the applause denylist: `check:no-applause` misses every snake_case wire field the `check-lcap-schema-egress` list catches | `scripts/check-no-applause.ts`, `scripts/check-lcap-schema-egress.ts` |
| JUL-034 | high | SG.3 | Five hand-rolled `stripComments` beside the parser-based SSOT — the private-p2p gate copy reports the WRONG source line | `scripts/private-p2p-gates.ts` |
| JUL-042 | high | PF.3 | `invariantStore.latest()` has no index supporting its ORDER BY; every call sorts a story's full year of invariant rows | `packages/db/drizzle/0101_invariant_latest_idx.sql` |
| JUL-057 | high | TB.7 | CLAUDE.md claims apps/web loads `@licio/lcap` by dynamic import only and that split gates enforce it; no such gate exists and the tree is full of static value imports | `CLAUDE.md` |
| DEC-003 | high | KI.1 | The Knomosis client matches the real gateway on no endpoint checked. *Closed by pull request 226, which runs the client against the gateway built from the pinned Knomosis commit. The pinned deployment is still local.* | `apps/api/src/__tests__/knomosis-gateway-contract.test.ts`, `.github/workflows/ci.yml` |
| DEC-006 | high | SG.1 | Open high and critical dependency advisories. *`pnpm audit:advisories` reported no finding at or above high on 2026-12-23. The gate runs on every pull request.* | `pnpm-workspace.yaml` |
| JUL-005 | medium | CR.7 | The `reputation_bounded` weight model always resolves weight 0, so every proposal in a room that adopts it is rejected. *Pull request 231 removed the model. A law pack can name no other weight than one member, one vote.* | `packages/governance/src/schemas/law-pack.ts` |
| JUL-006 | medium | CR.7 | A grant with any rejected milestone can never reach `paid`, permanently blocking the recipient's last wallet unlink. *Pull request 231 removed grants with milestones. Each payout is a proposal of its own on the ledger.* | `packages/db/drizzle/0132_room_votes_on_the_ledger.sql` |
| JUL-008 | medium | CR.2 | `RedisTokenStore.consume` — the PRODUCTION single-use CSRF path — is never called by any test | `apps/api/src/__tests__/csrf.test.ts` |
| JUL-009 | medium | CR.2 | The per-account auth lockout (429 + Retry-After) is never exercised at any /v1/auth route | `apps/api/src/__tests__/auth-extended.test.ts` |
| JUL-010 | medium | CR.4 | AES-GCM IV uniqueness in draft encryption is never asserted — a fixed nonce would keep every test green | `apps/web/src/offline/draft-crypto.test.ts` |
| JUL-011 | medium | CR | Two of seven all-or-none env groups (EMBEDDING, COMPLIANCE_SCREENING) have no partial-group test | `packages/shared/src/__tests__/env.test.ts` |
| JUL-017 | medium | CR.8 | The frontend-only Playwright suite asserts against 502 'Loading' skeletons — the front-page and Rooms WCAG gates cover no product content | `apps/web/e2e/front-page.bff.spec.ts`, `apps/web/e2e/routing.spec.ts` |
| JUL-018 | medium | CR.8 | The not-found routing test asserts only the app-shell nav, which is present on every route | `apps/web/e2e/routing.spec.ts` |
| JUL-019 | medium | CR.8 | The E2E harness multiplies the WS-S rendezvous rate limits by 50, so the private-room specs never meet the production budgets. *The harness still relaxes the budget. The production values, and the refusal to relax them in production, now have their own suite.* | `apps/api/src/__tests__/private-rendezvous.test.ts` |
| JUL-027 | medium | CR.6 | WS-M §28.3 gate `canExpandWsmTreasury` is dead while `readiness.ts` re-implements its predicate inline | `apps/api/src/treasury/readiness.ts` |
| JUL-028 | medium | CR.6 | Four moderation-console client calls with live server routes are unreachable from any UI — the console cannot assign a case, revert an action, set reviewer status, or export the audit | `apps/web/src/components/moderation/ModerationConsole.panels.test.tsx`, `apps/web/src/components/moderation/ModerationConsole.tsx` |
| JUL-035 | medium | SG.3 | Copy-pasted IndexedDB opener lost its `versionchange` fix in the LCAP copy — the memoised connection is never dropped | `apps/web/src/lcap/db.test.ts` |
| JUL-044 | medium | PF.3 | `attentionVelocity` loads a target's ENTIRE invariant-output history to find one previous window | `apps/api/src/events/__tests__/drizzle-event-stores.integration.test.ts` |
| JUL-045 | medium | PF.4 | Comment page fetches the reply forest one parent at a time — 200 queries per /stories/:id/comments request | `apps/api/src/__tests__/forum-comment-page.test.ts` |
| JUL-046 | medium | PF.3 | Admin invariant dashboards full-table-scan `invariant_outputs` into the Node heap | `apps/api/src/__tests__/invariants-admin.test.ts` |
| JUL-047 | medium | PF.4 | `makeAuthorResolver` documents "no N+1 on a 50-row page" but issues one getUser per distinct author | `apps/api/src/__tests__/forum.test.ts` |
| JUL-051 | medium | PF.5 | Treasury scheduler sweeps every room per tick with per-room queries, and one failure aborts the remainder. *The queries per treasury remain, bounded by `WSM_SWEEP_CONCURRENCY`.* | `apps/api/src/__tests__/treasury-services.test.ts` |
| JUL-061 | medium | SR.0 | Tier-2 rendezvous presence proof is not bound to the announcement it rides in, so any member can lift an honest device's cap and evict it from discovery. *Fixed in the frozen plane.* | `packages/private-p2p/src/rendezvous-cap/credential.ts` |
| JUL-062 | medium | SR.0 | `envelope.signature` accepts non-canonical base64url, so 15 byte-distinct envelopes verify for one op and are misreported as a device fork. *Fixed in the frozen plane.* | `packages/private-p2p/src/__tests__/validate-op.test.ts` |
| JUL-065 | medium | CR.5 | validate() binds a checkpoint inclusion proof to the record's room using the UNSIGNED proof.room_id, so any room authority can elevate another room's record to `checkpointed` | `packages/lcap/src/__tests__/validate.test.ts` |
| JUL-066 | medium | CR.5 | reduceThreadProjection accepts an `edit` from ANY author, so a room member can replace another member's contribution content in the deterministic visible projection | `packages/lcap/src/__tests__/records.test.ts` |
| JUL-067 | medium | CR | A `restricted` account can never mint a session, so the WS-J restrict sanction locks the user out of the appeal path the middleware promises them | `apps/api/src/__tests__/auth-extended.test.ts` |
| JUL-069 | medium | CR | POST /v1/ai/summaries/:id/report and /v1/ai/translations/:id/report let one authenticated account insert unbounded rows into the steward review queue | `apps/api/src/routes/ai-governance-public.ts`, `apps/api/src/__tests__/ai-governance-routes.test.ts` |
| JUL-070 | medium | CR | Search cursor `created_at` is validated with Date.parse, which accepts strings Postgres's ::timestamptz rejects — unauthenticated 500 on GET /v1/search | `apps/api/src/ingestion/search.ts` |
| JUL-073 | medium | SG.5 | Turning personalization OFF does not clear the dwell-cap / source-open / traversal trackers, so pre-opt-out attention is uploaded after re-opt-in | `apps/web/src/signals/processor.test.ts` |
| JUL-074 | medium | SG.5 | check:no-raw-egress BFF-import allowlist only matches named imports — a namespace or dynamic import of lib/api evades it entirely | `scripts/check-no-raw-egress.ts` |
| JUL-075 | medium | SG.5 | Gate comment-stripping blanks source from a `/*` inside a string literal to the next `*/`, hiding an egress call in between | `scripts/check-no-raw-egress.ts` |
| JUL-078 | medium | AM | The ranking profile's freshness decay curves — and the §11.5 sensitive-content conservative curve — are dead code for every story that has a stored `freshness_decay` | `packages/ranking/src/__tests__/pipeline.test.ts` |
| JUL-079 | medium | AM | The bounded near-duplicate BFS assigns DIFFERENT cluster keys to members of one connected component, so `meri_max_per_cluster` can be exceeded many times over. *Beyond the walk bounds the key is still an approximation.* | `apps/api/src/__tests__/ranking-surfaces.test.ts` |
| JUL-081 | medium | CR | POST /v1/takedowns is public, unauthenticated and CSRF-exempt but has no body cap, unlike every sibling in that class | `apps/api/src/__tests__/stories.test.ts` |
| JUL-083 | medium | CR | buildReportQueue severity / date-window / status filters are called and never asserted — the moderation queue can drop all three filters and 289 moderation tests stay green | `apps/api/src/__tests__/moderation-review.test.ts` |
| JUL-084 | medium | CR | `countQualifyingByRoomActor(...) >= 0` is the only assertion on the governance-eligibility contribution count, in the only test that exercises its Drizzle SQL | `apps/api/src/__tests__/treasury-integration.test.ts` |
| JUL-086 | medium | CR | DSAR 'oldest first' ordering is asserted with a one-element array, so the ORDER BY is untested | `apps/api/src/__tests__/forum-integration.test.ts` |
| JUL-087 | medium | CR | OfflineBundlePanel private-room tests accumulate real rooms in shared IndexedDB; only the LCAP connection is reset | `apps/web/src/components/lcap/OfflineBundlePanel/OfflineBundlePanel.test.tsx` |
| JUL-088 | medium | CR | Live-Redis latency budget of 5 ms average asserted against a container round-trip | `apps/api/src/events/__tests__/redis-event-stores.integration.test.ts` |
| JUL-091 | medium | PF.7 | Feed and comment images reserve no space — no width/height and no aspect-ratio box on the LCP surface | `apps/web/src/components/story/StoryMedia/StoryMedia.test.tsx` |
| JUL-093 | medium | CR | ~300 `zValidator` call sites with no hook: every request-validation failure returns a body that violates `apiErrorSchema`, whose own docstring claims otherwise | `apps/api/src/__tests__/validation-error-contract.test.ts` |
| JUL-094 | medium | CR | The shared `rateLimit` middleware returns a string-valued error body, so the sign-in and security pages' `case 'rate_limited'` branch can never match it | `apps/api/src/__tests__/rate-limit.test.ts` |
| JUL-109 | medium | LR.2 | The data-subject export and erasure omitted debate data | `apps/api/src/forum/data-rights.ts` |
| DEC-013 | medium | TB.6 | Scope is far ahead of validation. *The freeze and what ends it are written down, and every open unit of the plan is outside it.* | `docs/planning/00-index.md` |
| JUL-012 | low | CR | Nothing asserts the dev-only `http://localhost:5173` origin is absent in production — it feeds both CORS and the CSRF Origin allowlist | `apps/api/src/__tests__/cors.test.ts` |
| JUL-013 | low | CR.4 | The UGC sanitizer's attribute/URI configuration is never given hostile input — only its tag allow-list is tested | `packages/shared/src/__tests__/ugc-render.test.ts` |
| JUL-014 | low | CR.2 | SIWE nonce burn on a MALFORMED message — the deliberate pre-validation `take` — is untested | `apps/api/src/identity/__tests__/siwe.test.ts` |
| JUL-015 | low | CR.2 | SIWE `notBefore` in the future is never tested — only the `issuedAt` skew branch is | `apps/api/src/identity/__tests__/siwe.test.ts` |
| JUL-020 | low | CR.8 | comments.bff.spec.ts is the designated WS-T comment-flow E2E and never posts a comment | `apps/web/e2e/comments.bff.spec.ts` |
| JUL-024 | low | SG.2 | Every workspace-local vitest.config.ts omits the coverage block, so `pnpm --filter <ws> test --coverage` prints a number and always exits 0. *A workspace-local coverage run is refused and names the command that gates, so no second bar exists.* | `vitest.shared.ts` |
| JUL-025 | low | SG.2 | `apps/api/src/knomosis/redis-stores.ts` is the one gated infrastructure adapter left in the denominator, and no test — unit or gated — ever loads it. *Closed by pull request 228, with a suite that runs against a live Redis.* | `apps/api/src/__tests__/knomosis-redis-stores.integration.test.ts` |
| JUL-029 | low | CR.6 | `pwatt/shadow.ts` claims `rankFrontPageV0` is the WS-I safe fallback's ordering, but the served fallback uses `chronologicalOrder` and the shadow boundary never runs on any request path | `apps/api/src/pwatt/shadow.ts` |
| JUL-030 | low | CR.6 | The WS-K §24.5 governance-advisory pipeline (`governance-ai.ts`, 247 lines) is reachable from no route — its dependency builder `buildGovernanceAiDeps` is the only wiring builder with no production caller | `apps/api/src/treasury/services.ts` |
| JUL-031 | low | CR.6 | WS-K thread summaries can be reported but never generated: `generateThreadSummary` has no production caller while `reportSummary` from the same module is routed | `apps/api/src/ai-governance/scheduler.ts` |
| JUL-032 | low | CR.6 | `VITE_LCAP_NETWORK_ID` is read at runtime but absent from `clientEnvSchema`, so it is silently unvalidated | `packages/shared/src/__tests__/env.test.ts` |
| JUL-036 | low | SG.3 | Five implementations of canonical JSON, provably disagreeing, including a verbatim inline copy in apps/web that is load-bearing for member bundle verification | `packages/shared/src/utils/canonical-json.ts`, `packages/shared/src/__tests__/canonical-json.test.ts` |
| JUL-037 | low | SG.3 | `KNOMOSIS_SIGNED_ACTION_TYPES` re-spelled in the CI pin gate, under a header claiming the gate imports the app's schema | `scripts/knomosis-pin-checks.ts` |
| JUL-038 | low | SG.3 | `MAX_URL_LENGTH` is the documented URL bound but every production consumer spells the literal `2048`. *Fixed with SG.3. Every URL bound uses the constant, and `pnpm check:duplicate-literals` refuses a second list or exported constant.* | `packages/shared/src/schemas/common.ts`, `packages/shared/src/schemas/debate.ts`, `apps/api/src/ai-governance/llm/debate.ts` |
| JUL-039 | low | SG.3 | `MAX_CONTRIBUTION_BODY_WIRE_LENGTH` is documented as derived from the per-type caps but hard-codes 5_000, which `contributionUpdateSchema` then spells a third time | `packages/shared/src/schemas/contribution.ts` |
| JUL-040 | low | SG.3 | The moderation SSOT points at a drift test that does not exist under that name | `packages/shared/src/constants/moderation.ts`, `apps/api/src/__tests__/moderation-doctrine-consistency.test.ts` |
| JUL-052 | low | PF.5 | LCAP /exchange: one request drives up to 4096 sequential single-row DB probes (remote amplification DoS) | `apps/api/src/lcap/routes.ts`, `apps/api/src/__tests__/lcap-store-contract.test.ts` |
| JUL-054 | low | PF.5 | Retention sweep runs one to two statements per identifiable owner, serially, over an unbounded owner list. *Owners are grouped, so statements no longer grow per owner. The owner list itself is still read whole.* | `apps/api/src/events/retention.ts` |
| JUL-055 | low | PF | PWAtt scoring resolves one user per actor per item and does a linear `find` inside the actor loop | `apps/api/src/__tests__/pwatt-scoring.test.ts` |
| JUL-056 | low | PF.2 | /v1/feed pays a stories query on every production request purely to gate a DEV-only fixture path | `apps/api/src/__tests__/v1.test.ts` |
| JUL-058 | low | TB.7 | CLAUDE.md's stated test counts are stale to the point of inversion: the "with live Postgres/Redis" figure is now lower than the measured bare-run figure. *The totals are gone, and check:claims refuses a new one.* | `scripts/gate-fixtures.test.ts` |
| JUL-059 | low | TB.7 | The export-hygiene debt counts in CLAUDE.md and docs/planning/audit-residuals-2026-07.md are stale by 13% and 35% | `CLAUDE.md` |
| JUL-060 | low | TB.8 | Six rows of CLAUDE.md's Key dependencies table name version ranges the workspaces no longer declare | `CLAUDE.md` |
| JUL-064 | low | SR.0 | An over-long Tier-2 credential passes install-time verification but makes every announce THROW, hard-failing the whole dial instead of degrading to Tier-1. *Fixed in the frozen plane.* | `packages/private-p2p/src/crypto/bbs/blind.ts` |
| JUL-071 | low | CR | Room-directory search escapes LIKE wildcards but not the escape character, so a caller can inject `%` wildcards | `apps/api/src/forum/drizzle-forum-stores.ts` |
| JUL-072 | low | CR | An empty `User-agent:` value in robots.txt out-ranks the `*` group, so the crawler fetches paths the publisher disallowed | `apps/api/src/ingestion/robots.ts` |
| JUL-076 | low | SG.5 | The private-plane egress gates never scan apps/api/src/private-rendezvous/ — the server-blind rendezvous module | `scripts/check-no-raw-egress.ts` |
| JUL-077 | low | SG | The private-room server-table allowlist is a hand-maintained two-table list, so a third private-room table is never checked | `packages/db/src/__tests__/private-room-guard.test.ts` |
| JUL-080 | low | AM | `actorV1Contribution` violates its documented monotonicity when the citation bonus is applied to an already-saturated per-type value | `packages/invariants/src/__tests__/pwatt-v1-components.test.ts` |
| JUL-082 | low | CR | The Anthropic SDK client is constructed with no logger, so it logs through console — bypassing pino, and dumping governed-room content when ANTHROPIC_LOG is set | `apps/api/src/__tests__/governance-llm-provider.test.ts` |
| JUL-085 | low | CR | The exponential-backoff assertions sit inside `if (typeof retryDelay === 'function')` — deleting retryDelay from the query client entirely leaves all 8 tests green | `apps/web/src/__tests__/query-client.test.ts` |
| JUL-089 | low | CR | Five live-Postgres treasury adapter tests FK-depend on a row inserted inside another `it()` | `apps/api/src/__tests__/treasury-integration.test.ts` |
| JUL-090 | low | CR | Redis pub/sub subscription registration awaited with a fixed 200 ms sleep before publishing | `apps/api/src/__tests__/compliance-integration.test.ts` |
| JUL-092 | low | PF.7 | The story-comments snapshot store has a time sweep but no count or byte cap, so it can grow until the browser evicts the origin | `apps/web/src/offline/read-through.test.ts` |
| JUL-096 | low | CR | The only writer to the WS-K moderation-decision transparency log swallows every failure, contradicting the "record every decided in-room moderation" guarantee two lines above it | `apps/api/src/index.ts` |
| JUL-097 | low | CR | `GET /rooms/:roomId/governance/proposals/:proposalId` is the one proposal path that skips the egress schema its four siblings apply | `apps/api/src/routes/room-governance.ts` |
| JUL-098 | low | CR | `requestWalletUnlink` throws a raw `ZodError` where every other client call path throws `ApiClientError`, and the wallet UI renders `error.message` verbatim | `apps/web/src/lib/wallet-api.test.ts` |
| JUL-099 | low | CR | `tgError` types its context as `{ json: (body: unknown, status: never) => Response }`, erasing the RPC contract for ~20 treasury-governance error branches | `apps/api/src/routes/treasury-governance.ts` |
| JUL-100 | low | CR | `PATCH /moderation/config` invents a sixth error shape (`fields: [{key, message}]`) for a validation failure the contract already has a channel for | `apps/api/src/routes/moderation-console.ts` |
| JUL-101 | low | CR | `toWireProductionProposal` widens two DB values into narrower wire unions with `as`, disabling the compile error that would catch a future union divergence. *The function is gone since pull request 231. A proposal's state is worked out from the ledger's record, so no database value is widened.* | `apps/api/src/routes/room-governance.ts` |
| JUL-102 | low | CR | `existingStoryId` is written and read on `ApiClientError` through matching casts, so a rename on either side is silent | `apps/web/src/lib/api.test.ts` |
| JUL-103 | low | SR.0 | Workbox's generated ungated SKIP_WAITING listener nullifies the private-bundle service-worker activation gate | `apps/web/src/__tests__/sw-push.test.ts` |
| JUL-104 | low | SR.0 | Middle-click (auxclick) on a UGC/citation link navigates to a blocklisted drainer domain without the §18.5 interstitial | `apps/web/src/components/ugc/UgcBody.test.tsx` |
| DEC-014 | low | TB.7 | Documentation drift: stale counts, a stale neutrality header, a pinned gateway contract, a broken session hook. *TB.8 fixed the header, the dependency rows and the hook. Pull request 226 fixed the contract pin. TB.7 checks the counts.* | `.claude/hooks/session-start.sh`, `scripts/gate-fixtures.test.ts` |
