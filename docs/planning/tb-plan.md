# TB: truthful baseline

The working document for workstream TB of [`23-remediation-plan.md`](23-remediation-plan.md), copied from its section there. Phase 0 changes no product behaviour. Each unit is one pull request, and each waits for the owner's review.

**Problem.** The roadmap marks WS-L and WS-M complete while they run only against a fake gateway. The README and SPEC call the attention pipeline privacy-safe and the ranking invariant-governed; the server holds identified reading records and four of five invariants are shadow-only. The residual register lists 100 open items and at least one is already fixed. Test counts in `CLAUDE.md` are stale, and the `check:neutrality` header says WS-L and WS-M do not exist.

## Units

| Unit | Deliverable | Acceptance |
| --- | --- | --- |
| TB.0 | Tag `v0.10.5-audit` on the audited commit, `3cb697b` | Every audit citation resolves against the tag |
| TB.1 | Status vocabulary for the roadmap table: proved, tested against the real system, tested against a fake, shadow, frozen, planned. Rewrite each row with its evidence | Each row cites a test suite, a gate or a debt entry; no row says "Complete" without one |
| TB.2 | `docs/CLAIMS.md`: one line per public claim in the README and SPEC §1 to §5, with the layer it holds at: enforced by a gate, measured, designed and not validated, or debt. Each debt line names the workstream that closes it | Linked from the README's first screen |
| TB.3 | Amend the implement-the-improvement rule in `CLAUDE.md` and `AGENTS.md`: a claim that depends on an external system which cannot yet honour it is recorded as debt with a closure condition. Record WS-L, WS-M and the ratification half of WS-U against Knomosis M4 and M5 | Byte-identical twin check passes |
| TB.4 | Residual register as data: `docs/planning/residuals.yaml`, one entry per finding with id, severity, status, evidence and owner workstream. Re-triage all 100 entries of `audit-residuals-2026-07.md` against the code, and add this audit's 14 findings | A CI script fails on an entry with no status or evidence; the Markdown register is generated from the YAML |
| TB.5 | `docs/TRUST_MODEL.md`: what the operator can see today (identified aggregates, event payloads with owner, the behaviour profile), what stops a Sybil today, what a room member trusts about the AI agent, and what Knomosis does and does not yet guarantee. Each line names the unit that changes it | Replaces the scattered threat notes in SPEC §19; reviewed by the external reader |
| TB.6 | Freeze notice in `docs/planning/00-index.md`: WS-S, the courier, and WS-O and WS-P as currently planned are frozen, each with its unfreeze condition | The index's open-task count reflects only unfrozen work |
| TB.7 | `scripts/check-claims.ts`: derives test, route, migration and CI-job counts from the tree and fails when `CLAUDE.md` or the README disagree. Remove counts that cannot be derived | `pnpm check:claims` in CI |
| TB.8 | Fix the stale `check:neutrality` header, the six stale rows of the key-dependencies table, and the session hook's missing `apt-get update` | A fresh container provisions Postgres and Redis and runs the gated suites |

## Rulings made while starting

- **TB.0 tags the audited commit, not the tip of `main`.** `main` moved after the audit (0.10.6 to 0.10.8), so a tag on its tip would break the acceptance line. The tag goes on `3cb697b`.
- **TB.5 has an acceptance half that cannot close yet.** The external reader has not been recruited. The document merges on the owner's review, and the external review stays open in this file until it happens. Nothing else waits for it.
- **Status claims are checked against the current `main`, not the audited commit.** Where a later pull request has already fixed something the audit reported, the unit records it as closed with that evidence.
- **TB.4 found the July register mostly closed.** The plan's units CR.2, CR.4, CR.5, CR.7 and most of CR.6, CR.8, PF.3 and SG.3 were costed from entries that had already been fixed. `residuals.yaml` carries the evidence. The owner re-costed the plan for this on 2026-12-23, and `23-remediation-plan.md` carries the new figures.
- **TB.3 records three debts, by missing thing and not by workstream.** They are the testnet (EXT-001), the ledger's limits on an AI's use of a treasury (EXT-002) and the audit before real money (EXT-003). Pull request 231 closed a fourth before it was recorded: real-money rooms now vote on the ledger. The ratification half of WS-U is not debt either, because the same design keeps votes on a room's AI model in Licio.
- **TB.1 lets a row name more than one status.** Most workstreams are tested against the real system in one part and against a stand-in in another, so `Real; Fake: email` says which. No row is "Proved" yet; RM and DT are the first that could be. `scripts/status-table.test.ts` checks the vocabulary and the citations, and that the README agrees.
- **TB.2 keeps every claim and grades it.** A claim that is not true yet stays where it is and becomes a "Debt" line with an owner, as the implement-the-improvement rule asks. Grading them found nine gaps the register did not hold, now CLM-001 to CLM-009. One README paragraph was wrong rather than early: it gave the steward the power to propose a model, which SPEC §16.6 gives to the members. "Measured" has no line yet; PV.1, RT.4 and XP.5 produce the first.
- **TB.5 describes today and leaves the rules in SPEC §19.** The three notes there about limits (flood protection, private rooms, public ledgers) moved to `docs/TRUST_MODEL.md`; no rule changed. Writing it found one gap the register did not hold, now TRU-001. A line that no unit changes says "Stays" and why. AM.1 adds its adversary classes to the same page.
- **TB.6 proposes the unfreeze conditions.** The plan asked for one each and gave none. For WS-S and the courier they are the public launch, the outside help each still needs, and the owner's decision. WS-O and WS-P unfreeze card by card, when a plan unit adopts one. The index counts open work in units of the remediation plan, because the old cards of unfrozen workstreams are built.
- **TB.7 derives migrations and CI jobs, and refuses test and route totals.** No reading of the source gives a test total, because parametrised suites expand and gated ones skip, and none gives a route total reliably. The two documents state neither, and `check:claims` fails if one comes back. It also checks the other counts they make: planning cards, workstreams, test projects, stores, invariant services, neutrality tests and private-room gates. That found one wrong count, "six supporting families" of invariants where there are seven. The same check now holds `AGENTS.md` equal to `CLAUDE.md`, which nothing did.

## Order

TB.8 and TB.4 come first because the others cite them: TB.8 makes the gated suites run in a fresh container, and TB.4 gives the register that status rows and claims point to. TB.3 follows, since it creates the clause that lets WS-L, WS-M and the ratification half of WS-U be recorded as debt. TB.1, TB.2, TB.5 and TB.6 then cite the register. TB.7 is last, so that its check runs over the final wording.

TB.1, TB.3 and TB.7 edit `CLAUDE.md` and `AGENTS.md`, which workstream SG also edits. The two files stay byte-identical in every pull request.
