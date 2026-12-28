# Held grants and juries (JL.5)

Status: approved by the owner (2026-12-27) and built.  The implementation
reference is `docs/treasury/README.md`.

Knomosis plan unit JL.5.  The ledger's side is built and proved (Knomosis
`docs/planning/jury_design.md`); this note says what Licio adds to it.

## 1. In one paragraph

A room can vote to pay a grant only once the work is delivered.  The ledger then
holds the money.  If the room is content, it pays in full with one signature.  If
the two sides do not agree, each makes one offer for how to divide the grant and
writes down why.  Three jurors, drawn by chance, pick one of the two offers as it
stands.  The side that was not picked pays them, and can appeal once, to fifteen
jurors.  The ledger enforces all of it.  Licio keeps what the ledger does not
need to know: the text of the terms, what each side wrote, and who the jurors are.

## 2. Decisions

| Question | Decision | Why |
|---|---|---|
| Which deals | Grants and bounties of a room with real money, first.  The ledger takes a deal between any two people | They already have terms, a payer and a vote |
| How a grant is held | The proposal's `requested_action.held` names a day to deliver by and the share the payee gets if nobody decides | Both are in the terms that the members vote on, and the payee accepts them before anything is held against them |
| What the agreement is | The ledger holds one hash over the proposal's text (`agreementHash`) | The text can then not be changed afterwards |
| Who acts for the room | The elected steward's account, named in the terms | A treasury is an account without a key |
| Who is a juror | Anybody who asks and passes the platform's own bar for governance (verified identity, no compliance hold, no high-risk wallet).  One person has one place, and a side of a deal gets no ballot in it with another wallet either | The draw is only fair if one person cannot hold many places |
| Which pool | One pool for each deployment.  Licio's registrar opens it and keeps its places | A pool per room would be too small, and its jurors would know the two sides.  A pool has one asset, and a place in it is one juror's for good; when more than a fifth are empty Licio says so (`treasury.jury.pool_worn`), and the deployment gets the next pool by a change of its pin |
| The files | Licio stores each side's file, at most 20,000 characters.  The offer names its hash, so the file cannot be changed after the offer.  Until the ledger has the offer, Licio keeps the versions before the newest too, because an offer on its way may name one | A jury must decide on what was filed |
| Who sees a file | Each side sees only its own until both have offered.  Then everybody who may read the room sees both, and so do the jurors | An answer written after reading the other side's reasons would favour whoever goes second |
| The first offer | It is public on the ledger, and Licio cannot hide it.  The page covers it, says why, and lets the reader open it | Hiding it would claim a secrecy that does not exist |
| The machine's part | The room's AI may shorten a file for the jurors.  The page says so and shows the whole file beside it.  It has no vote and gives no opinion | A juror who sees a machine's opinion tends to follow it |
| What a ruling can do | Divide the money of that one deal | It punishes nobody, and overrules no safety rule and no moderation decision |

## 3. What the page warns of

- **A small pool**: the same people are drawn often and may know each other.
- **A young pool**: few people had been in it for four weeks when the grant was set
  aside, and only they can judge it, so a jury may not meet, and the payee gets the
  share agreed for that.
- **A private pool**: only Licio knows who the jurors are, so whoever signs relies
  on Licio's identity check.

The first two go away when the pool grows.  The third is always there.

## 4. What Licio cannot do

- **Stop or change a deal.**  Once the money is held, only the two sides, the
  jurors and the clock move it.  A freeze in Licio hides nothing here: the steps of
  a held grant work also in a frozen room, because a side that cannot answer in
  time loses.
- **Choose a jury.**  The draw comes from L1's randomness.  Licio's registrar
  decides who is in the pool, though, and whoever has its key could fill the pool
  with accounts of its own.  They can be drawn only for grants that are set aside
  after four weeks, and every place is public.  Who may judge a grant that is held
  already is fixed, whatever the registrar does since.
- **Keep a vote secret.**  A juror's wallet address and each vote are public and
  permanent.  The page says so before somebody becomes a juror, and the wallet's
  message names the vote.

## 5. Privacy

The ledger has accounts, amounts, votes and hashes.  Licio has the files and the
link between a person and a juror's wallet.  Both are in the person's data export.
Erasing an account deletes what its owner wrote and ends their place in the pool;
the hash on the ledger stays, and says nothing without the file.

## 6. How it is tested

`treasury-deals.test.ts` and `treasury-deal-routes.test.ts` run every way a held
grant can end, on the in-memory ledger.  `jury-live.test.ts` takes one dispute
through a jury and an appeal on the real system: the contracts on a local L1, the
proved ledger, and `knomosis-gateway`.  It needs a Knomosis checkout, so it is run by
hand when the pin moves; the file's header has the command.
