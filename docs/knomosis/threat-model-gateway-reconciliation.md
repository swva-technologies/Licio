# Threat model — gateway service, reconciliation engine, cross-chain replay

| | |
|---|---|
| Task | WS-L.1.2d |
| Status | reviewed draft |
| Date | 2026-07-06, revised 2026-12-23 for gateway contract 0.14.22 |
| Spec refs | SPEC §17 (hard boundaries), §19.5, §22.2, §23.4/§23.5, §25.6, §30.7 (K0/K2) |
| Feeds | WS-L.3.1a–c (preflight/submit), WS-L.3.4a–b (reconciliation) |

## 1. Scope and system under analysis

This document threat-models three surfaces of the Licio ↔ Knomosis integration
as implemented in `apps/api/src/knomosis/`:

1. **The gateway service path** — preflight validation
   (`preflight.ts`), signed-action submission and the §23.5 state machine
   (`submission.ts`), and the gateway transport seam (`gateway.ts`,
   `KnomosisGateway` with the fail-closed `HttpKnomosisGateway` client).
2. **The reconciliation engine** — three-source comparison and divergence
   detection (`reconciliation.ts`), fed by the post-reorg gateway event
   ingestion (`ingest.ts`) and the durable stores
   (`stores.ts`, `drizzle-knomosis-stores.ts`,
   `packages/db/src/schema/knomosis-gateway.ts`, migration
   `packages/db/drizzle/0059_ws_l_knomosis_gateway_wallets.sql`).
3. **Cross-ledger replay** of signed actions on a different deployment,
   against the EIP-712 domain of a ledger action
   (`packages/shared/src/knomosis/ledger-action.ts`, `signatures.ts`,
   `pin.ts`).

Out of scope here (covered by sibling WS-L.1.2 documents): bridge/L1 runtime
internals (WS-L.1.2a–c), on-chain privacy and linkability (WS-L.1.2e), and the
wallet-link ceremony itself (WS-L.2.3). The Knomosis kernel is treated as a
correct-but-remote authority; the gateway network path and the Licio BFF are
in scope as potentially compromised or faulty.

## 2. Trust boundaries and assets

- **Boundary B1 — client → BFF.** The browser is untrusted. Everything it
  sends (typed-data message, signature, idempotency key, preflight token)
  is re-validated server-side: the server rebuilds the ledger action from the
  message with the one function the client built the prompt with
  (`ledgerActionFor`, `packages/shared/src/knomosis/ledger-binding.ts`).
- **Boundary B2 — BFF → gateway.** The gateway is reached over HTTPS with a
  file-loaded bearer token (`HttpKnomosisGateway`, `gateway.ts`); the signed
  action is forwarded in the ledger's binary encoding. Neither the gateway nor the BFF ever
  holds user keys (`gateway.ts` header contract; SPEC §25.6).
- **Boundary B3 — gateway event stream → product DB.** Licio does not tail
  L1; it reads the ledger's log of applied actions by cursor (`ingest.ts`).
  Events are the only path by which `settled`/`finalized` reach the product
  DB.
- **Assets at risk:** treasury funds (deposits, grant payouts, bounty
  contributions), governance integrity (proposal signatures, charter
  updates, steward rotations), the accuracy of the product-side financial
  ledger, and the §17.1 hard boundaries (no pay-to-rank; enforced
  structurally by `packages/db/src/isolation.ts` wallet↔ranking isolation —
  a gateway compromise must not become a ranking input).

## 3. Attack vectors and mitigations

### V1 — preflight bypass

**Attack.** Submit a signed action without passing the seven-step preflight
pipeline (action_type → governance_mode → signature → role_permission → caps
→ sanctions → fraud_risk), or pass
preflight with payload A and submit payload B (TOCTOU substitution), or replay
one preflight pass for many submissions.

**Impact.** Unauthorized fund movement, sanctions/caps evasion, role
escalation (e.g. a member executing a steward-only `grant_payout`).

**Mitigations.**

- Submission requires a **preflight token** minted only by a full pipeline
  pass: `runPreflight` (`preflight.ts`) mints `randomBytes(24).toString('hex')`
  (192 bits, unguessable) and stores the binding in the TTL'd ephemeral store
  (`preflightTokenTtlMs`, default 5 min, clamped 10 s–1 h by the fail-closed
  config loader, `config.ts`).
- The token is **single-use**: `consumePreflightToken` uses
  `EphemeralStore.take` (`apps/api/src/identity/ephemeral-store.ts`), an
  atomic read-and-delete. A second submission with the same token gets
  `PREFLIGHT_EXPIRED` (401).
- The token is **typed-data-hash bound** (anti-substitution): `submitAction`
  (`submission.ts`) recomputes the EIP-712 digest from the *submitted*
  payload via `buildLedgerPayload` and rejects with `PAYLOAD_MISMATCH`
  (409) unless it equals `binding.typedDataHash`. The binding also pins
  `userId`, `actionType`, `roomId`, `deploymentId`, and `walletAccountId`.
- The pipeline itself fails closed at every step: unregistered action type
  (`ACTION_TYPE_UNKNOWN`), unknown/inactive deployment (`pin.ts`
  `pinnedDeployment`), frozen governance, wallet not active / not the
  signer (financial-domain HMAC comparison against `address_hash`), a room
  with no treasury on the deployment, a ledger that cannot be read, and — in
  real-funds environments — *unavailable* sanctions screening or *unknown*
  jurisdiction both reject (`preflight.ts` step 6).
- The route layer adds the WS-L.3.5 kill switch: `POST /actions/submit`
  checks `killSwitchDecision(…, 'action_submission', …)` before any state is
  consumed (`apps/api/src/routes/knomosis.ts`), and the kill-switch registry
  is itself fail-closed — an unreadable or malformed registry treats every
  switch as engaged globally (`killswitch.ts`).
- Every preflight outcome (pass or typed failure) is appended to the
  immutable audit log (`audited(...)` in `preflight.ts`; SPEC §23.5).

**Residual.** None identified. The token binds the payload hash rather than
the signature bytes, so submission verifies the signature again before it
forwards (`ledgerSignatureFailure`), and the kernel verifies it once more.

### V2 — idempotency-key collision

**Attack.** Reuse or collide an idempotency key to (a) trick the BFF into
returning another actor's result, (b) double-execute one intent, or (c)
poison the retry path so a legitimate retry executes a different action.

**Impact.** Cross-actor information disclosure; double-spend of a treasury
action.

**Mitigations.**

- **Scoping.** The key is unique per *(actor_user_id, idempotency_key)* —
  `uniqueIndex('knomosis_action_idem_idx').on(t.actorUserId, t.idempotencyKey)`
  in `packages/db/src/schema/knomosis-gateway.ts` (migration 0059). A key
  chosen (or stolen) from another user cannot address that user's record:
  `getByIdempotencyKey(input.userId, input.idempotencyKey)` filters on both
  columns (`drizzle-knomosis-stores.ts`; the in-memory store throws
  `'idempotency key already used'` on a same-scope duplicate insert,
  `stores.ts`).
- **Format.** The wire contract requires a UUID
  (`idempotency_key: uuidSchema`, `packages/shared/src/schemas/knomosis-api.ts`)
  and the column is a `uuid` type — random collision between honest clients
  is ~2⁻¹²² per pair; a deliberate self-collision only replays the caller's
  own original result without re-processing (`submitAction`, `submission.ts`).
- **Two keys, two scopes.** The gateway-facing idempotency key is *not* the
  client key: `forwardToGateway` uses `record.actionRecordId` — a
  server-minted UUID — explicitly because "nonce-only keys collide across
  actors" (`submission.ts`). A gateway outage leaves the record `submitted`
  and the scheduler re-submits with the **same** key
  (`resubmitPendingActions`), so retry-after-timeout can never
  double-execute; the fake and HTTP gateways both replay the original
  verdict for a seen key (`gateway.ts`). A key the gateway has forgotten is
  harmless too: the ledger applies one action per nonce (V3), and
  `lostVerdictFromLedger` tells a refused retry apart from an action whose
  first attempt was applied.

**Residual.** None identified beyond UUID randomness assumptions.

### V3 — anti-replay nonce reuse

**Attack.** Replay a captured signed action (same user, same deployment) to
execute it twice; or race two concurrent submissions of the same nonce.

**Mitigations.**

- **The ledger's nonce is the anti-replay mechanism.** Every ledger action
  carries its signer's account and nonce as signed fields
  (`ledgerTypedData`, `packages/shared/src/knomosis/ledger-action.ts`), and
  the kernel admits an action only when the nonce is the account's next.
  That no signed action is ever logged twice is a theorem of the ledger
  (`Runtime.nonce_never_reused`, Knomosis `LegalKernel/Runtime/ReplayProtection.lean`).
- **One live action per nonce in Licio**: the partial unique index
  `knomosis_action_ledger_nonce_uq` over (deployment, signer, nonce) covers
  every record that has not failed, so exactly one of two racing submissions
  reserves the nonce.
- Preflight asks the ledger for the account's next nonce and refuses any other
  (`NONCE_REUSED`), so a user gets a clean failure before anything is reserved.
- **Malleability twin replay** is closed independently of the nonce:
  `classifyEcdsaSignature` (`signatures.ts`) rejects any 65-byte signature
  with s > n/2, so the (r, n−s) twin of a captured signature is not a distinct
  artifact. The twin has the same nonce anyway.

**Residual.** A ledger action has no expiry: a signature captured before it was
submitted stays usable until the account spends that nonce on something else.
The Knomosis plan adds a signed expiry with the sequencing work (unit SQ.8b);
until then the user who wants to void a signature signs another action.

### V4 — cross-ledger / cross-deployment replay

**Attack.** Take an action validly signed for deployment A (testnet, or
capped production) and replay it against deployment B (mature production),
where the same wallet has an account and the nonce is next: the classic
cross-chain replay of §25.6 and the WS-L.1.2d task card.

**Mitigations.**

- The EIP-712 **domain of a ledger action names the ledger**: its salt is the
  keccak-256 of the ledger's deployment id (`ledgerSalt`, `pin.ts`), read from
  the pin and from nowhere else. The digest is
  `keccak256(0x1901 ‖ domainSeparator ‖ hashStruct)`, so a signature for
  ledger A **cannot verify** on ledger B. The kernel computes the same domain
  from its own id; that one signed message names one action is a theorem
  (`Authority.signingInputWith_injective`, Knomosis).
- The domain carries no chain id, on purpose: the ledger is not an EVM chain,
  and a made-up number would have the user add a network that does not exist.
  The salt does the work a chain id would.
- The gateway is asked which ledger it serves: `HttpKnomosisGateway` compares
  `/v1/info`'s `deploymentId` with the pin before any call, so a gateway wired
  to another ledger is refused.
- The message carries Licio's own `deploymentId` and `roomId` too, and
  `buildLedgerPayload` refuses a message that names another deployment, room
  or treasury (`DOMAIN_MISMATCH`).
- Deployments are closed-world: `pinnedDeployment()` returns `undefined` for
  any id not in `pin.config.json` (fail closed), non-local deployments may
  not carry sentinel pins, and one `(environment, chainId)` pair is unique
  per deployment (`knomosis_deployment_env_chain_idx`,
  `knomosis-gateway.ts`).
- Contract-wallet (EIP-1271) signatures are refused for ledger actions. For
  the governance signatures Licio itself verifies, the verifier is
  chain-scoped: a chain with no endpoint, or any RPC error, verifies as
  **false** (`createContractTypedDataVerifier`, `signatures.ts`).

**Residual.** Two ledgers started with the same deployment id would share a
domain. Knomosis derives the id at deployment; review of `pin.config.json`
changes (CI gate `scripts/check-knomosis-pins.ts`) is the control here.

### V5 — unknown-verdict / gateway protocol violation

**Attack.** A compromised or buggy gateway returns a novel verdict value, a
malformed body, or an unexpected status, hoping the BFF treats ambiguity as
acceptance (optimistic failure mode).

**Mitigations.**

- `HttpKnomosisGateway.submitAction` (`gateway.ts`) parses the verdict with
  a **closed** schema (`gateway-schemas.ts`). An answer that cannot be read,
  or whose `accepted` disagrees with its `verdict`, is **unknown, not
  accepted**: the record stays `submitted` and the same bytes are forwarded
  again.
- Only an answer that says the request itself was unreadable (`ParseError`,
  or 400, 413, 415, 422) and a gateway that serves another contract or ledger
  are a `protocol_error`, which `forwardToGateway` (`submission.ts`) records
  as `failed`; the action is never advanced to `accepted`.
- Reads are equally defensive: an answer of the wrong shape is `unavailable`,
  so it never enters reconciliation as data.
- The contract is tested against the real gateway in CI (the `Knomosis
  Contract` job), so a drift in shape is caught before it can be a run-time
  surprise.
- An **unconfigured gateway** (`deps.gateway() === null`) rejects with 503
  *before* the preflight token or nonce is consumed (`submitAction`), so
  nothing is burned when the surface is off.

**Residual.** A `protocol_error` verdict marks the record `failed` even
though a hostile gateway may have applied the action. This is the safe
direction: when the log then shows it applied, `ingest.ts` ties the event to
the record and reconciliation (V8) reports "failed record but the ledger
applied it".

### V6 — gateway state desync

**Attack.** The gateway's event stream and Licio's product DB drift apart:
a cursor gap drops balance/freeze-affecting events; SSE resume or cursor
overlap replays events; standing snapshots are read at inconsistent seqs.

**Mitigations.**

- **The 409-gap rebuild-before-resume rule** (`ingest.ts`): a `gap` result
  (cursor behind the retained window — `GET /v1/events` 409 `{oldestSeq}`
  in `gateway.ts`) records a **critical** `halted_event_gap`, fires the
  `knomosis.ingest.gap` alert, and halts; reconciliation halts with it.
  `rebuildFromSnapshot` then judges every in-flight action by its account's
  next nonce on the ledger. One whose nonce is unspent goes on; one whose
  nonce is spent may have been applied in the lost range and is `frozen`, so
  that no retry can mistake "spent" for "spent on something else". An account
  that cannot be read leaves the deployment halted.
- **Duplicate delivery is a no-op** by construction: event ingestion is
  idempotent over the partial unique key
  `(deployment_id, gateway_seq, gateway_index)`
  (`on_chain_event_gateway_key_idx`, `knomosis-gateway.ts`;
  `OnChainEventStore.ingest` returns `inserted: false` and `ingest.ts`
  applies the same transition again, which is a no-op), so resume overlap can
  never double-apply a `settled` or double-write receipts. The cursor moves
  only past a whole log entry.
- **State transitions are machine-checked**: events drive
  `applyTransition` through the §23.5 `VALID_SUBMISSION_TRANSITIONS` table
  (`submission.ts`); an out-of-order or contradictory event (e.g.
  `finalized` → `accepted`) is rejected and logged, never applied.
- **A spent nonce is not taken as proof of what was applied.** The entry that
  spent it must also show the action's exact money moving (`appliedIn`,
  `ingest.ts`); when it does not, the signer used the nonce elsewhere and the
  action has `failed`.
- Reads name the log position they reflect (`seq`), so consumers know *at
  which entry* a snapshot was taken — consumed by the watermark rule in V8.

**Residual.** An action frozen by a rebuild moves again only if its event is
still in the retained window; otherwise an operator settles it by hand from
the ledger's log.

### V7 — an event Licio cannot read

**Attack.** The gateway ships a contract whose events mean something else (a
renamed field, a new way to move a balance), a permissive consumer skips them,
and the product DB silently diverges.

**Mitigations.**

- **A new contract is refused as a whole**: the client checks the gateway's
  `contractVersion` against the pin before every read (V5), so ingestion of a
  release this build was not tested with does not start.
- The two event types that settle an action, `nonceAdvanced` and
  `balanceChanged`, are parsed with their exact schemas
  (`gateway-schemas.ts`). One that does not fit stops ingestion where it is,
  with the `knomosis.ingest.unreadable_event` alert and the cursor unchanged.
- Events of other types are passed over deliberately: the log is everybody's,
  and nothing in them can settle one of Licio's actions, which is found by its
  signer's nonce alone.
- What an unknown event could still have done to a room's money shows up in
  the treasury comparison (V8), which reads the ledger's balance and not the
  event history.

**Residual.** While ingestion is stopped users can still submit (verdicts are
synchronous); their actions sit `accepted` until it resumes. This is by design
(verdict authority is the kernel), but operator runbooks must treat the alert
as paging severity.

### V8 — reconciliation false-negative (missed divergence)

**Attack.** The three-source comparison (product DB, Knomosis receipts, the
ledger) reports "match" while state has actually diverged —
by comparing snapshots taken at different seqs, by classifying a real loss
as in-flight timing, or by omitting an asset/entity from the comparison.

**Mitigations — completeness requirements as implemented.**

- **The watermark rule** (`reconciliation.ts`): a balance snapshot older than
  the event cursor is not judged, so a deposit Licio already counts cannot
  look like missing money. Every appended `ReconciliationResultRecord`
  carries `lowWatermarkSeq`, so any result is auditable against the cursor it
  was decided at.
- **In-flight is a named outcome, not a match**: `decideActionReconciliation`
  returns `in_flight` for `submitted/accepted/settled/challenged/frozen` — these
  are excluded from both match and mismatch counts, so timing lag neither
  masks a loss (it is re-checked next sweep; the record stays
  unreconciled) nor spams false criticals.
- **Both directions are checked for actions**: a `finalized` record with *no*
  indexed event is a mismatch, and a `failed` record that the ledger applied
  is a mismatch (covers the V5 residual). A missing or disagreeing receipt is
  a mismatch too.
- **Each room's treasury account is compared with the ledger's own balance**:
  finalized deposits less finalized payouts, less the payouts still in
  flight and those erased with their account before they were confirmed
  (public receipts in the state `unconfirmed`, with no owner). Only a *shortfall* is a divergence, because anyone may pay into a
  treasury on the ledger directly; money that arrives unannounced is a gift,
  not a loss.
- **Classification cannot round a material delta to zero**:
  `classifyDivergence` uses exact decimal comparison (`decCompare`/`decSum`
  from `@licio/governance`, no floats), and the default critical threshold
  is **1 minor unit** (`divergenceCriticalThresholdMinorUnits: '1'`,
  `config.ts`) — outside the in-flight window, *any* unexplained nonzero
  delta is critical.
- **Consequences are wired, not advisory**: a critical divergence fires the
  un-silenceable `knomosis.reconcile.critical_divergence` alert and opens a
  treasury freeze **review** (human decides, never an automatic freeze), and
  `canExpandTreasury` enforces §28.3 — treasury limits may expand only when
  `listUnresolvedMismatches` is empty ("the gap must be zero or explained
  before expansion").

**Residuals (tracked).**

1. Action-mismatch severity uses `message['amount'] ?? '0'` as the delta. The
   governance actions that will carry no amount (Knomosis plan unit GL.7)
   would classify as *warning*. Warnings still block §28.3 expansion and still
   surface in `listUnresolvedMismatches`; a dedicated severity rule comes with
   those actions.
2. Money paid into a treasury outside Licio is not shown to the room as a
   deposit of anyone's; it only raises the balance.

## 4. Replay test scenarios (input to WS-L.3 test plans)

Each scenario must exist as an automated test before the K2 exit
(SPEC §30.7); several already have unit coverage in
`apps/api/src/__tests__/` — the WS-L.3 suites must keep all of them green.

1. **Domain swap:** sign a deposit for ledger A; submit against ledger B.
   Expect `SIGNATURE_INVALID`: recovery under B's salt yields another signer.
2. **Message/deployment mismatch:** message `deploymentId` = A, request
   `deploymentId` = B. Expect `DOMAIN_MISMATCH` before any token is minted.
3. **Same-deployment replay:** submit the same signed action twice with two
   fresh idempotency keys. Expect the second to fail `NONCE_REUSED`.
4. **Malleable twin:** flip s → n−s on a captured signature. Expect a refusal
   before recovery (`classifyEcdsaSignature`).
5. **A nonce spent elsewhere:** the log shows the nonce spent without the
   action's money moving. Expect the record to fail, not settle.
6. **Retired/frozen deployment:** replay against a pinned deployment with
   `status ≠ active`. Expect `DEPLOYMENT_UNKNOWN`.
7. **Contract wallet:** an EIP-1271 signature on a ledger action. Expect a
   refusal at preflight.
8. **Lost verdict:** the ledger applies the action and the answer is lost;
   re-run `resubmitPendingActions`. Expect exactly one application, and the
   record settled by its log entry rather than `failed`.
9. **Gap-then-resume:** truncate the event window, ingest, expect
   `halted`/`gap`, a critical `halted_event_gap` and the cursor unchanged;
   then `rebuildFromSnapshot`, and expect in-flight actions with a spent nonce
   to be `frozen`.
10. **Unreadable event:** a `nonceAdvanced` of another shape. Expect
    `halted`/`unreadable_event` and the cursor unchanged.
11. **Another contract:** a gateway whose `/v1/info` names another version or
    ledger. Expect every call to be refused.

## 5. Summary of residual risks

| # | Residual | Severity | Tracking |
|---|----------|----------|----------|
| R1 | A ledger action has no expiry; a captured signature is usable until its nonce is spent | medium | Knomosis plan unit SQ.8b |
| R2 | An action frozen by a gap rebuild whose event is gone needs an operator | low | accepted; the retained window is the operator's to size |
| R3 | Actions without an amount would classify as warning | low | Knomosis plan unit GL.7, with those actions |

## 6. Review status

Per the WS-L.1.2d testing criteria this document requires security review by
at least two engineers; it is a **reviewed draft** pending the second
sign-off. The scenarios in §4 are the normative input to the WS-L.3
preflight/submit and reconciliation test plans (WS-L.3.1a–c, WS-L.3.4a–b).
