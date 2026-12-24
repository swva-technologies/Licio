# Room votes on the Knomosis ledger (GL.7)

Status: approved by the owner (2026-12-23) and built.  The implementation
reference is `docs/treasury/README.md`.

Knomosis remediation-plan unit GL.7.  The ledger's side is built and proved
(Knomosis `docs/planning/governance_laws_design.md`); this note says what
changes in Licio.  Deposits, bounty contributions and payouts already go
through the ledger (LI.2).

## 1. In one paragraph

A room with real money votes on the ledger and nowhere else.  A member signs
the proposal, the ballot and the payout in their own wallet, the ledger counts,
and Licio shows what the ledger says.  Licio keeps what the ledger does not
need to know: the text, the discussion, the conflicts, the challenges, and who
is allowed to register as a voter.  Simulated rooms, elections of a steward and
votes on a room's AI model stay in Licio, because no money depends on them.

## 2. Decisions

| Question | Decision | Why |
|---|---|---|
| Which rooms | Rooms in `testnet`, `capped_production` and `mature_production` | They are the ones with a treasury.  A simulated room has no ledger room |
| Vote weight | One member, one vote.  A law pack for real assets may name no other weight model | Already decided for the ledger (GL.0): a weight would have to be proved at the moment of voting |
| N of M signers | A room whose voters are the signers, under a law pack with `minApprovals` N | A quorum of N is not enough, because the ledger counts abstentions toward it: in a 2-of-3 room one approval and two abstentions would pass.  The ledger's voting rule has a least number of approvals since contract 0.14.28.  Licio opens no vote for a pack that asks for more approvals than the room has voters, because nothing could pass under it |
| Weighted and delegated ballots | Deleted: the weight resolver's other models, delegations, the frozen electorate, the tally and the settlement sweep of real-asset proposals | Only real-asset proposals use them, and the ledger replaces every one |
| Who is a voter | A member who asks to be one.  Licio checks its own bar for governance (verified identity, no compliance hold, no high-risk wallet) and the law pack's rules (time in the room, contributions, identity, wallet age), and its registrar account writes the role | The list of voters is on L1 for good, so nobody may be put on it without asking.  The quorum counts registered voters |
| Losing the role | When the member leaves the room, unlinks the wallet or no longer meets the rules, the registrar removes it | The role is what the ledger checks |
| Conflict of interest | The proposer's and the recipient's conflicts are shown beside the proposal and Licio offers them no ballot.  A ballot they send past Licio still counts, and is marked | The ledger cannot refuse one voter on one proposal.  Taking the role away would shut them out of every other open vote |
| Milestones | Each milestone of a grant is a proposal of its own, opened when the work is handed in | A passed payout has to be enacted within its grace period, so a vote today cannot pay for work months from now.  A grant with one milestone still takes one vote |
| Challenges | The ledger's delay between the vote and the payout is the challenge window.  An upheld challenge asks the steward to sign `cancelProposal` | It is the only thing that stops a passed proposal on the ledger |
| Who enacts | Anyone.  Licio offers it to the steward and the recipient first | The vote is the authority, not the signer |

## 3. Which proposal is which effect

| Licio proposal | Ledger effect | Notes |
|---|---|---|
| `bounty`, `capped_grant` | payout: resource, recipient's account, amount | The recipient needs a ledger account |
| `charter_update`, `law_pack_upgrade`, `treasury_policy_update` | charter: hash, exit address, both voting rules | One hash commits to the charter's text and the law pack.  The voting rules come from the pack |
| `steward_rotation` | officers: registrar and steward | Opened after Licio's election with the winner's account; the members confirm it |

## 4. What changes

1. **Opening a room.**  Turning on a treasury makes the steward sign
   `openRoom` with Licio's registrar account, the charter hash, the exit
   address and the pack's rules.  Attaching a room someone opened elsewhere
   stays possible only if all of these match.
2. **The registrar.**  One key per deployment, held by the API server and used
   for `setRole` alone.  It is a new secret; the server refuses to start with
   real-asset rooms and no key.  Its ledger account needs action budget, one
   action per role written.
3. **Propose, vote, cancel, enact.**  Each is a row in the one table that maps
   Licio's messages to ledger actions (`ledger-binding.ts`), goes through the
   existing preflight and submission, and is found again in the ledger's log by
   signer and nonce.  The three signatures Licio only kept for itself are
   deleted, with their message types.
4. **State.**  A proposal's state is computed from the ledger's record and the
   current turn, never stored as a verdict.  The row keeps the ledger's proposal
   number and Licio's own context.
5. **Payouts.**  The kernel check in Licio that reserves money for a passed
   proposal goes.  Caps are checked when a proposal is opened, counting every payout that is
   voted on or on its way to the ledger, and the ledger checks the balance when
   it is enacted.
6. **The page.**  Before the first registration and before each ballot it says
   that the vote is public for good.

## 5. What a room can no longer rely on

- **Licio cannot stop a passed payout.**  A freeze in Licio hides the buttons;
  anybody can still send the `enact` to the ledger.  Only the steward's cancel
  stops it, in the time between the vote and the payout.  The same holds for a
  recipient who turns up on a sanctions list after the vote.
- **Spending caps are Licio's check.**  A member can open a payout above the cap
  on the ledger directly.  It still needs the members' votes, and the steward
  can cancel it.  Licio marks a proposal it did not open.
- **The room's AI agent can draft a payout and not yet make one.**  A treasury
  is an account without a key, and only a passed vote moves its money.  Spending
  within a voted budget needs ledger laws that do not exist yet (workstream TM of
  `23-remediation-plan.md`); until then the agent proposes.
- **Licio's registrar decides who votes.**  A stolen registrar key can add
  voters for later proposals, not for open ones.  Every role it writes is
  public, and the members can replace it by a vote.

The threat model and `docs/SPEC.md` §17.4 to §17.6 say so with the change.

## 6. Order of work

| Step | What | Done when |
|---|---|---|
| a | Gateway client reads proposals; the state of a proposal from the record and the turn | Table test over every state, against the gateway's demo ledger |
| b | The binding table for the six room actions | Every row held to Lean's signing corpus |
| c | Opening a room, and the registrar with voter registration | A room opened by a wallet takes a role from the registrar |
| d | Propose, vote, cancel and enact, API and page; migration | Propose, vote, enact and payout run through the routes and the client |
| e | Delete the old ballots, delegations, tallies and reservations | No code decides a real-asset vote without reading the ledger |

The tests run on the development ledger, which follows the ledger's rules for
rooms, roles, votes and payouts.  `knomosis-gateway` in its demo mode accepts
every action and changes nothing, so the same flow against a real ledger is part
of the run on the Sepolia stack (Knomosis plan unit LI.4).

The plan sizes GL.7 as M.  It is an L: steps c to e are each about a week.

## 7. Privacy

A voter's wallet address, their role in a room and each ballot are public and
permanent, because the ledger is data on L1.  Licio's room number on the ledger
is not a secret either.  So registering is a choice, it is explained before the
first signature, and a member who never registers can still read, discuss and
propose text for others to open.  Nothing about a member's identity check, their
contributions or their Licio account goes to the ledger.
