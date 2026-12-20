# Licio's six actions on the Knomosis ledger (LI.0)

Knomosis remediation-plan unit LI.0 (Knomosis
`docs/planning/remediation_plan.md` §12.1).
This page names, for each of Licio's six wallet-signed action types,
the Knomosis action that expresses it.  The decision of 2026-12-14
puts Licio governance on-ledger (plan §9.6), so where no existing law
fits, the action is a governance law of workstream GL, and GL.0's
design note starts from this page.  This is Licio's copy; the
authoritative one is Knomosis `docs/planning/licio_action_mapping.md`.
Paths under `LegalKernel/`, `Laws/` and `docs/api/` are in the Knomosis
repository; paths under `packages/` are here.

## What the wallet signs

Today Licio's wallet signs one of six EIP-712 structs
(`packages/shared/src/knomosis/typed-data.ts`: `ProposalSignature`,
`TreasuryDeposit`, `GrantPayout`, `CharterUpdate`,
`BountyContribution`, `StewardRotation`) and posts the signed message
to the gateway.  The gateway accepts only a CBE `SignedAction`
(`docs/api/gateway.openapi.yaml`, `ActionSubmission`), and the kernel
verifies a signature over the Knomosis sign input
(`LegalKernel/Encoding/SignInput.lean`, wrapped for wallets by
`Bridge.eip712Wrap`).  So after LI.1 the object a wallet signs is the
Knomosis action itself, and Licio's six structs become what they
should be: the human-readable preview of that action, with Licio's
context (room, proposal, grant) beside it.  LI.1 builds the CBE
encoder and the `SignedAction`; this page says which action each one
builds.

## Identifiers

| Licio value | Ledger value | Who keeps the mapping |
|---|---|---|
| Wallet address (`actor` in the binding) | `ActorId`, bound to the wallet's key by `registerIdentity` | the ledger (identity registry); Licio stores the actor id per wallet |
| User id (`incomingUserId`, `outgoingUserId`) | the `ActorId` of the user's registered wallet | Licio.  Identity stays in Licio (plan §9.6): the ledger never sees a user id or any personal data |
| Room id | a room id in the governance state (GL.1a), carrying the room's treasury actor, charter hash and steward set | the ledger, once GL.1a lands |
| Room treasury (`treasuryId`) | the room's treasury `ActorId`, deny-all on its own signatures (GL.3) | the ledger |
| Asset code (`ETH`, `BOLD`, an ERC-20) | `ResourceId`: 0 = ETH, 1 = BOLD, ERC-20s by the bridge's `erc20ResourceIds` | the deployment manifest; Licio's pin |
| Proposal id, grant id | a proposal id in the governance state; a grant IS a ratified payout proposal | the ledger |
| Bounty id | none on the ledger (see bounty contribution below) | Licio |
| `nonce`, `expiration`, `deploymentId` | the `SignedAction` nonce, and the EIP-712 domain (chain id, deployment) | the ledger.  `expiration` has no ledger counterpart today; GL.0 decides whether governance actions carry one |
| `amount` (minor units, uint256) | `Amount`, `< 2^256` | identical |

## The mapping

| Licio action | Knomosis action | Law | Notes |
|---|---|---|---|
| `treasury_deposit` | `transfer r signer roomTreasury amount` | existing: `Laws/Transfer.lean` | The plan's default.  The depositor must already hold `amount` of `r` on L2 (a bridge deposit first).  Nothing new is needed |
| `bounty_contribution` | `transfer r signer roomTreasury amount` | existing: `Laws/Transfer.lean` | The plan's default.  The ledger records the contribution to the room treasury; which bounty it funds stays in Licio, keyed by the transfer's log index.  Paying the bounty out is a `grant_payout`-style `executePayout`.  GL.0 decides whether bounties need a per-bounty escrow actor instead, which would keep the earmark on-ledger at the cost of one actor per bounty |
| `proposal_sign`, purpose `vote` | `castVote room proposal choice` | GL.1b | `choice` ∈ approve / reject / abstain.  A second vote by the same voter is a no-op; the tally is a running counter (plan §9.6, adjudicable by construction) |
| `proposal_sign`, purpose `approval` / `multisig` | `castVote` on the proposal, counted toward the law pack's N-of-M signer rule | GL.1b | Licio's §17.5 multisig-steward execution: `ratify` checks the designated signers' approvals as it checks the quorum.  GL.0 fixes whether this is one law with a rule field or a separate `approve` law |
| (no Licio action today) | `propose room kind payloadHash` | GL.1b | Licio creates proposals off-ledger today.  On-ledger, a proposal is created by an eligible member; its body is committed by hash |
| (no Licio action today) | `ratify room proposal` | GL.1b | Reads the counters once the vote closes and marks the proposal ratified when the quorum is met.  Permissionless: anyone may submit it |
| `grant_payout` | `executePayout room proposal` | GL.1c | A transfer out of the room treasury, admissible only against a ratified, not yet executed proposal that names the recipient and amount; a second payout for the same proposal is a no-op.  The authority is the ratified proposal, not the signer.  `recipient` is the recipient's `ActorId` |
| `charter_update` | `updateCharter room proposal contentHash` | GL.1c | Admissible against a ratified charter proposal naming `contentHash`; the charter itself stays off-ledger, committed by hash.  `charterVersionId` is Licio's label for the version |
| `steward_rotation` | `rotateSteward room proposal outgoing incoming` | GL.1c | Admissible against a ratified rotation (Licio's steward election).  `outgoing` and `incoming` are actor ids; who may hold the steward role is Licio's KYC-gated eligibility, which the ledger sees only as a role cell |

Every governance action is supply-neutral except `executePayout`,
whose only effect on balances is a transfer out of the treasury
(GL.2b: `treasury_outflow_requires_ratification`).

## Questions GL.0 must settle

1. **Vote weight.**  Licio resolves a weight per voter (the delegated
   model, `weightSnapshot`).  One member, one vote is the simple
   on-ledger rule; a weighted tally needs the weight on-ledger at the
   vote, which means a snapshot cell per voter or a weight carried in
   the action and checked against a committed snapshot root.
2. **Eligibility.**  Which role cell a voter, a proposer and a steward
   need, and which action writes it (a steward-signed `grantRole`, or
   a role written at ratification).
3. **Bounty escrow.**  Room treasury (the default above) or a
   per-bounty actor.
4. **Expiry.**  Whether governance actions carry `expiration`, which
   the kernel has no notion of today.
5. **Multisig approvals.**  One `castVote` law with a rule, or a
   separate `approve` law.

## Order of work

LI.0 (this page) → GL.0 (design note and statement packet SP2g) →
GL.1a to GL.1c (state and laws) → LI.1 (Licio builds these actions).
Until GL.1b lands, only `treasury_deposit` and `bounty_contribution`
have a ledger action, both `transfer`.
