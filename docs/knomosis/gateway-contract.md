# The knomosis-gateway contract as consumed by Licio

| | |
|---|---|
| Status | reviewed draft |
| Date | 2026-12-23 |
| Task | WS-L.3 intro (`docs/planning/13-knomosis-and-wallets.md`, "Gateway transport contract"); Knomosis plan units LI.1 to LI.3 |
| Contract pin | `gateway_contract_version` and `knomosis_commit` in `apps/api/src/knomosis/pin.config.json`, validated at boot by `apps/api/src/knomosis/pin.ts` (fail-closed strict zod). The version is the Knomosis release, which is also the OpenAPI document's `info.version` and the `contractVersion` of `GET /v1/info` |
| Upstream artifact | the OpenAPI 3.1 document `docs/api/gateway.openapi.yaml` of that Knomosis commit |

This document records the `knomosis-gateway` HTTP contract **as Licio
consumes it**, not the gateway's own documentation.  Where the gateway plan
and Licio's doctrine disagree (pay-to-rank, §8), Licio's reading is normative
for this repository.

Relevant specification anchors: SPEC §17 (Knomosis integration and hard
boundaries), §19.5 (on-chain privacy), §22.2 (bounded-context entities),
§23.4/§23.5 (financial endpoints and action states), §25.6 (wallet and
gateway security), §30.7 (K2 testnet-gateway phase).

## 1. Two endpoint families

- **Web-facing (`/v1/knomosis/*`, browser → Licio BFF).** Session-cookie +
  CSRF authenticated, zod-validated routes in
  `apps/api/src/routes/knomosis.ts` (deployments, manifest, ledger account
  lookup, check, preflight, submit, action status, standing, receipts, kill-switch
  admin) and the wallet-link surface in `apps/api/src/routes/wallet.ts`.
  Everything except the admin surface requires the fail-closed runtime crypto
  flag (`apps/api/src/knomosis/config.ts`, `cryptoEnabled` default `false`);
  submission also honours the action-submission kill switch
  (`apps/api/src/knomosis/killswitch.ts`).
- **Service-facing (gateway `/v1/*`, Licio BFF → gateway).** Consumed only
  through the `KnomosisGateway` interface in
  `apps/api/src/knomosis/gateway.ts`.  The browser never talks to the
  gateway; no gateway URL or token reaches the client bundle.

| Gateway endpoint | Purpose | Consumer |
|---|---|---|
| `GET /v1/info` | which contract and which ledger this is | every call, through `HttpKnomosisGateway` (§2) |
| `POST /v1/actions` | submit a signed action, answered with a verdict | `submission.ts` |
| `POST /v1/actions/check` | whether an action would run now, and each thing the ledger asks of it | the check route, `submission.ts` |
| `GET /v1/addresses/{address}`, `GET /v1/actors/{actorId}` | an account: its id, its key's address, its next nonce | the account lookup route, preflight, lost verdicts, the rebuild after a gap |
| `GET /v1/actors/{actorId}/balances`, `…/budget` | what an account holds; its action budget | `standing.ts`, `preflight.ts`, `reconciliation.ts` |
| `GET /v1/limits` | the most an action signed now should be allowed to cost, and until which turn | the account lookup route, `treasury/room-ledger.ts`, `treasury/registrar.ts` |
| `GET /v1/rooms/{room}` | a ledger room, its steward and its treasury account | attaching a room treasury (`treasury/treasury.ts`) |
| `GET /v1/deals/{payer}/{deal}`, `…/jury` | a deal the ledger holds money for, and its jury's seats | `treasury/deals.ts` |
| `GET /v1/juries/{pool}`, `…/places/{place}` | the pool of jurors, and who has a place in it | `treasury/jurors.ts`, `treasury/deals.ts` |
| `GET /v1/events?since=&limit=` | the ledger's log, by cursor | `ingest.ts` |

Three implementations of the interface exist: `HttpKnomosisGateway`
(production), `FakeKnomosisGateway` (a small in-memory ledger for dev and
tests), and *absent*: with no gateway configured `services.gateway()` returns
`null` and every consumer degrades closed.

## 2. The pinned contract is checked twice

- **At run time.**  Before any call, `HttpKnomosisGateway` reads
  `/v1/info` and compares `contractVersion` and `deploymentId` with the pin.  A
  match is trusted for 60 s; a mismatch or an outage is never remembered.  On a
  mismatch an action is refused (`protocol_error`) and a read is
  `unavailable`.
- **In CI.**  The `Knomosis Contract` job checks out `knomosis_commit`,
  compares the vendored signing corpus with that commit's, builds that
  commit's gateway, and runs `knomosis-gateway-contract.test.ts` against it in
  demo mode.  Every schema in `gateway-schemas.ts` reads a real answer there.

Moving the pin is one change: the two fields, and the corpus if it moved.

## 3. What a wallet signs, and what is sent

The wallet signs the **ledger's own action** as EIP-712 typed data whose
fields are the action's (`ledgerTypedData` in
`packages/shared/src/knomosis/ledger-action.ts`): the domain is the name
`Knomosis`, version `1` and a salt that names the ledger; there is no chain id
for the user to add.  Which ledger action each Licio action is, is decided in
one function, `ledgerActionFor` (`packages/shared/src/knomosis/ledger-binding.ts`),
which the browser uses to build the prompt and the server uses to rebuild it
from the same message before it checks the signature.  The mapping itself is
Knomosis `docs/planning/licio_action_mapping.md`.

| Licio action | Ledger action |
|---|---|
| `treasury_deposit`, `bounty_contribution` | `transfer` to the room's treasury account, `2^63 + room` |
| `room_open` | `openRoom` |
| `payout_proposal`, `charter_proposal`, `officers_proposal` | `propose`, which opens the vote on that effect |
| `proposal_vote`, `proposal_cancel` | `castVote`, `cancelProposal` |
| `grant_payout`, `charter_update`, `steward_rotation` | `enact` of the passed proposal with that effect |
| `deal_proposal`, `deal_opening` | `propose` and `enact` of a deal: the grant and its jury's deposit go to the account that holds them |
| `deal_accept`, `deal_offer`, `deal_ballot`, `deal_appeal`, `deal_close` | the step of that deal, by a side, a drawn juror, or anybody once the result is final |

Licio's registrar signs `setRole`, which puts an account on a room's list of
voters or takes it off, `openPool`, which opens the pool of jurors, and
`setPlace`, which gives a place in it to an account or to nobody
(`apps/api/src/treasury/registrar.ts`).

`POST /v1/actions` carries the signed action in the ledger's binary encoding
(`encodeLedgerSignedAction`), base64 under `encoding: "cbe"`.  The encoder is
held to the corpus Lean emits, byte for byte (`knomosis-ledger-action.test.ts`).

A signature must be a 65-byte ECDSA signature: a contract wallet's (EIP-1271)
is refused before submission, because the ledger verifies keys only.

### The question before the signature

`POST /v1/actions/check` takes the same bytes with 65 zero bytes in the place of
the signature, which nobody looks at.  The ledger answers whether the action
would run now and lists its conditions.  Each has a sentence, the values it
compares, whether it holds, and what would make it hold if that is known.  The
sentences are the ledger's own, proved to be all that it asks (Knomosis plan
unit LI.7, `question_right`), so Licio writes none itself.

The browser asks twice: before it shows the preview, which lists the conditions
and cannot be signed while one of them does not hold, and again before the
wallet opens, because the preview may be old
(`apps/web/src/components/wallet/useSignedAction.ts`).  An outage, or a
ledger with no turn open to the action, stops it before anything is signed.  The answer promises nothing about later: what
runs in between can change it, and the verdict of §4 decides.

## 4. The verdict

- **`Ok`** advances the record to `accepted` and names its log entry
  (`seq`).  It is provisional until L1 has made that entry final (§5).
- **`NotAdmissible`** with reason `NonceSpent` says that the ledger has already
  applied an action with this nonce.  A first attempt has `failed`.  An action
  that was sent before may be that one, so it stays `submitted` and the log
  decides.
- **`NotAdmissible`** with any other reason is a normal answer, not a transport error.  The record
  becomes `failed` with reason code `POLICY_CONFLICT`.  The verdict has no
  sentence, so Licio asks the question of §3 again and gives the member the
  conditions that do not hold.
- **`ParseError`**, and the statuses `400`, `413`, `415` and `422`, mean the
  ledger or the gateway could not read the request: the record becomes
  `failed`.
- **`Busy`**, an answer that cannot be read, and every other status leave the
  record `submitted`: the action may have applied.  The scheduler forwards the
  same bytes again under the same `Idempotency-Key` (the record's id).
- An `accepted` that disagrees with its `verdict` is unreadable, never an
  accept.

Sending the same bytes again is always safe: the ledger applies one action per
nonce.  So an answer that was lost needs no case of its own.

## 5. The log makes actions final

Everybody sees an action about a second after the ledger accepts it, in every
read of §6.  L1 makes its entry final 13 to 25 minutes later, and can take it
back until then.  `GET /v1/events` has final entries only, so nothing that
Licio stores from it is ever undone.

`ingest.ts` reads `/v1/events` on the 60 s scheduler tick, one page of whole
log entries at a time.  A `nonceAdvanced` event names the account and the
nonce an entry spent, and that pair finds the action: the ledger applies one
action per nonce, and `knomosis_action_ledger_nonce_uq` holds one live action
per nonce in Licio.  The entry must also show the action's money moving, since
the signer may have spent the nonce on something Licio never saw; then the
action has `failed`.  An action that its entry applied is `finalized`.

**An entry that L1 took back.**  Once the log is final up to an accepted
action's `seq` and did not finalize it, its entry was taken back:
`reopenTakenBack` (`submission.ts`) makes it `submitted` again, and the
scheduler sends the same bytes once more.

Events that name none of Licio's actions are passed over, whatever their
type.  An event of a type Licio reads that does not have the shape the
contract gives it stops ingestion where it is, with an alert.

Taking an entry in is idempotent over `(deployment_id, gateway_seq,
gateway_index)`, and the cursor moves only past a whole entry.

## 6. Reads

- Every read names the log position it reflects (`seq`), and says with
  `confirming` whether what it shows was written by an entry that is not final
  yet.  A room's proposals carry that mark to the reader ("Confirming on
  Ethereum").  Amounts and ids are
  decimal strings; there are no floats in the money path.
- Balances are keyed by the ledger's resource number.  `resources` in the pin
  maps an asset code to its number, and an asset without one does not exist on
  the ledger.  An absent balance is zero.
- `404` is `missing` (no such account or room), which is different from
  `unavailable` (an outage, or an answer that cannot be read).
- `standing.ts` resolves standing per selected linked wallet with ownership
  verified, gates on the crypto flag and the wallet-connection kill switch
  first, and degrades a gateway failure to `standing_unavailable`, never open.

**Reconciliation** (`reconciliation.ts`; SPEC §17.6, §28.3) compares three
sources: Licio's action records, the receipts written for them, and the
ledger (the event that finalized each action, and what each room's treasury
account holds).  A treasury may hold more than Licio knows of, because anyone
can pay into it; only a shortfall is a divergence.  What left it are the payouts
of the room's proposals, whoever enacted them; while money is missing, the ledger
is asked about those whose event has not been read.  A snapshot older than the
event cursor is not judged.  Any unexplained divergence blocks treasury
expansion (`canExpandTreasury`), and a critical one raises an un-silenceable
alert and asks a human for a treasury freeze review.

## 7. Service auth, custody and the L1 boundary

- **Bearer-token service auth.** The token is loaded from a file at boot
  (`KNOMOSIS_GATEWAY_TOKEN_FILE`; an unreadable file disables the gateway) and
  never logged.  It authorizes no user action.  mTLS is residual R2.
- **No key custody.** Neither the gateway nor the BFF holds user keys or signs
  for a user.  The BFF holds one key of its own, the registrar's
  (`KNOMOSIS_REGISTRAR_KEY_FILE`), which signs
  `setRole`, `openPool` and `setPlace` alone.
- **Replay.** The ledger's nonce is what makes a replay harmless.  On top of
  it, the web-facing submit carries an `idempotency_key` unique per account
  (`knomosis_action_idem_idx`), and a preflight token is single use and bound
  to the exact typed-data hash.
- **L1 stays upstream.** Chain pinning, L1 finality and reorg handling live in
  Knomosis (`knomosis-l1` → `knomosis-host` → indexer).  Licio reads a log of
  final entries and tails no chain.  `confirmation_depth` and the
  reversibility wording stay in the pin because the product owes its users an
  accurate statement (WS-L.2.6a).

## 8. No pay-to-rank: absolute divergence from the gateway plan

The Knomosis gateway plan frames its first slice as "pay-to-rank … an
additive, crypto-gated ranking signal." **Licio does not adopt that framing,
and this divergence is intentional and doctrine-level** (SPEC §17.1 boundary
1; WS-M invariant 4).

Standing is consumed **only inside the `knomosis` bounded context**
(governance weight, treasury views, action eligibility).  No balance, budget,
deposit or stake value may reach any ranking, search, notification, trend or
recommendation feature, and a user without holdings keeps full social
participation.  Enforcement is structural:

- `knomosis-standing-firewall.test.ts` walks the import graph: no ranking,
  feed, search, notification or forum module reaches `standing.ts`.
- `packages/ranking/src/denylist.ts` (WS-I.2.1b) rejects a financial field at
  the feature-store write boundary; `check:neutrality` runs as a named CI step.
- `packages/db/src/isolation.ts` (WS-D.3.2) proves over the foreign-key graph
  that the wallet and `knomosis` tables share no join path with ranking tables.
- The wallet → ledger account mapping lives only in the `knomosis` context
  (SPEC §22.2, §19.5).

## 9. Tracked residuals

| # | Item | Closure target |
|---|---|---|
| R1 | A client for the live stream (`/v1/events/stream`); the 60 s cursor read is equally safe, only slower | WS-L.3.3 follow-up |
| R2 | mTLS (TLS 1.3) service auth as the hardened alternative to the bearer token | WS-O |
| R3 | The three governance actions as ledger actions | Knomosis plan unit GL.7 |
| R4 | A second contract run against the Sepolia stack, once its manifest replaces the local pin | Knomosis plan unit LI.4 |
