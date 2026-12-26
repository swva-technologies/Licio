# Threat model — L1 bridge attack surface

| | |
|---|---|
| Task | WS-L.1.2a |
| Status | reviewed draft |
| Date | 2026-07-06, revised 2026-12-26 for Knomosis 0.14.64 |
| Spec references | SPEC §17.2, §17.6, §19.5, §22.2, §23.4/§23.5, §25.6, §30.7 (K0) |
| Dependencies | WS-L.1.1b (architecture boundaries), WS-L.1.1b-1 (validated finality/withdrawal facts) |
| Review requirement | security review by at least two engineers before this leaves draft (WS-L.1.2a testing criteria) |

## 1. Scope and system model

This document threat-models the **Knomosis L1 bridge** — the Solidity settlement
layer of the four-layer stack SPEC §17.2 defines: formal kernel (Lean 4),
Solidity settlement (L1 bridge, inbox, state claims and their refuter,
sequencer bonds), Rust runtime, and the Licio application layer. Per §17.2, Licio treats Knomosis's formal-verification
claims as *engineering inputs requiring production validation, not a
substitute for security audit* — nothing below assumes an unvalidated
finality, withdrawal-timing, or fault-proof-window property. Measured values
come from the WS-L.1.1b-1 validation memo
(`docs/knomosis/finality-validation-memo.md`, referenced by
`apps/api/src/knomosis/pin.config.json` `validation_memo`); values marked
provisional there are launch-blocking for testnet promotion.

**Licio's consumption posture (gateway contract 0.14.64).** Licio never observes
L1 directly and never holds user or bridge keys (§17.3.1; non-custodial
connector is the MVP custody model, §17.10). The BFF consumes the
`knomosis-gateway` HTTP/JSON surface
(`apps/api/src/knomosis/gateway.ts`): synchronous kernel verdicts on
`POST /v1/actions`, reads that name the log position they reflect, and the
ledger's **log of final entries**, read by cursor. L1 finality and reorg handling are therefore **upstream**
(Knomosis `knomosis-l1` + kernel); Licio's contribution is a strictly
**fail-closed consumption posture**: an unparseable or unknown verdict is
never an accept, an event that does not read as the contract says halts
ingestion, a gateway of another contract version is refused, and an
absent gateway degrades every caller closed.

**Exposure model.** Because Licio custodies nothing, a bridge compromise harms
Licio users through three channels: (a) loss of user/treasury funds deposited
into the bridge, (b) divergence between Licio product state (action records,
deposit ledger, governance outcomes) and on-chain truth, and (c) UX deception
— Licio presenting a taken-back, censored, or stolen state as final.
The Licio-side mitigations below target (b) and (c) directly and bound the
blast radius of (a) via caps, gates, and switches; preventing (a) at the
contract level is Knomosis's responsibility, validated by external audit
before real funds (§17.11 production gates).

## 2. Bridge components in scope

1. **Deposit/withdrawal flows** — L1 escrow in the bridge contract, L2
   crediting, withdrawal initiation, the seven days a claim stands, L1 release.
2. **State claims** — anybody with a claimant's bond claims the state roots of a
   six-hour period on L1.
3. **Refutation** — anybody deletes a false claim in one transaction, in which
   L1 runs the disputed step itself; the whole bond of the claimant burns.
4. **Sequencer bonds** — the bond behind a seat, burned when its holder does not
   post what it promised.
5. **The exit** — a ledger that has not settled for 31 days can be closed by
   anybody, and the bridge pays its users from the last settled state.
6. **Migration paths** — the contracts have no role and no upgrade, so a new
   version is a new deployment (§17.3.3 prohibits altering immutable settlement
   parameters absent a documented, reviewed migration).

## 3. Attack vector analysis

Likelihood is assessed for the pinned deployment class (audited
proof-carrying rollup with fault proofs) under the M4/M5 capped-production
posture; impact is assessed against user funds plus Licio product integrity.

| # | Vector | Likelihood | Impact | Knomosis mitigation | Licio mitigation |
|---|--------|-----------|--------|--------------------|------------------|
| V1 | Bridge fund theft (contract exploit) | Low | Critical — total loss of escrowed funds | Lean-mirrored Solidity, whose step contracts are proved equal to their model; refutation of false state; no upgrade key and no role; external audit (§17.11 gate) | The ledger's id in every signature and the bridge address, from the pin alone (`pin.ts`); `treasury_execution` + `action_submission` kill switches (`killswitch.ts`); deposit caps + `canExpandTreasury` gate (`reconciliation.ts`); critical-divergence alert + treasury freeze review |
| V2 | State-root manipulation (invalid root posted, proof suppressed) | Low | Critical — fraudulent withdrawals, corrupted balances | Seven days in which anybody refutes a false claim in one transaction; the claimant's whole bond burns | Three-source reconciliation (`reconciliation.ts` `reconcileDeployment`); halt-on-gap ingestion (`ingest.ts`); `canExpandTreasury` blocks growth while any mismatch is unresolved; five kill switches for containment |
| V3 | Censorship (sequencer refuses actions; bridge-level deposit/withdrawal censorship) | Medium | Medium — denial of service, stranded exits; no direct fund loss | The L1 queue, which no sequencer can refuse; relayed batches of signed actions; sequencers drawn turn by turn; the exit when nothing settles (validation required per WS-L.1.1b-1) | Submission leaves the record `submitted` for idempotent re-submit, never silently dropped (`submission.ts`); reconciliation classifies persistent non-reflection as mismatch → alert; `wallet_connection`/`action_submission` switches stop new intake during an incident; §17.11: Knomosis never blocks non-wallet journeys |
| V4 | Sequencer compromise (key theft; malicious ordering/insertion) | Medium | High — invalid or reordered actions until fault-proofed; MEV-style abuse | An action needs its signer's signature on L1 too; a turn lasts six minutes and the next holder is drawn; a broken promise burns the seat's bond; a false root can be refuted | Every action Licio submits is user-signed EIP-712 with domain separation and the account's own next nonce (`signatures.ts`, `submission.ts`) — a compromised sequencer cannot mint Licio-side actions; event-stream state transitions validated against the §23.5 state machine (`submission.ts` `VALID_SUBMISSION_TRANSITIONS`) |
| V5 | Refutation gaming (floods of false claims, claims stacked on true ones, timing at the end of the window) | Medium | High — delayed finality, wrongly finalized roots at the margin | A true claim cannot be refuted (`refute_sound`) and an honest claimant loses nothing (`honest_bond_safe`); refuting needs no bond and is refunded from the burned one; every false claim costs a whole bond | a dispute is about a claimed state root, never about an action, so it moves no action's state; reversibility statements in the pin (`pin.config.json`) tell users an action is reversible until the challenge period ends; `finalized` requires an entry of the gateway's final log, never inferred |
| V6 | Withdrawal-delay exploitation (finality misrepresentation, exit-race/mass-exit congestion, social engineering during the window) | Medium | Medium–High — double-spend-style UX deception; users act on unsettled funds | The delay is the seven days in which a claim can be refuted; a user who will not wait can sell the withdrawal on L1 | Per-deployment `confirmation_depth` + per-action-type `reversibility` are pinned (`pin.ts` schema, served via the deployment manifest in `routes/knomosis.ts`) and must match the memo; `accepted` ≠ `finalized` in every user surface; a receipt is written only once its action is final (`receipts.ts`, `ingest.ts`) |
| V7 | Migration-path attack (malicious upgrade, law-pack swap, deployment substitution) | Low | Critical — funds or governance redirected to attacker contracts | No contract can be changed or replaced in place; a new version is a new deployment, with another ledger id in every signature (§17.3.3) | The pin file is the single source of deployment truth: strict zod at boot, sentinel values rejected outside `environment=local`, bridge + verifying contract must be allowlisted (`pin.ts` `pinConfigSchema.superRefine`); any pin change requires a reviewed PR (`pin.config.json` `$comment`); an unknown `deployment_id` fails closed (`pinnedDeployment` → undefined → reject) |

### V1 — bridge fund theft

The classic bridge catastrophe: a re-entrancy/logic bug in the escrow drains
the L1 contract. There is no upgrade key to steal, and nobody who could stop it. Likelihood is low for an
audited, formally mirrored contract but the impact is total, so Licio treats
it as the design-basis incident. Licio cannot prevent the exploit; it can
(1) refuse to route users to any other ledger — what a wallet signs names
the pinned ledger in its domain (`ledgerSalt`, `pin.ts`), the gateway must
report that same ledger id, and the bridge address comes from the pin alone;
(2) stop the bleeding — the `treasury_execution` and `action_submission`
switches engage globally in one operator action and take effect on the next
request (no cache TTL, `killswitch.ts` `killSwitchDecision` reads the store
on every decision); (3) keep the loss capped — deposit limits per
user/room/period (§17.6) and the `canExpandTreasury` §28.3 gate mean the
escrowed amount at any time is bounded and cannot have grown while any
unexplained divergence existed.

### V2 — state-root manipulation

A malicious claimant claims a root that credits balances that never existed or
erases withdrawals. The primary defense is that anybody can refute it on L1 for
seven days;
Licio's job is to notice the product DB and the chain-derived view diverging.
`reconciliation.ts` `reconcileDeployment` compares product-DB action state,
Knomosis receipts, and the ledger event that applied each action, and compares
the finalized deposits and payouts of each room with what its treasury account
holds on the ledger, per asset (a snapshot older than the event cursor is not
judged). Any critical divergence fires the un-silenceable
`knomosis.reconcile.critical_divergence` alert and opens a treasury freeze
*review* (human decides), and `canExpandTreasury` returns `allowed: false`
while any mismatch is unresolved — a manipulated root cannot be leveraged
into expanded treasury limits.

### V3 — censorship

A sequencer that drops Licio-originated actions, or bridge-level censorship
of deposits/exits, is a liveness failure. The L1 queue and the exit
are upstream and **must be validated, not assumed** (WS-L.1.1b-1 flags
unvalidatable assumptions as launch blockers). Licio-side, a censored action
never silently disappears: `submission.ts` leaves it `submitted` for the
scheduler's idempotent re-submit, and reconciliation eventually classifies a
persistently non-reflected action as a mismatch. §30.7 guarantees censorship
of the financial plane never degrades the social product: Knomosis production
never blocks story submission, reading, ranking, or non-wallet journeys.

### V4 — sequencer compromise

A stolen sequencer key cannot forge Licio user actions: every submitted
action is EIP-712-signed by the user's wallet in a domain that names the
ledger, with low-s enforcement and the account's own next nonce, which the
kernel accepts once (`signatures.ts`, `submission.ts`). The residual sequencer power is ordering and
inclusion abuse (V3) and invalid state (V2), both handled above. State
transitions arriving from the event stream are constrained by the §23.5
machine — an event sequence that implies an illegal transition (e.g.
`finalized` → `submitted`) is rejected and logged rather than applied.

### V5 — refutation gaming

A flood of false claims delays finality or, if nobody can refute them all in
time, finalizes an invalid root. Licio's exposure is presenting contested
state as settled. A dispute deletes a claimed root and changes no action, and
a receipt is written only for an action whose log entry L1 has made final
(`writeReceipts`, `ingest.ts`). Licio does not run its own watcher; watching
claims is the role of `knomosis-l1 --watch` (threat-modeled in WS-L.1.2b). This is
a tracked gap (§5, G4).

### V6 — withdrawal-delay exploitation

The withdrawal window is itself a mitigation, but it creates a deception
surface: convincing a user (or Licio's own UI) that unfinalized funds are
final enables double-spend-style fraud (WS-L.1.1b-1 security note). The
Licio control is structural: `confirmation_depth` and per-action
`reversibility` wording are **pinned per deployment** in
`pin.config.json`, validated by `pin.ts` (`confirmation_depth:
z.number().int().min(0)`, reversibility required for every registered action
type), sourced from the measured WS-L.1.1b-1 memo, and served to the client
through the deployment manifest (`routes/knomosis.ts`). The transaction
preview derives its reversibility statement from the same pin, so preview and
truth cannot diverge. An action is `finalized` only once its entry is in
the gateway's log, which has final entries only; until then it is `accepted`.

### V7 — migration-path attack

Substituting a hostile contract or deployment is the supply-chain variant of
V1. The pin file is the choke point: `KNOMOSIS_PIN` is parsed with a strict
schema at import time and the process refuses to boot on a malformed pin;
sentinel (all-zero) commit/manifest hashes are accepted only for
`environment=local`; duplicate deployment ids are rejected; and every
runtime lookup goes through `pinnedDeployment()` which fails closed on an
unknown id. Changing any pinned value requires a reviewed PR
(`pin.config.json` `$comment`). Contract-manifest and ABI hashes bind the
deployment to the audited artifacts (§25.6 pinning requirement).

## 4. Licio-side mitigation inventory

Every mitigation cited above, with its concrete artifact:

- **Five kill switches** (`apps/api/src/knomosis/killswitch.ts`):
  `wallet_connection`, `payment_intent_creation`, `action_submission`,
  `treasury_execution`, `governance_voting`
  (`packages/shared/src/schemas/knomosis-api.ts` `KILL_SWITCH_IDS`).
  Consumers: `routes/wallet.ts` (connection, 503), `routes/knomosis.ts`
  (submission, 503 — preflight stays available), `knomosis/simulation.ts`
  (payment-intent creation, governance voting), `knomosis/wiring.ts`
  (treasury execution, governance voting). Properties: durable registry in
  the shared config store; global > region > room scope precedence; no cache
  (immediate effect); **fail-closed** — an unreadable/malformed registry
  engages every switch globally; unknown requester region is treated as
  inside every engaged region scope; two-person deactivation
  (`requestKillSwitchDeactivation` / `confirmKillSwitchDeactivation` reject
  the same operator); every change audited. This satisfies the §28.3
  no-silent-disable principle for the switch mechanism itself.
- **Pinned deployment facts** (`apps/api/src/knomosis/pin.ts` +
  `pin.config.json`): commit, chain, bridge + verifying contract addresses,
  ledger id, manifest/ABI hashes, confirmation depth, reversibility
  wording. Strict zod, boot-time fail-closed, sentinel-local-only rule.
- **Confirmation-depth configuration**: per-deployment
  `confirmation_depth` in the pin, sourced from the WS-L.1.1b-1 memo and
  exposed via the deployment manifest (`routes/knomosis.ts`). Reorg depth is
  applied upstream; the pinned value documents and cross-checks the
  assumption the memo validated.
- **Ingestion halt on an unreadable event** (`apps/api/src/knomosis/ingest.ts`
  `ingestGatewayEvents`): an event Licio reads that has another shape fires
  `knomosis.ingest.unreadable_event`, and the cursor does not advance.
- **Treasury expansion gate** (`apps/api/src/knomosis/reconciliation.ts`
  `canExpandTreasury`): §28.3 — expansion is allowed only when
  `listUnresolvedMismatches` is empty; the zero-or-explained-gap invariant is
  a precondition, not a report.
- **Divergence classification and escalation** (`reconciliation.ts`
  `classifyDivergence`, `raiseDivergence`): informational/warning/critical
  by configured threshold (`config.ts`
  `divergenceCriticalThresholdMinorUnits`, default `1` minor unit); critical
  pages ops and opens the treasury freeze review (human decision, never an
  automatic freeze).
- **Fail-closed gateway client** (`gateway.ts` `HttpKnomosisGateway`):
  an unknown verdict is never an optimistic accept; an unreadable answer →
  unavailable; another contract version or ledger → refused; absent gateway →
  every caller degrades closed.
- **Crypto flag default-off** (`config.ts` `cryptoEnabled`): the single
  runtime source of truth; any config-store read or parse failure keeps the
  entire financial surface off.
- **Blast-radius containment** (`packages/db/src/isolation.ts`): the
  WS-D.3.2 BFS proof that no SQL join path connects the wallet/Knomosis
  bounded context to ranking/attention — a bridge incident cannot cascade
  into the social plane, and §22.2 keeps the entities in a separate bounded
  context.
- **Receipt privacy under incident** (`receipts.ts`): public receipts are
  key-set-allowlisted, so incident forensics and audit-log exports never leak
  §19.5 never-on-chain fields.

## 5. Reorg handling — upstream, with a fail-closed consumer

L1 finality and reorg handling live in Knomosis (`knomosis-l1` + kernel).  The
gateway shows an accepted action at once and says that L1 can still take it
back (`confirming`); its event log has final entries only, so nothing Licio
stores is ever undone.  An accepted action whose entry was taken back is sent
again (`reopenTakenBack`, `submission.ts`).
Licio's posture on any upstream irregularity is fail-closed: unreadable event →
stop; gateway unavailable → degrade closed.

## 6. Gaps between Knomosis mitigations and Licio requirements

- **G1 — single point of trust in the gateway indexer.** Licio's third
  reconciliation source is gateway-mediated; a *fully* compromised gateway
  could serve internally consistent false state. The treasury comparison and
  the watermark rule detect omission, not coherent fabrication. Requirement: an independent read path (second indexer or spot
  chain observation) before mature production.
- **G2 — acceptance is not settlement.** An accepted action is tied to the
  ledger only once its final log entry has been read; until then it is shown
  as accepted, never as final.
- **G3 — no non-local deployment pinned.** `pin.config.json` currently pins
  only the sentinel `local` deployment; `confirmation_depth: 0` and the
  toolchain/fixture refs are sentinels. Testnet promotion is blocked until
  the WS-L.1.1b-1 memo supplies measured values.
- **G4 — no Licio-side watcher.**
  Licio depends entirely on upstream watchers (see V5; runtime
  observation is WS-L.1.2b scope).
- **G5 — the contract test runs in demo mode only.** CI builds the gateway of
  the pinned commit and compares the signing corpus, but no run against a
  deployed stack exists yet (Knomosis plan unit LI.4).

## 7. Residual risks and acceptance criteria

Per the implement-the-improvement rule, each residual carries a tracked
closure target — none is accepted by documentation alone.

| Residual | Accepted until | Closure target |
|----------|----------------|----------------|
| G1 gateway single-trust | testnet (K2/K3) only; capped production requires the reorg/reconciliation tests of §17.11 | WS-L.3.3b/WS-L.3.4a hardening + WS-O monitoring; external audit of backend gateways (§17.11) |
| G2 acceptance is not finality | as long as the final log is the only path to `finalized` and reconciliation runs at ≤ `reconciliationIntervalMs` (15 min default) | none needed: L1 finality is a property of Ethereum |
| G3 sentinel-only pin | local/dev only — the `pin.ts` sentinel rule structurally blocks a testnet deployment with sentinels | WS-L.1.1a-1 + WS-L.1.1b-1 memo with measured values |
| G4 no first-party watcher | until mature production (K5) | WS-L.1.2b runtime threat model → WS-O.1.4 security tests |
| G5 missing CI gates | pre-testnet only (boot-time zod already fails closed) | WS-L.1.1d cross-stack fixture gate; land `scripts/check-knomosis-pins.ts` |
| Bridge contract exploit despite all controls | never accepted for real funds without the full §17.11 gate set (external contract audit, bug bounty live, tested freeze controls) | §30.7 K4 production gates; WS-L.1.3a/b |

## 8. Review record

- 2026-12-26 — revised for Knomosis 0.14.64, whose contracts have no roles, no
  upgrades, one-transaction refutations and an exit.
- 2026-07-06 — drafted from the landed WS-L implementation; all cited
  artifacts verified against `apps/api/src/knomosis/` at the
  `claude/room-lens-authoring-ux` branch head.
- Pending: sign-off by two engineers (one security) per WS-L.1.2a testing
  criteria; each §7 closure target must map to a WS-L.3 or WS-O task before
  the K2 testnet gate.
