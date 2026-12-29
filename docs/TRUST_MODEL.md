# What you have to trust

This page says who can see what, and who can do what, as the code stands on
`main`. It describes today and not the design. Each line names the unit of the
[remediation plan](./planning/23-remediation-plan.md) that changes it, or says
why it stays. The pull request that changes the behaviour changes the line.

Nothing is deployed yet (DEC-007), so "the operator" means whoever will run
Licio's servers. That person can read the database, the logs and the secret
keys. [`CLAIMS.md`](./CLAIMS.md) covers the other question, which of our public
claims hold.

## What the operator can see

| What | Today | Changes with |
|---|---|---|
| What you read | One row per story and hour under your account: how long you read, as one of six ranges, how deep you went into the comments, how often you came back, and whether you opened the source or its context. Kept up to 180 days, then cut loose from your account and deleted within a year (`packages/db/src/schema/events.ts`, `apps/api/src/events/retention.ts`) | AT.4 |
| The same, as events | The event behind each row is stored whole with your account id, and the server log records that you sent it (`apps/api/src/events/ingest.ts`) | PV.2 |
| Your habits | For each hour, how many items you touched and a count of each kind of reading, kept 14 days, and a score for how human that looks (`apps/api/src/pwatt/behavior.ts`) | PV.2 |
| What your reading earned | A private ledger, story by story, that only you are shown and the operator can read (`packages/db/src/schema/events.ts`) | AT.4 |
| Reading at the Minimum level | The rows carry a shared label and not your account. For about a week the operator can still match an event to you, by the key that stops replays, and after that perhaps by its time (`apps/api/src/events/ingest.ts`, TRU-001) | PV.2 |
| Who you are | Your email address if you gave one, in plain text, your handle, your passkeys and a rough name for each device (`packages/db/src/schema/user.ts`, `packages/db/src/schema/session.ts`) | Stays. Signing in needs it, and a passkey account needs no email |
| What you write | Every post and comment, in private rooms too. A private room limits who is shown it and is not encrypted from the server (`packages/db/src/schema/contribution.ts`) | Stays. The encrypted kind of room is WS-S, which is frozen |
| Whom you report, block and mute | All of it, with your account (`packages/db/src/schema/moderation.ts`) | Stays. Moderation works from it |
| How you voted in a room | Each vote for a steward or an AI model, with your account (`packages/db/src/schema/governance.ts`) | Stays. The votes are counted in Licio |
| Your wallet | Part of the address and a keyed hash of it. The operator holds the key, so it can test whether an address it already knows is yours (`packages/db/src/schema/wallet/wallet-account.ts`) | Stays. One wallet has to be kept to one account |
| An encrypted room | None of its content. It can count the devices online and see them arrive together (`packages/db/src/schema/private-room.ts`, JUL-063) | WS-S, frozen |

Turning personalization off stops the first five lines from growing: the server
throws away any reading data it is sent. You can also delete what is already
there.

It cannot see your raw scrolling and clicks, which never leave the browser
(`apps/web/src/lib/attention-egress.ts`), your drafts, or your network address,
which the application never reads
(`apps/api/src/__tests__/no-client-address.test.ts`).

## What others can see

| Who | What | Changes with |
|---|---|---|
| The host and network in front of the servers | Your network address, and when you connect. Protecting against floods is their job, because routing needs the address and the application refuses to read it (`apps/api/src/__tests__/no-client-address.test.ts`). Licio's own web server neither logs it nor passes it on (`deploy/Caddyfile`) | Stays. OB.6 chooses who they are |
| The email provider | Your address and the sign-in codes sent to it (`apps/api/src/identity/mailer-ses.ts`) | Stays. A passkey avoids it |
| The storage provider | Files you upload. Data exports are encrypted before they get there (`apps/api/src/identity/object-store-s3.ts`) | Stays |
| Anthropic | What a room's AI is asked to judge, only if the operator chooses that backend. By default the models run on the operator's own machine (`apps/api/src/__tests__/governance-llm-config.test.ts`) | GV.3 |
| Everyone, for good | What a wallet does on the ledger: payments, proposals, votes, and membership of a room's list of voters. It can be copied and linked to other activity, and deleting your Licio account does not remove it (`docs/knomosis/threat-model-onchain-privacy.md`) | Stays. A public ledger works this way |

## What stops fake accounts

Not enough yet. A browser reports its own reading, and nothing proves that
anyone read (DEC-001). Fifty new accounts reporting one unread story are enough
to push a part of its attention score to the maximum. Until AT and AB land, do
not take a story's rank as proof of interest.

| Defence | What it does today, and what gets past it | Changes with |
|---|---|---|
| A puzzle at sign-up | The browser computes about 20,000 hashes, and up to eight times that when many people sign up. It costs an attacker seconds of computing for each account (`apps/api/src/identity/pow-captcha.ts`) | AB.1 |
| A limit on sign-ups | 120 a minute for the whole platform, spent only by requests that carry a solved puzzle. It slows a fleet, and one attacker who solves 120 puzzles a minute, which is seconds of computing, can use up the limit and keep honest people out (`apps/api/src/routes/auth-register.ts`, DEC-005) | AB.1 |
| Less weight for new accounts | Half weight in the first week, 0.7 until three months, 0.9 until a year. Waiting gets past it (`apps/api/src/pwatt/anti-signals.ts`) | AB.3 |
| Limits on one account | One account counts once per story in a window, with a ceiling, and can send 30 reports a minute. More accounts get past it (`apps/api/src/pwatt/aggregation.ts`, `apps/api/src/events/services.ts`) | AT.4 |
| Detecting bursts | A sudden crowd on one story cuts its score by up to half. A slow crowd gets past it (`packages/invariants/src/pwatt/v1-components.ts`) | RT.4 |
| Detecting machine-like reading | Accounts that behave alike or never rest lose most of their weight, after days of evidence. The thresholds are public, and a program that imitates a reader gets past it (`packages/invariants/src/behavior/authenticity.ts`) | RT.3 |
| Detecting coordination (MFCI) | It raises alerts for people to look at and changes no ranking (`docs/invariants/README.md`, CLM-007) | XP.4 |
| Verified identity | Needed for every vote in a room and for nothing else. No provider is connected, so today it lets nobody through (`apps/api/src/governance/eligibility.ts`, DEC-012) | GV.6 |

## What a member trusts about the room's AI

The code around the model holds these, whatever the model says or is told:

- It can send a post to a person for review. It cannot remove or restrict one
  (`packages/governance/src/moderation-bound.ts`).
- It cannot use a power that the members did not grant, or one kept for the
  platform (`packages/governance/src/__tests__/capability.test.ts`).
- It takes effect only after a vote of the members, and any member can download
  the model choice and prompt that were voted on
  (`apps/api/src/__tests__/governance-ratification.test.ts`).
- It holds no keys and cannot spend. It can draft a payment, which the members
  then vote on (`docs/treasury/README.md`).

The rest is trust:

| You trust | Why, today | Changes with |
|---|---|---|
| The model's judgement | No model has been scored on a public benchmark or attacked with hostile posts. A post it holds stays out of ranking until a person looks (`docs/governance/README.md`) | GV.1, GV.2 |
| The AI's verdict on a disputed correction | Where the members have let it judge, its verdict counts unless the steward overrules it within 24 hours (`apps/api/src/__tests__/forum-debate.test.ts`) | GV.1 |
| The operator to run the model you voted for | The server checks that the model exists at the voted revision and that the name it runs under matches. Members cannot check what ran on the operator's machine (`apps/api/src/governance/services.ts`) | Stays. GV.8 publishes the model, prompt and revision, which is a statement and not a proof |
| The operator to show you what the AI did | Each action is recorded with its reason, and the author of a held post is told. The room has no page that lists the actions (`packages/db/src/schema/governance.ts`) | GV.8 |
| People to answer an appeal | Held posts reach a review queue. No time limit is promised (`docs/governance/README.md`) | GV.4 |
| The operator to count the votes | Votes on the steward and on the AI are rows in Licio's database, and nobody outside can recount them (`packages/db/src/schema/governance.ts`) | Stays. The owner chose to count them in Licio, because no money depends on them |
| The platform to use its brake fairly | Licio's safety staff can pause any room's AI at once, without a vote. The room cannot undo it (`apps/api/src/__tests__/governance-service-extra.test.ts`) | Stays. Platform rules stand above every room |
| Licio to limit the AI's use of money | Any limit on what it may do with a treasury is Licio's own check and not the ledger's (`apps/api/src/treasury/payout-limits.ts`, EXT-002) | TM.2 |

## What Knomosis guarantees, and what it does not

Knomosis is the ledger under room treasuries. Licio is pinned to its version
0.14.72, and this section describes that version. Its
[own trust model](https://github.com/swva-technologies/knomosis/blob/fdf5ca5b770079bbb408d14f65b9309d157f419c/docs/TRUST_MODEL.md)
has the full list. Licio has used it only as a local ledger (EXT-001), and the
features that touch it are off by default.

Proved in Lean, about the ledger's model:

- Every state the ledger reaches comes from steps that were allowed
  (its workstream KR, `runtime_trace_reachable`).
- No signed action runs twice (`nonce_never_reused`).
- The answer to "would this run now?", which Licio shows before you sign, is what
  then happens if you sign it at once and nothing else runs first (its workstream LI,
  `question_right`).
- A vote is counted once, and the tally is the votes cast (its workstream GL,
  `vote_counted_once`, `tally_eq_votes_cast`).
- Money leaves a room's treasury only by a payment that passed its vote, and
  nobody holds a key to the treasury (`treasury_outflow_requires_enactment`,
  `treasury_keyless`).
- If one honest party watches Ethereum and answers every false claim within
  seven days, every settled state of the ledger is the true one (its workstream
  RF, `settled_root_true`).
- A withdrawal is paid once, to its owner, and only out of what the ledger owes
  (its workstream BF, `withdrawal_claim_sound`, `withdrawal_paid_once`).
- A jury's result is one of the two offers, only drawn jurors vote, and each once
  (its workstream JL, `ruling_is_an_offer`, `juror_is_drawn`,
  `juror_votes_once`).
- A held grant ends at the latest 24 days after its last step, and pays exactly
  what was held for it (`deal_always_closes`, `close_pays_what_is_held`).

Not guaranteed:

| You trust | Why, today | Changes with |
|---|---|---|
| The code that runs to match the proofs | The two contracts that decide a single step are proved equal to the Lean model. The other contracts and the server program are written by hand after it and only tested against it | LM.1, through Knomosis MV.2 and MV.3 |
| Somebody to watch the withdrawals | The bridge pays what a claimed state of the ledger owes once that has stood on Ethereum for seven days. No key approves it. A false claim that nobody answers in that time is paid | Stays. Watchers are paid from fees, and anyone can be one |
| Nobody to have to step in | No one can pause, repair or upgrade the contracts. If the ledger stops settling for a month, anyone can close it, and the bridge then pays users from the last settled state | Stays. A bug cannot be undone, which is why LM.1 comes first |
| One node to carry your action | Sequencers take turns, and Ethereum has a queue that none of them can refuse. Licio still sends every action through the one node behind its gateway, which can leave it out or stop (`apps/api/src/knomosis/gateway.ts`) | KI.6 |
| Licio's registrar | The API server holds the key that writes each room's list of voters. Whoever has it could add false voters and win a later vote. It cannot vote for a member, change an open vote or move money, and the list is public (`apps/api/src/treasury/registrar.ts`) | Stays. The members can vote in another registrar |
| Jurors to be honest, and right | They are known once drawn and their votes are public, so somebody can bribe them, or mislead all of them with one file. The result is always one of the two offers, whatever they do (`apps/web/src/components/deals/DealPanel.tsx`) | Stays. The losing side can appeal once, to fifteen others, so a bribe has to buy eight of them, and the pool caps what one grant can be worth. Jurors practise every week on disputes that are over, and whoever is often wrong there loses the place (`apps/api/src/treasury/jury-duty.ts`) |
| Licio to know its jurors | The same key keeps the pool that juries are drawn from. Whoever has it could fill the pool with accounts of its own, which can be drawn for grants set aside four weeks later or after, and decide how those are divided. It cannot change who may judge a grant that is held already. It cannot choose who is drawn, vote for a juror or take money out of a deal, and the pool is public (`apps/api/src/treasury/jurors.ts`) | Stays. The page of a held grant says so |
| Licio to show the ledger as it is | The app shows what one gateway answers. The ledger is public, so anyone can check it another way once it is on a public network (`apps/api/src/knomosis/gateway.ts`) | KI.6 |
| Nobody to have missed a flaw | It has had no outside audit. If a bug paid out wrongly, no one could recover the money (EXT-003) | LM.1 |
