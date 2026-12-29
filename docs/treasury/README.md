# WS-M — Treasury and Governance: implementation reference

**Status: shipped** (2026-07-14) behind the fail-closed `cryptoEnabled` /
`governanceEnabled` flags (external debt: EXT-001, EXT-002 and EXT-003 in
[`residuals.md`](../planning/residuals.md)).  This is the production application layer over the
shipped WS-L Knomosis gateway (`docs/knomosis/README.md`) and the WS-U
AI-governed-rooms runtime (`docs/governance/README.md`): room governance
lifecycle, charters, law-packs, the real-asset room treasury, payment intents,
proposals voted on on the Knomosis ledger, action budgets, freeze/pause
controls, treasury reconciliation, the accounting export, and the hash-chained
governance audit log.  The planning documents are
`docs/planning/14-treasury-and-governance.md` and, for everything about a vote,
`docs/planning/24-room-votes-on-the-ledger.md` and, for held grants and juries,
`docs/planning/25-deals-and-juries.md`; the design is SPEC §16.5, §17,
§22.2, §23.4.

Everything composes with — never parallels — the shipped substrate: the same
`knomosis` Postgres bounded context, the same typed-data registry and verifier,
the same kill switches, and the same fail-closed runtime flags.  Nothing here
moves money: a treasury is a ledger account without a key, and only a payout the
members passed and enacted on the ledger takes money out of it.

## Source layout

```
apps/api/src/treasury/
├── stores.ts                    -- 9 store interfaces + in-memory adapters that
│                                   emulate every DB unique/CAS (profiles, charters,
│                                   treasuries, intents, budgets, voters, challenges,
│                                   snapshots, attestations)
├── drizzle-treasury-stores.ts   -- the gated Postgres adapters (23505-as-null on
│                                   the SAME uniques; CAS in WHERE; no in-memory state)
├── services.ts                  -- TreasuryServices container + the REAL port
│                                   builders (membership facts, the voters' port)
│                                   + singleton
├── audit-chain.ts               -- hash-chained audit writer/verifier (WS-M.6.1):
│                                   integrityHash = sha256(prev ‖ type ‖ details ‖
│                                   at ‖ room); fork-proof via partial uniques
├── profile.ts                   -- room governance profile + freeze/pause guards
│                                   (WS-M.2.4a: stewards freeze, platform unfreezes)
├── charter.ts                   -- WS-M.1.2a versioned plain-language charters
│                                   (8 required sections, readability heuristic,
│                                   sha-256 content hash, append-only)
├── law-packs.ts                 -- WS-M.1.3 registration (publish-immutable, fixtures
│                                   must pass), validation report, adoption pinning
├── readiness.ts                 -- WS-M.1.2d/e the 10-item live readiness evaluation
│                                   (requiredFor per target mode) + the FULL WS-M.1.1b
│                                   mode-transition edge table (CAS mode write,
│                                   emergency freeze, rollback + recovery edges) +
│                                   attestations (external audit = platform-only)
├── treasury.ts                  -- WS-M.2.1a attaches an opened ledger room as the
│                                   treasury, only if its charter, registrar and
│                                   steward are the ones Licio would have written,
│                                   + the dashboard (LAST-RECONCILED balances only)
├── room-ledger.ts               -- GL.7 the messages a room's members sign (open the
│                                   room, propose, vote, cancel, enact), and what each
│                                   ledger event changes in Licio
├── ledger-charter.ts            -- the room's charter as the ledger holds it: one hash
│                                   over text and law pack, exit address, voting rules
├── ledger-effect.ts             -- what a proposal does on the ledger if it passes
├── proposal-standing.ts         -- where a proposal stands: read from the ledger each
│                                   time, never stored
├── payout-limits.ts             -- caps and balance, asked when a payout is proposed
│                                   and when its vote is opened
├── voters.ts                    -- the list of voters: requests, the law pack's rules,
│                                   and the sweep that has the registrar write roles
├── registrar.ts                 -- Licio's one ledger key; it signs `setRole`, and
│                                   what opens and keeps the pool of jurors
├── deals.ts                     -- grants the ledger holds until delivery: terms, the
│                                   stage and steps read from the ledger, each side's
│                                   file, and what a deal's events change in Licio
├── jurors.ts                    -- the pool of jurors: requests, the sweep that has
│                                   the registrar write places and tells who is drawn
├── jury-duty.ts                 -- the jurors' service: cases before joining, the duty
│                                   day, points, reviews and what staff see
├── practice-cases.ts            -- the cases to practise on: disputes that are over,
│                                   disguised, and the written ones
├── wallets.ts                   -- whose linked wallet an account of the ledger is
├── data-rights.ts               -- a person's voters', jurors' and deal rows: export
│                                   and erasure
├── intents.ts                   -- WS-M.3.1 the 10-state machine of money paid IN:
│                                   idempotent create vs in-flight-inclusive deposit
│                                   limits, fail-closed WS-N preflight, quote, signed/
│                                   attach, reconcile sweep (receipts at finality),
│                                   expiry, bounded retry
├── treasury-reconciliation.ts   -- WS-M.5.2a three sources (deposits less payouts /
│                                   the same by receipt / the ledger's balance): more
│                                   than the books say is explained, less is divergent
│                                   ⇒ freeze + alert
├── proposals.ts                 -- WS-M.4 creates a proposal (who may open its type,
│                                   allowlist, prohibited targets, limits, sanctions,
│                                   budget charge) and handles its challenges
├── budgets.ts                   -- WS-M.3.2a whole-period integer refill + CAS charge, and the cost shown before a proposal
├── prohibited-targets.ts        -- fail-closed action-kind classifier (denylist +
│                                   per-type allowlist; unclassifiable ⇒ reject)
├── export.ts                    -- WS-M.5.2b versioned accounting export (final
│                                   rows only; divergent assets excluded + counted)
└── scheduler.ts                 -- the WS-M sweeps on the lease-guarded knomosis tick

apps/api/src/routes/
├── treasury-governance.ts       -- the WS-M-only surface (~20 endpoints; see below)
├── deals.ts                     -- held grants, jurors and their overseers (`/deals/*`,
│                                   `/juror/*`, `/juries/*`): the sides of a grant need not
│                                   be members of the room
└── room-governance.ts           -- the shipped WS-L.4 paths made MODE-AWARE: readiness
                                    (?target_mode + per-item checklist), the full mode
                                    machine, proposal create/list + treasury read
                                    dispatch production vs simulated

packages/governance/src/         -- pure WS-M domain math (no I/O):
├── voter-eligibility.ts         -- may a member be on the list of voters (unknown facts
│                                   are refusals)
├── ledger-rules.ts              -- a law pack's quorum, threshold, window, delay and
│                                   grace as the ledger's voting rules
├── ledger-vote.ts               -- a proposal's state from the ledger's record and turn
├── ledger-deal.ts               -- a deal's deposit, jurors' pay and clock, as the
│                                   ledger's laws have them
├── jury-duty.ts                 -- the duty day, clear answers and points of jurors
├── lifecycle.ts                 -- the 10-state payment-intent + 15-edge governance-
│                                   mode transition tables (pure data)
├── law-pack-validate.ts         -- structural + real-asset completeness validation +
│                                   canonical text/hash + fixture execution
├── action-budget.ts             -- whole-period integer refill math
└── decimal.ts                   -- exact decimal compare/add/sum/multiply (no floats)

packages/shared/src/schemas/treasury-governance-api.ts  -- the ~30 strict wire schemas
packages/shared/src/knomosis/assets.ts                  -- KNOMOSIS_ASSET_DECIMALS +
                                                           parseHumanAmountToMinorUnits
                                                           (client + server, one scale)
packages/db/src/schema/treasury-governance.ts           -- the enums and tables
packages/db/drizzle/{0082_ws_m_treasury_and_governance,0132_room_votes_on_the_ledger,0135_deals_and_juries,0138_jury_duty}.sql
                                                -- the hand-authored migrations

apps/web/src/components/treasury/  -- the member/steward surfaces (governance modal
                                      tabs + the room-header mode badge); see below
apps/web/src/lib/treasury-api.ts   -- one zod-validated client function per endpoint
apps/web/src/lib/wallet-signing.ts -- eth_signTypedData_v4 over the SHARED registry
```

## Route surface

`/v1/rooms/:roomId/…`, all flag-gated fail-closed (`governance` for reads and
governance writes, `crypto` additionally for fund movement), membership/
stewardship via the knomosis room port (404-over-403), platform staff = the
WS-J `restrict` capability:

| Path | What |
|---|---|
| `GET  governance/profile` | mode, law-pack, charter, freeze, pauses |
| `POST/GET governance/charter` | publish (steward) / history |
| `POST governance/law-packs/wsm` + `…/validate` + `…/:id/adopt` + `…/history` | register (publish-immutable) / dry-run / pre-enablement adoption (upgrades go through a `law_pack_upgrade` proposal) / history |
| `POST governance/attestations` | readiness attestations (external audit = platform) |
| `POST governance/freeze` / `pause` | a room's OWN steward freezes it; acting on a room you do NOT steward is the cross-room capability (`ROLE_INTEGRITY`, + counsel co-approval on `treasury` scope); ONLY platform unfreezes; per-operation pauses |
| `POST rooms/:id/treasury` + `GET …/dashboard` | attach the ledger room as the treasury (its ledger steward) + reconciled dashboard |
| `POST/GET treasury/payment-intents(+/:id)` + `POST …/advance` | the WS-M.3.1 intent machine (advance: preflight/quote/signed/retry; quote returns the fee) |
| `POST governance/actions/draft` | the whole message for one ledger action: open the room, or open, vote on, cancel or enact a proposal.  It is then signed and goes through `/v1/knomosis/actions/{preflight,submit}` |
| `GET/POST/DELETE governance/voter` | the caller's place on the list of voters: read, ask to join, leave |
| `GET /v1/deals/:proposalId`, `PUT …/file`, `PUT …/reply`, `POST …/draft` | a held grant: terms, offers, files, ruling, reasons and the steps open to the reader; its side's file, and its one answer to the other's; the message for one step (a ballot with its reasons) |
| `GET/POST/DELETE /v1/juror` | the caller's place in the pool of jurors, their cases, their service and their own held grants; join, leave |
| `POST /v1/juror/{entry,answers,review}` | ask for the cases before joining; answer a practice case; ask for a person to look at a place that ended |
| `GET /v1/juries/oversight`, `POST /v1/juries/decisions` | stewards with MFA: reviews, rulings that nearly all others disagree with, the quarter's bonus; let a juror back in, stand by it, or end a place for a proven bribe |
| `POST governance/proposals/:id/challenge` + `governance/challenges/:id/resolve` | member challenges; legal/capture resolutions = platform; the proposer never self-judges |
| `GET treasury/export` | steward/platform accounting export (final only) |
| `GET governance/audit-chain` | on-demand full-chain integrity verification |

Mode-aware extensions on the shipped paths (`room-governance.ts`):
`GET governance/readiness?target_mode=…` (per-item checklist + `required_for`),
`POST governance/mode` (the FULL WS-M.1.1b edge table with live readiness and a
CAS mode write), `POST/GET governance/proposals` and `GET governance/treasury`
serve the ledger-backed proposals in real-asset modes while `simulated` rooms
keep the untouched WS-L.4 practice surface, which alone has
`POST …/proposals/:id/{vote,execute}`.

## Web surfaces

Inside the existing room-governance modal (three new tabs, all fail-closed on
the `governanceEnabled` feature flag; treasury/proposals additionally require
a non-`ordinary` mode) plus the room header:

- `GovernanceModeBadge` — the server-derived §17.4 mode indicator (exhaustive
  label/tone/description SSOT in `mode-meta.ts`; changes announce via a polite
  live region).
- `GovernanceLifecyclePanel` — mode + description, `ReadinessChecklist` (live
  per-item pass/fail/not-applicable with `required_for`, steward transition
  request whose blocked outcome renders the server's live unmet list), the
  steward emergency freeze, and audit-chain verification.
- `TreasuryPanel` + `DepositFlow` — the mode-aware treasury view; the deposit
  flow walks intent → preflight → quote → the WS-L.2.6 full-disclosure preview
  → EIP-712 signature (`eth_signTypedData_v4` over the shared registry via
  EIP-6963 discovery) → the shipped WS-L action preflight + step-up-gated
  submit → intent attachment.  Amounts are exact decimal strings end to end
  (`parseHumanAmountToMinorUnits` rejects excess precision).
- `OpenRoomForm` — for the steward of a room that is not on the ledger yet: sign
  the opening, then attach the ledger room and set its deposit limits.
- `ProposalsPanel` — mode-aware list, the create form (COI required for
  spends), the steps a proposal allows now (open the vote, a ballot, put it into
  effect, the steward's cancel), and challenges.  `useRoomAction` takes each step
  from the server's message through the full preview to the ledger, and stops if
  the message is not the action that was asked for.
- `VoterRegistration` — join or leave the list of voters, with the statement
  that it is public for good before joining.
- `components/deals/DealPanel` and `JurorPanel` — the page of a held grant
  (`/deals/:proposalId`) and of a juror (`/profile/jury`).  `JuryOversightPanel` is
  the console's tab for staff.

## Invariants the implementation enforces

1. **Fail-closed flags and compliance.** Every surface requires the live
   `governanceEnabled` flag; fund movement additionally requires
   `cryptoEnabled`.  The WS-N compliance seams answer unknown/unavailable and
   real-fund environments REJECT on those answers (local/testnet record and
   proceed, mirroring WS-L.3.1b).
2. **Exact math only.** Money and tallies are decimal strings through
   `@licio/governance` `decimal.ts` (compare/add/sum/mul) — no IEEE floats
   anywhere in the path, including the client's human-amount entry.
3. **The ledger counts.** A proposal's state is computed from the ledger's record
   and its current turn at every read (`ledgerVoteStanding`).  When the ledger
   cannot be asked the answer is `unavailable`, never an old verdict.
4. **The server writes the message.** Preflight and submission draft it again and
   accept only the message they would still write, so a check that held when the
   member asked also holds when the action is sent.
5. **Caps before the vote, balance at the payout.** The law pack's caps and the
   treasury's balance are checked when a payout is proposed and when its vote is
   opened, and once more when the signed opening is on record, so that of two
   payouts opened at the same moment at least one sees the other.  A payout on
   its way to the ledger counts.  After that the members have decided: only the steward's cancel stops
   it, and the ledger refuses a payout the account cannot cover.  A freeze in
   Licio hides the enactment and does not reach the ledger.
6. **Concurrency by construction.** CAS transitions (mode, intent states)
   + partial unique indexes (one wanted place per member on a room's list of
   voters, one proposal per ledger number, audit-chain parent/genesis
   uniqueness) make every race a clean loser, not a double-spend.  What the
   ledger enacted is recorded with its audit entry in one transaction.
7. **Hash-chained audit.** Every governance action appends to the per-room
   chain; `GET governance/audit-chain` recomputes the whole chain (tamper,
   deletion-gap, and fork evidence) on demand — member-visible.
8. **Platform-moderation supremacy.** A room's OWN steward can freeze it — the
   self-protective stop; `ELECTED_ROOM_STEWARD` sits deliberately outside the
   platform `ROLE_*` namespace (STEWARD_ROLES.md).  Freezing a room you do NOT
   steward is the platform CROSS-ROOM capability and carries the doctrine
   requirements: `ROLE_INTEGRITY` + verified MFA.  `isPlatformStaff` alone is the
   WS-J `restrict` capability, i.e. ROLE_SAFETY, which is NOT sufficient.  Only
   the platform legal floor unfreezes, resolves legal/capture challenges, and attests
   external audits.

   **Tracked debt — counsel co-approval for a cross-room `treasury` freeze.**
   WS-A.1.2c requires it, and the capability set + the `denyCapability` gate that
   consults it both exist, so that path is currently REFUSED
   (`co_approval_required`) — fail-closed, which is the doctrine's own posture:
   if you cannot produce the co-approval, you cannot take the action.  Operators
   are not stranded, because a cross-room `room`-scope freeze is available and
   CASCADES onto the treasury.

   What is missing is proof of *consent*.  An earlier cut accepted a
   `co_approver_user_id` in the request and verified that the named account holds
   `compliance.counsel.approve` — but that proves the account exists, not that its
   owner reviewed or agreed to this freeze: any `ROLE_INTEGRITY` caller who knows
   a counsel user's id could name them, and the tamper-evident audit would then
   record an approval nobody gave.  That is worse than no control, so it was
   removed rather than shipped.

   **Closure target:** an authenticated approval bound to (room, scope, reason),
   single-use and short-lived — counsel POSTs an approval having seen the reason,
   the freeze consumes it.  Needs an approval store (in-memory + Drizzle, per
   `check:prod-parity`) and a migration.  Until then the refusal above stands.
9. **No pay-to-rank.** The treasury tables live in the isolated `knomosis`
   schema (soft room refs, `packages/db/src/isolation.ts` allowlist); nothing
   here feeds ranking.

## Operations

- **Sweeps** ride the lease-guarded knomosis scheduler tick behind the live
  governance flag: intent expiry, intent reconciliation (action states →
  intent states; receipts at finality), the voter lists (the registrar writes
  every role that is due), the pool of jurors (places, word to whoever is drawn,
  practice cases and the duty day), and treasury reconciliation per treasury.
- **Divergence** (a persistent inter-source linkage gap beyond the grace
  window) freezes the treasury, raises an alert, and excludes the asset from
  the accounting export until resolved.
- **Provisioning** takes two steps because the ledger answers later: the steward's
  wallet opens the room on the ledger, then attaches it
  (`POST /rooms/:id/treasury`).
- **The registrar** needs `KNOMOSIS_REGISTRAR_KEY_FILE` and action budget on its
  ledger account, one action for each role or juror's place written.  When the ledger declines a
  role, the row stays due and the sweep raises an alert.

## Testing

- `apps/api/src/__tests__/treasury-{governance-foundation,governance-routes,payments,proposals,room-ledger,deals,deal-routes}.test.ts`
  — the services and the mounted routes, over the in-memory ledger, which
  follows the ledger's own rules for rooms, roles, votes, payouts and deals.
- `apps/api/src/__tests__/jury-duty.test.ts` — the jurors' service, week by week.
- `apps/api/src/__tests__/jury-live.test.ts` — a dispute and an appeal on the real
  system, from L1's contracts to the gateway; run by hand when the pin moves.
- `apps/api/src/__tests__/knomosis-gateway-contract.test.ts` — the same client
  against the real `knomosis-gateway` (the `Knomosis Contract` CI job).
- `apps/api/src/__tests__/treasury-integration.test.ts` — the gated live-
  Postgres contract tests for the Drizzle treasury stores (CI runs them with
  service containers); `treasury-stores.test.ts` proves the SAME contract
  against the in-memory adapters, and `treasury-services.test.ts` covers the
  container port builders + the runWsmTick sweeps.
- `packages/governance/src/__tests__/` — the pure math (voter rules, ledger
  rules and states, lifecycle tables, law-pack validation, budgets, decimals).
- `apps/web/src/components/treasury/*.test.tsx` + the extended
  `RoomGovernanceDialog.test.tsx` (incl. axe) and
  `packages/shared/src/__tests__/knomosis-assets.test.ts` (exact amount math).
- The migration was additionally validated end-to-end on a scratch Postgres
  with probe statements proving every trigger, CHECK, and partial unique bites.

## Residuals (tracked)

1. **WS-N compliance engine — CLOSED** (2026-07-15;
   `docs/compliance/README.md`).  The jurisdiction/sanctions/fraud seams are
   now the real WS-N engine: the payment-intent preflight gets real fraud
   verdicts (velocity + high-value review → the reserved `flagged` state and
   the compliance fraud queue), intent creation gates on acknowledged risk
   disclosures, and a `flagged`/`blocked` intent cannot transition to
   `quoted`/`signed`/`submitted` until released.  An UNCONFIGURED deployment
   keeps the previous everything-blocked real-funds posture — fail-closed is
   unchanged.  Remaining WS-N residuals (policy population, screening vendor,
   KYC partner) are tracked in `docs/compliance/README.md`.
2. **Votes opened before the room was attached.** A proposal opened on the ledger
   between opening the room and attaching it is not listed in Licio, because
   nothing there says yet which room it belongs to.  It still counts on the
   ledger.
3. **Direct actions in a frozen room.** A freeze does not reach the ledger, so a
   passed proposal can be enacted there directly.  Licio offers the steward the
   cancel also while the room is frozen.  Accepted with the design (note 24,
   section 5).
4. **Real value.** A capped/mature deployment requires the WS-L residuals
   (external audit, cross-stack fixtures) to be closed first — those gates are
   owned by `docs/knomosis/README.md`.
