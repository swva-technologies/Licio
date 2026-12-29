# What Licio claims, and what holds each claim up

Every public claim in [`README.md`](../README.md) and in sections 1 to 5 of
[`SPEC.md`](./SPEC.md), one line each, with the strongest thing that supports it
today. A claim that is not true yet stays in the README and the specification,
because it is the goal. This page is where it says so.

| Layer | Meaning |
|---|---|
| Gate | A check that runs on every pull request fails if the code stops doing this. It does not show that doing it has the effect we want |
| Measured | The effect itself was measured on real use or real data, and the result is recorded. Nothing in Licio is there yet |
| Designed | Built and running, but nobody has tested whether it has the effect claimed. The line names the plan unit that will |
| Debt | Not true today. The line names the plan unit that closes it and, where there is one, the entry in the [residual register](./planning/residuals.md) |

Units such as `XP.5` are in the [remediation plan](./planning/23-remediation-plan.md).
Workstream status is a separate question, answered in the README's status table.
`scripts/claims.test.ts` checks that the evidence cited here exists, that every
debt has an owner, and that no section of the two documents was left out.

The owner withdrew three claims on 2026-12-25, and their numbers are not used
again. Retired: CL-04 (attention ranks better than votes), CL-13 (sharing outside
the app as a signal), CL-37 (context patches). CL-09 (weights vary by age group)
followed on 2026-12-26, when Licio became adults-only.

## Attention and ranking

| Id | Claim | Made in | Layer | What holds it |
|---|---|---|---|---|
| CL-01 | There are no likes, votes, karma, reactions or follower counts, and none affects ranking | README: introduction; README: Attention is measured, never voted; SPEC §1, §2, §2.3, §2.4, §5, §5.1 | Gate | `check:no-applause` |
| CL-02 | Payment cannot buy rank | README: Attention is measured, never voted | Gate | `check:neutrality`, `packages/db/src/__tests__/isolation.test.ts` |
| CL-03 | Distribution is earned by genuine attention | README: introduction; README: Attention is measured, never voted; SPEC §2.1 | Debt | AT; DEC-001. A client reports its own attention, and new accounts are cheap, so a report shows a claim to have read and not reading |
| CL-05 | A score combines five components whose weights sum to 100 and stay in their stated ranges | SPEC §5.4, §5.5 | Gate | `packages/ranking/src/__tests__/profiles.test.ts`, `packages/ranking/src/__tests__/scoring.test.ts` |
| CL-06 | Those ranges are the right ones | SPEC §5.5 | Designed | XP.2 replays recorded traffic with other weights |
| CL-07 | Improving shared context raises a story's score | SPEC §5.4, §5.5 | Debt | CR.6; CLM-002. The weight is reserved, 10 to 15% of the total, and nothing feeds it yet |
| CL-08 | Weights vary by surface, topic sensitivity, freshness and risk | SPEC §5.5 | Gate | `packages/ranking/src/__tests__/profiles.test.ts` |
| CL-10 | Attention counts active reading: idle time earns nothing, an immediate return from a source earns nothing, and each reader is capped | SPEC §1, §5.2, §5.3 | Gate | `packages/invariants/src/__tests__/pwatt-scoring.test.ts` |
| CL-11 | No one dimension can supply more than half of a component | SPEC §5.3, §5.5 | Gate | `packages/invariants/src/__tests__/pwatt-v1.test.ts` |
| CL-12 | Repeated hostile returns do not count as interest | SPEC §2.2, §5.3 | Gate | `apps/web/src/signals/trackers.test.ts` |
| CL-14 | Corrections and sourced comments weigh more than plain replies, and low-information replies weigh nothing | README: Attention is measured, never voted; SPEC §1, §2.2, §5.3 | Gate | `packages/invariants/src/__tests__/pwatt-v1-components.test.ts` |
| CL-15 | A question that draws a sourced answer, and a comment that closes a gap between communities, earn credit for it | SPEC §2.4, §5.3 | Debt | CR.6; CLM-001. Neither outcome is recorded |
| CL-16 | An accusation without a source is weighed down | README: Attention is measured, never voted; SPEC §5.3 | Gate | `packages/invariants/src/__tests__/pwatt-v1-components.test.ts` |
| CL-17 | Bursts, pile-ons and rapid repetition can only lower a score | README: Attention is measured, never voted; SPEC §5.3 | Gate | `packages/invariants/src/__tests__/pwatt-v1-components.test.ts`, `apps/api/src/__tests__/pwatt-pipeline.test.ts` |
| CL-18 | Those detectors catch real manipulation | SPEC §2.2, §5.2, §5.3 | Designed | RT.3 attacks them with fleets their authors did not write; `check:adversarial` covers only our own attacks |
| CL-19 | A wave of coordinated reports has its enforcement held for review | SPEC §5.3 | Gate | `apps/api/src/__tests__/moderation-services.test.ts` |
| CL-20 | A report counts for less when its reporter has a poor record | SPEC §5.3 | Debt | CR.6; CLM-004. No reporter record exists |
| CL-21 | Every ranking decision is logged and can be replayed exactly | README: Ranking is constrained by mathematical invariants; SPEC §2.4 | Gate | `apps/api/src/__tests__/ranking-pipeline.test.ts` |
| CL-22 | A kill switch restores a chronological feed that ignores scores | README: Attention is measured, never voted | Gate | `apps/api/src/__tests__/ranking-pipeline.test.ts` |
| CL-23 | Readers are told why a story is where it is | SPEC §2.4, §4.2, §5.4 | Debt | LR.3; CLM-005. The line on the card was removed, and only a fixed sentence is still sent for old clients |
| CL-24 | The story card shows sources, corrections and disputes as counts and outcomes, and never as approval | SPEC §3.2, §5.6 | Gate | `apps/api/src/__tests__/card-signals.test.ts`, `apps/web/src/components/story/StoryCard/StoryCard.no-applause.test.tsx` |

## The invariants

| Id | Claim | Made in | Layer | What holds it |
|---|---|---|---|---|
| CL-25 | Near-duplicates do not count as independent support (MERI), and this is live | README: Ranking is constrained by mathematical invariants; SPEC §1, §2.2, §2.4 | Gate | `packages/invariants/src/__tests__/meri.test.ts`, `apps/api/src/__tests__/invariants-meri-semantic.test.ts` |
| CL-26 | MFCI, GWEI, SCOI, PHI and the supporting invariants bound what the feed may do | README: Ranking is constrained by mathematical invariants; SPEC §1, §2.2, §5.4 | Debt | XP.4; CLM-007. They are computed and logged, and change no ranking until they are promoted |
| CL-27 | An invariant cannot take effect without a recorded promotion, and can be demoted at any time | README: Ranking is constrained by mathematical invariants | Gate | `apps/api/src/__tests__/invariants-platform.test.ts` |
| CL-28 | MFCI finds coordinated behaviour and leaves authentic enthusiasm alone | README: Ranking is constrained by mathematical invariants; SPEC §1, §2.2 | Designed | XP.4 checks its alerts against planted fleets and confirmed incidents; JUL-112 is open |
| CL-29 | GWEI shows whether groups of readers get comparable experiences | README: Ranking is constrained by mathematical invariants; SPEC §1, §2.2 | Designed | XP.4 |
| CL-30 | SCOI shows readers where interpretations differ, without marking either right | README: Ranking is constrained by mathematical invariants; SPEC §2.2, §3.2 | Gate | `apps/web/src/components/story/WhereInterpretationsDiffer/WhereInterpretationsDiffer.test.tsx` |
| CL-31 | What SCOI reports is a real difference in interpretation | SPEC §1, §2.2 | Designed | XP.4; it has been tried on six constructed cases only |
| CL-32 | PHI detects a reader being steered into a loop | README: Ranking is constrained by mathematical invariants; SPEC §1, §4.2 | Designed | XP.4 |

## Rooms, stories and conversation

| Id | Claim | Made in | Layer | What holds it |
|---|---|---|---|---|
| CL-33 | Every story belongs to one room and owns its comment thread | README: Platform foundations; SPEC §1, §3.2, §3.3, §3.4 | Gate | `packages/db/src/__tests__/migration-harness.test.ts`, `apps/api/src/__tests__/content-room.test.ts` |
| CL-34 | In-room content never reaches the front page, topics, search or recommendation | README: Platform foundations; SPEC §1, §3.2, §3.4 | Gate | `check:neutrality`, `apps/api/src/__tests__/content-room.test.ts`, `apps/api/src/__tests__/search-public-content.test.ts` |
| CL-35 | A private room makes everything in it in-room, and moderation still reaches it | SPEC §3.4 | Gate | `apps/api/src/__tests__/content-room.test.ts` |
| CL-36 | Sources are cited on the comment that relies on them | README: Platform foundations; SPEC §3.2, §3.3 | Gate | `apps/api/src/__tests__/ranking-sourced-comments.test.ts` |
| CL-38 | A private ledger shows a reader which of their signals were counted | SPEC §3.2, §3.3 | Gate | `apps/web/src/components/profile/SignalLedger/SignalLedger.test.tsx` |
| CL-39 | The attention map is for stewards and never for readers | SPEC §3.2 | Gate | `apps/api/src/__tests__/invariants-admin.test.ts` |
| CL-40 | The product makes conversation deeper and clearer | SPEC §2.2, §3, §3.1, §4, §4.2 | Designed | XP.5, on the measures XP.0 fixes |
| CL-41 | Every main task is comfortable on a phone and with assistive technology | SPEC §2.2, §2.4 | Designed | SR.3, an outside audit |
| CL-42 | A person can see health, fairness and manipulation data in aggregate | SPEC §4.1 | Gate | `apps/api/src/__tests__/invariants-admin.test.ts` |

## Corrections and debates

| Id | Claim | Made in | Layer | What holds it |
|---|---|---|---|---|
| CL-43 | A sourced correction opens a 24-hour debate that locks for its last hour and ends early when both sides go quiet | README: Sourced corrections are adjudicated, not shouted down | Gate | `apps/api/src/__tests__/forum-debate.test.ts` |
| CL-44 | The model gives probabilities, a fixed rule decides, and a failure still ends in a verdict | README: Sourced corrections are adjudicated, not shouted down | Gate | `apps/api/src/__tests__/governance-llm-debate.test.ts` |
| CL-45 | A steward can overrule the verdict for 24 hours | README: Sourced corrections are adjudicated, not shouted down | Gate | `apps/api/src/__tests__/forum-debate.test.ts` |
| CL-46 | Challenging your own work earns nothing | README: Sourced corrections are adjudicated, not shouted down | Gate | `apps/api/src/__tests__/forum-debate.test.ts` |
| CL-47 | The verdicts are good | README: Sourced corrections are adjudicated, not shouted down | Designed | GV.1 scores the model on a set of debate outcomes |

## Rooms governed by their members

| Id | Claim | Made in | Layer | What holds it |
|---|---|---|---|---|
| CL-48 | Members propose the room's model and prompt, members vote on them, and the elected steward validates | README: introduction; README: Communities govern their own AI moderation | Gate | `apps/api/src/__tests__/governance-model-candidacy.test.ts`, `apps/api/src/__tests__/governance-ratification.test.ts` |
| CL-49 | The model can only send content to a human; it cannot remove it | README: Communities govern their own AI moderation | Gate | `apps/api/src/__tests__/governance-moderation.test.ts` |
| CL-50 | A room cannot grant its AI a power reserved to the platform | README: Communities govern their own AI moderation | Gate | `packages/governance/src/__tests__/capability.test.ts` |
| CL-51 | The platform's rules stand above every room, and a freeze survives a new vote | README: Communities govern their own AI moderation | Gate | `apps/api/src/__tests__/governance-service-extra.test.ts` |
| CL-52 | Rules written to override the platform's rules fail against the real models | README: Communities govern their own AI moderation | Designed | GV.2 and GV.5 test this |
| CL-53 | Any member can download the model bundle that governs them | README: Communities govern their own AI moderation | Gate | `apps/api/src/__tests__/governance-routes.test.ts` |
| CL-54 | A model must pass admission, and runs only on the backend that admitted it | README: Communities govern their own AI moderation | Gate | `apps/api/src/__tests__/governance-moderation.test.ts` |
| CL-55 | When the model is down, its judgement is delayed and not dropped | README: Communities govern their own AI moderation | Gate | `apps/api/src/__tests__/governance-moderation.test.ts` |
| CL-56 | The models moderate well enough to be trusted with a room | README: Communities govern their own AI moderation | Designed | GV.1 scores them and GV.7 pilots them |
| CL-57 | Governed content stays on the machine under the local backend | README: The AI runs on your own hardware | Gate | `apps/api/src/__tests__/governance-llm-config.test.ts` |
| CL-58 | Every model call has guards, a budget, a circuit breaker and a record | README: The AI runs on your own hardware | Gate | `apps/api/src/__tests__/governance-llm-provider.test.ts` |
| CL-59 | Taking part in governance needs a verified identity, so bots cannot vote | README: Privacy is a construction, not a setting; README: Doctrine enforcement | Debt | GV.6; DEC-012. `check:governance-kyc` holds the check in place, but no provider can verify anyone yet |
| CL-60 | A member's rights never depend on what they hold | SPEC §1 | Gate | `packages/governance/src/__tests__/voter-eligibility.test.ts`, `apps/api/src/__tests__/knomosis-standing-firewall.test.ts` |
| CL-61 | Rooms can hold and pay out money, governed by member votes on a ledger | SPEC §1, §3.2 | Debt | KI.6; EXT-001. It has settled on a local ledger only |
| CL-62 | Those payments are verifiable and meet the law where they are used | SPEC §1 | Debt | LM.1; EXT-003. LR.8 owns the legal half |

## Privacy and identity

| Id | Claim | Made in | Layer | What holds it |
|---|---|---|---|---|
| CL-63 | Raw engagement never leaves the browser; only coarse buckets do | README: Privacy is a construction, not a setting; SPEC §2.4 | Gate | `check:no-raw-egress`, `apps/web/src/lib/attention-egress.test.ts` |
| CL-64 | Attention signals are minimised, aggregated and protected | README: introduction; SPEC §2.4, §4.2 | Debt | AT.4; DEC-004. The server still holds each account's buckets, story by story |
| CL-65 | The API never reads a client's network address | README: Privacy is a construction, not a setting | Gate | `apps/api/src/__tests__/no-client-address.test.ts` |
| CL-66 | Sign-in needs no password | README: Privacy is a construction, not a setting; README: Platform foundations | Gate | `apps/api/src/__tests__/identity-routes.test.ts` |
| CL-67 | Drafts are encrypted at rest under a key that cannot be exported | README: Privacy is a construction, not a setting | Gate | `apps/web/src/offline/draft-crypto.test.ts` |
| CL-68 | Data exports are sealed before storage, and deletion purges after a grace period | README: Privacy is a construction, not a setting | Gate | `apps/api/src/__tests__/privacy-jobs.test.ts` |
| CL-69 | Sign-up costs work, and costs more under pressure | README: Privacy is a construction, not a setting | Gate | `apps/api/src/identity/__tests__/pow-captcha.test.ts` |
| CL-70 | The sign-up gate holds against a bot fleet | README: Privacy is a construction, not a setting | Debt | AB.1; DEC-005. Junk requests no longer use up the platform's sign-up budget, but one client that solves 120 cheap puzzles a minute still can, which shuts honest people out |
| CL-71 | Automated accounts have less influence on ranking | README: Privacy is a construction, not a setting | Designed | RT.4 measures what it costs to move a story; `apps/api/src/__tests__/behavior-authenticity.test.ts` shows only that the damping applies |

## Offline and member-hosted

| Id | Claim | Made in | Layer | What holds it |
|---|---|---|---|---|
| CL-72 | Signed content syncs by file, QR, WebRTC and relay without trusting the carrier | README: It works offline, off-grid, and off-server | Gate | `apps/api/src/__tests__/lcap-validate.test.ts`, `apps/web/e2e/webrtc-loopback.spec.ts` |
| CL-73 | It works between phones with no network at all | README: It works offline, off-grid, and off-server | Designed | The Android courier has been tested on simulators only, and is frozen; TB.6 says what unfreezes it, in `docs/planning/00-index.md` |
| CL-74 | The Android app serves the same bytes as the web build | README: It works offline, off-grid, and off-server | Gate | `apps/courier/scripts/check-no-fork.mjs`, run by `.github/workflows/ci.yml` |
| CL-75 | The server stores no private-room content | README: It works offline, off-grid, and off-server; README: Doctrine enforcement | Gate | `check:no-p2p-server-content`, `packages/db/src/__tests__/private-room-guard.test.ts` |
| CL-76 | The server cannot tell who meets whom in a private room | README: It works offline, off-grid, and off-server | Debt | WS-S; JUL-063. It can count a room's devices online and see them arrive together. Frozen |
| CL-77 | Private rooms lock when the app's code cannot be verified | README: It works offline, off-grid, and off-server | Gate | `check:update-channel` |
| CL-78 | The two offline systems never share keys or code | README: It works offline, off-grid, and off-server; README: Architecture | Gate | `check:workspace-deps`, `check:private-p2p-split` |

## Platform and engineering

| Id | Claim | Made in | Layer | What holds it |
|---|---|---|---|---|
| CL-79 | All HTML written by users goes through one sanitising path | README: Platform foundations | Gate | `lint:security`, `packages/shared/src/__tests__/ugc-render.test.ts` |
| CL-80 | Fetching a submitted link cannot reach private networks | README: Platform foundations | Gate | `apps/api/src/__tests__/ssrf-guard.test.ts` |
| CL-81 | Moderation gives reasons, allows appeals, and uses a different reviewer for them | README: Platform foundations; SPEC §2.4 | Gate | `apps/api/src/__tests__/moderation-units.test.ts` |
| CL-82 | The colours meet WCAG contrast | README: Platform foundations | Gate | `apps/web/src/design-system/__tests__/tokens.test.ts` |
| CL-83 | Every page an end-to-end test loads is checked for accessibility | README: Platform foundations | Gate | `apps/web/e2e/accessible-test.spec.ts`, `scripts/e2e-accessibility.test.ts` |
| CL-84 | `pnpm dev` runs the whole product with no setup | README: Quick start | Gate | `packages/shared/src/__tests__/env.test.ts`, `apps/api/src/__tests__/demo-seed-showcase.test.ts` |
| CL-85 | A half-configured production server refuses to start | README: Durable local services; README: Architecture | Gate | `check:prod-parity`, `apps/api/src/__tests__/parity-guard.test.ts` |
| CL-86 | The platform underneath is complete and hardened | README: Platform foundations | Debt | OB.1; DEC-007. The production stack starts in CI, but nothing is deployed, there is no monitoring or tested backup, and SR.1 is the first outside test |
| CL-87 | The packages keep to their stated boundaries and dependency budgets | README: Workspace map | Gate | `check:workspace-deps`, `check:deps` |
| CL-88 | Every gate runs on every pull request, and each can fail | README: Doctrine enforcement | Gate | `scripts/gate-fixtures.test.ts`, `.github/workflows/ci.yml` |
| CL-89 | The source is open under the AGPL, and dependency licences are checked | README: Licensing and security; SPEC §2.4 | Gate | `scripts/generate-sbom.ts`, run by `.github/workflows/ci.yml` |
| CL-90 | Nothing on the site is shown until the reader says they are 18 or older, except that a link to a public story shows its headline, and not even that when the story carries a content warning | README: Platform foundations | Gate | `apps/web/e2e/adult-gate.spec.ts`, `apps/web/e2e/story-link.bff.spec.ts`, `apps/api/src/__tests__/story-page.test.ts` |

## Sections that make no claim of their own

README: Contents; README: Workstream status; README: Development and verification; README: Repository layout; README: Planning and design references; README: Current state; README: What makes Licio different.
