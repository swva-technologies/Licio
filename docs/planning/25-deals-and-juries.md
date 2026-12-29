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
Erasing an account deletes what its owner wrote, their answers, reasons and record as
a juror, and the text of a practice case made from their file, and ends their place in
the pool; the hash on the ledger stays, and says nothing without the file.  Whoever
files is told that a dispute of a public room can become a practice case.  A reply
belongs to who wrote it, also when the side's account has changed hands since the file.
Whose offer the jurors picked is kept with the files and names nobody, so it outlives the
accounts of the jurors.  Who was drawn is kept too, whether they voted or not, because
nobody practises on a case of their own; it is exported and erased with the person.

## 6. What the sides and the jurors write

- **Points to check.**  The terms of a held grant name one to five points that have
  to be true when the work is done.  They are part of the text whose hash the ledger
  holds.  A jury that can check a point has less to argue about, and a large job is
  better proposed as one grant for each stage.
- **One answer.**  Between the second offer and the draw, each side can answer the
  other's file once, in at most 1,000 characters.  A side that hid something is then
  found out before the jurors read.
- **Reasons.**  A juror gives reasons with the vote, 40 characters at least.  They
  belong to the choice they were given for.  Both
  sides read them, without names, once the jury has decided.
- **The appeal starts afresh.**  Who decides an appeal is not shown what the first
  jury picked, nor why.  It is public on the ledger, so this is a help to an honest
  juror and no secret.

## 7. The jurors' service

The ledger draws a jury and counts its votes.  It cannot know who judges well, so
Licio does what follows (`apps/api/src/treasury/jury-duty.ts`; the numbers are in
`packages/governance/src/jury-duty.ts`).

| Part | Rule | Why |
|---|---|---|
| Before joining | Three written cases, all answered rightly.  After a wrong one, three others a week later, and those had longest ago once all were had | Shows what a juror does, and stops who does not read |
| Duty day | Every Saturday, as long as it is Saturday anywhere.  Two short practice cases, and any real case that waits | A rhythm keeps people, and a juror who is drawn is one who is still there |
| Missing it | Two duty days missed in a row end the place.  The person can join again.  Whoever was asked owes an answer, also after leaving and coming back; whoever was asked in the last day before the end does not | An empty chair is the cheapest way to lose a jury |
| Practice cases | Disputes that were closed a month ago or more, from public rooms, in other words, without names and with other amounts.  Never for a member of the room, a side, or a juror of the case.  One that may still name somebody is left out.  Written ones fill the gaps, and come up again once a juror has had them all | Nobody pays for a vote in a case that is over, so these answers are honest, and they look like any other case |
| A clear answer | What at least eleven of the first fifteen say.  Everything else counts for nobody | A case that good people disagree on measures nothing |
| Points | Three for an answer against a clear one, one less for an answer with it, never below zero.  Real votes count the same, once their case has a clear answer.  The written cases have public answers, so a right one there earns nothing | It makes no difference whether somebody is bribed or careless: who is often wrong goes.  Being wrong on purpose in practice, to hide a pattern, only makes it faster |
| The end | A warning at 9 points, and at 18 the place ends | An honest juror who is wrong one time in five stays near zero; one who guesses is out within the year |
| Review | Whoever lost the place by points, or for a bribe, can ask once for a person at Licio to look at it.  Being let back in clears the points | A rule can be wrong about somebody |
| A bribe | Ends the place for good, and only a person decides it, on evidence.  A ruling that eleven of fifteen disagree with is shown to Licio's staff with its votes and reasons.  It proves nothing and changes nothing | The ruling stands: the ledger has paid it |
| Bonus | Whoever did at least ten duty days of a quarter, with at most one missed and no proven bribe, is on a list for a bonus.  Licio's server cannot move money, so a person pays it | Something to lose |

A juror is told when a duty day opens and twelve hours before it ends.  Every change
to a place is a row in `juror_events`, written together with the change itself.

What it does not do: it cannot tell a bribed vote from an honest mistake, it learns
nothing from cases that split the jurors, and with few disputes most practice is on
written cases, whose answers anybody can look up in Licio's code.

## 8. How it is tested

`treasury-deals.test.ts` and `treasury-deal-routes.test.ts` run every way a held
grant can end, on the in-memory ledger.  `jury-live.test.ts` takes one dispute
through a jury and an appeal on the real system: the contracts on a local L1, the
proved ledger, and `knomosis-gateway`.  `jury-duty.test.ts` runs weeks of duty days,
points, reviews and the making of practice cases.  The live test needs a Knomosis checkout, so it is run by
hand when the pin moves; the file's header has the command.
