// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What Licio asks of its jurors, and what becomes of them
// (docs/planning/25-deals-and-juries.md, section 7).
//
// Before joining, somebody answers three written cases rightly.  Then every Saturday
// brings two practice cases.  Two missed Saturdays in a row end a place, and so do
// eighteen points: three for each answer against a clear one, one less for each
// that is with it.  Whether a juror is bribed or careless makes no difference to
// that.  A person looks at it again if the juror asks, and only a person removes
// somebody for a bribe.  Everything here is worked out from the rows of
// `jury-duty-stores.ts`; the ledger's part is that a place ends.

import {
  BONUS_DUTY_DAYS,
  BONUS_MISSED_DAYS,
  clearAnswer,
  dutyDay,
  dutyDayOf,
  ENTRY_CASES,
  ENTRY_RETRY_MS,
  jurorPoints,
  lastQuarter,
  MISSED_DUTY_DAYS,
  OUT_POINTS,
  PRACTICE_CASES,
  WARNING_POINTS,
} from '@licio/governance';
import type { JurorEventKind, JurorService, JuryOversight, LedgerSide } from '@licio/shared';
import type {
  JurorEventRecord,
  JurorOpinionRecord,
  PracticeAnswerRecord,
  PracticeCaseRecord,
} from './jury-duty-stores.js';
import { type PracticeCaseDeps, syncPracticeCases } from './practice-cases.js';
import { type TreasuryGovernanceError, tgErr } from './profile.js';
import type { JurorRecord, JurorStore } from './stores.js';

export interface JuryDutyDeps extends PracticeCaseDeps {
  jurors: JurorStore;
  notifyUser: (userId: string) => Promise<void>;
}

const isoNow = (deps: Pick<JuryDutyDeps, 'now'>): string => new Date(deps.now()).toISOString();

// ---------------------------------------------------------------------------
// Where somebody stands
// ---------------------------------------------------------------------------

interface Standing {
  passed: boolean;
  /** Why the place ended for good, until a person has cleared it. */
  barred: 'points' | 'bribery' | null;
  review: 'none' | 'requested' | 'upheld';
}

export function standingOf(events: readonly JurorEventRecord[]): Standing {
  const standing: Standing = { passed: false, barred: null, review: 'none' };
  for (const { kind } of events) {
    if (kind === 'passed') standing.passed = true;
    else if (kind === 'points' || kind === 'bribery') {
      Object.assign(standing, { barred: kind, review: 'none' });
    } else if (kind === 'review') standing.review = 'requested';
    else if (kind === 'upheld') standing.review = 'upheld';
    else if (kind === 'cleared') Object.assign(standing, { barred: null, review: 'none' });
  }
  return standing;
}

/** An answer is owed to a case, unless its text was taken away since. */
const owes = (cases: readonly PracticeCaseRecord[], { caseId, choice }: PracticeAnswerRecord) =>
  choice === null && cases.some((one) => one.caseId === caseId && !one.withheld);

/** Why this person may not become a juror now, or null. */
export async function dutyObjection(
  deps: Pick<JuryDutyDeps, 'duty'>,
  userId: string,
): Promise<TreasuryGovernanceError | null> {
  const { passed, barred } = standingOf(await deps.duty.eventsOf(userId));
  if (barred !== null) return tgErr(403, 'juror_barred', 'Your place as a juror was ended.');
  return passed ? null : tgErr(409, 'juror_untested', 'Answer the three practice cases first.');
}

interface Outcome {
  title: string;
  choice: LedgerSide;
  answer: LedgerSide;
  /** When it counts from. */
  at: string;
  /** Written cases have public answers, so a right one earns nothing. */
  counts: boolean;
}

/** Every answer and every vote that a clear answer is there for, the oldest first. */
function outcomesOf(
  cases: readonly PracticeCaseRecord[],
  asked: readonly PracticeAnswerRecord[],
  opinions: readonly JurorOpinionRecord[],
): Outcome[] {
  const outcomes: Outcome[] = [];
  const add = (one: PracticeCaseRecord | undefined, choice: LedgerSide, given: string) => {
    if (one === undefined || one.answer === null || one.answer === 'unclear') return;
    const { answer, title, settledAt } = one;
    const at = settledAt !== null && settledAt > given ? settledAt : given;
    const counts = one.proposalId !== null || choice !== answer;
    outcomes.push({ title, choice, answer, at, counts });
  };
  for (const { caseId, week, choice, answeredAt } of asked) {
    if (week === null || choice === null || answeredAt === null) continue;
    add(
      cases.find((one) => one.caseId === caseId),
      choice,
      answeredAt,
    );
  }
  for (const { proposalId, choice, cast, updatedAt } of opinions) {
    if (!cast) continue;
    add(
      cases.find((one) => one.proposalId === proposalId),
      choice,
      updatedAt,
    );
  }
  return outcomes.sort((a, b) => a.at.localeCompare(b.at));
}

/** The points since a person last cleared them. */
function pointsOf(events: readonly JurorEventRecord[], outcomes: readonly Outcome[]): number {
  const since = events.filter((one) => one.kind === 'cleared').at(-1)?.at ?? '';
  const counted = outcomes.filter((one) => one.counts && one.at > since);
  return jurorPoints(counted.map((one) => (one.choice === one.answer ? 'right' : 'wrong')));
}

const nextEvent = (
  deps: Pick<JuryDutyDeps, 'now'>,
  userId: string,
  events: readonly JurorEventRecord[],
  kind: JurorEventKind,
  more: Partial<Pick<JurorEventRecord, 'note' | 'byUserId' | 'week'>> = {},
): JurorEventRecord => ({
  userId,
  seq: (events.at(-1)?.seq ?? 0) + 1,
  kind,
  week: null,
  note: null,
  byUserId: null,
  at: isoNow(deps),
  ...more,
});

const CONFLICT = tgErr(409, 'juror_changed', 'This changed in the meantime; look at it again.');

const caseView = (one: PracticeCaseRecord): JurorService['cases'][number] => ({
  case_id: one.caseId,
  title: one.title,
  agreed: one.agreed,
  payer_says: one.payerSays,
  payee_says: one.payeeSays,
  asset: one.asset,
  amount: one.amount,
  payer_offer: one.payerOffer,
  payee_offer: one.payeeOffer,
});

/** How many past answers a juror sees. */
const RESULTS_SHOWN = 10;

/** What is asked of somebody now, and how they have done. */
export async function jurorService(deps: JuryDutyDeps, userId: string): Promise<JurorService> {
  const [events, cases, asked, opinions] = await Promise.all([
    deps.duty.eventsOf(userId),
    deps.duty.listCases(),
    deps.duty.asked(userId),
    deps.duty.opinionsBy(userId),
  ]);
  const standing = standingOf(events);
  const day = dutyDay(deps.now());
  const open = day.opens <= deps.now();
  const week = standing.passed ? day.week : null;
  const waiting = asked.filter((one) => one.week === week && one.choice === null);
  const outcomes = outcomesOf(cases, asked, opinions);
  const retry = standing.passed ? null : entryRetry(cases, asked);
  return {
    passed: standing.passed,
    barred: standing.barred,
    review: standing.review,
    retry_at: retry === null || retry <= deps.now() ? null : new Date(retry).toISOString(),
    points: pointsOf(events, outcomes),
    warning_points: WARNING_POINTS,
    out_points: OUT_POINTS,
    missed: missedInRow(events),
    day: {
      open,
      opens_at: new Date(day.opens).toISOString(),
      closes_at: new Date(day.closes).toISOString(),
    },
    cases:
      standing.passed && !open
        ? []
        : cases
            .filter((one) => !one.withheld && waiting.some(({ caseId }) => caseId === one.caseId))
            .map(caseView),
    results: outcomes
      .slice(-RESULTS_SHOWN)
      .reverse()
      .map(({ title, choice, answer }) => ({ title, choice, answer })),
  };
}

/** The duty days missed one after the other until now. */
function missedInRow(events: readonly JurorEventRecord[]): number {
  let missed = 0;
  for (const { kind } of events) {
    if (kind === 'missed') missed += 1;
    else if (kind === 'done' || kind === 'absent') missed = 0;
  }
  return missed;
}

// ---------------------------------------------------------------------------
// Before joining
// ---------------------------------------------------------------------------

/** The last cases somebody was asked before joining. */
function entryBatch(asked: readonly PracticeAnswerRecord[]): PracticeAnswerRecord[] {
  const before = asked.filter((one) => one.week === null);
  const latest = before.reduce((at, one) => (one.askedAt > at ? one.askedAt : at), '');
  return before.filter((one) => one.askedAt === latest);
}

/** When somebody who got one wrong may try again, or null if none was. */
function entryRetry(
  cases: readonly PracticeCaseRecord[],
  asked: readonly PracticeAnswerRecord[],
): number | null {
  const batch = entryBatch(asked);
  const wrong = batch.some(
    ({ caseId, choice }) =>
      choice !== null && cases.find((one) => one.caseId === caseId)?.answer !== choice,
  );
  return wrong && batch.every((one) => one.choice !== null)
    ? Date.parse(batch[0]?.askedAt ?? '') + ENTRY_RETRY_MS
    : null;
}

const isWritten = (one: PracticeCaseRecord): boolean => one.proposalId === null;

/** When somebody was last asked each case. */
function lastAsked(asked: readonly PracticeAnswerRecord[]): ReadonlyMap<string, string> {
  const last = new Map<string, string>();
  for (const { caseId, askedAt } of asked) {
    if (askedAt > (last.get(caseId) ?? '')) last.set(caseId, askedAt);
  }
  return last;
}

/** The written cases, first those somebody has not had, then those they had longest
 *  ago: they come up again once somebody has had them all. */
function writtenInTurn(
  cases: readonly PracticeCaseRecord[],
  last: ReadonlyMap<string, string>,
): string[] {
  return cases
    .filter(isWritten)
    .map((one) => one.caseId)
    .sort((a, b) => (last.get(a) ?? '').localeCompare(last.get(b) ?? ''));
}

/** Ask the three cases that come before joining. */
export async function startEntry(
  deps: JuryDutyDeps,
  userId: string,
): Promise<TreasuryGovernanceError | { ok: true }> {
  const { passed, barred } = standingOf(await deps.duty.eventsOf(userId));
  if (passed || barred !== null) {
    return tgErr(409, 'juror_tested', 'You do not need the practice cases for that.');
  }
  const [cases, asked] = await Promise.all([deps.duty.listCases(), deps.duty.asked(userId)]);
  const batch = entryBatch(asked);
  if (batch.some((one) => one.choice === null)) return { ok: true };
  const retry = entryRetry(cases, asked);
  if (retry !== null && retry > deps.now()) {
    return tgErr(409, 'juror_retry_later', 'You can try again a week after the last time.');
  }
  const ids = writtenInTurn(cases, lastAsked(asked)).slice(0, ENTRY_CASES);
  if (ids.length < ENTRY_CASES) {
    return tgErr(409, 'no_practice_cases', 'There are no practice cases yet.');
  }
  // When another request was first, its cases are the ones that are open.
  await deps.duty.askEntry(userId, ids, batch[0]?.askedAt ?? null, isoNow(deps));
  return { ok: true };
}

/** Take an answer to a practice case.  The last right one before joining lets
 *  somebody join. */
export async function answerPractice(
  deps: JuryDutyDeps,
  input: { userId: string; caseId: string; choice: LedgerSide },
): Promise<TreasuryGovernanceError | { ok: true }> {
  const { userId, caseId, choice } = input;
  // A written case can come up again; the last time is the one that is open.
  const row = (await deps.duty.asked(userId))
    .filter((one) => one.caseId === caseId)
    .sort((a, b) => a.askedAt.localeCompare(b.askedAt))
    .at(-1);
  if (row === undefined) return tgErr(404, 'not_found', 'You were not asked this case.');
  if (row.week !== null && deps.now() >= dutyDayOf(row.week).closes) {
    return tgErr(409, 'duty_day_over', 'That duty day is over.');
  }
  // Answering twice changes nothing, but may finish what a failure left undone.
  await deps.duty.answer({ userId, caseId, week: row.week }, choice, isoNow(deps));
  if (row.week !== null) return { ok: true };
  const cases = await deps.duty.listCases();
  const batch = entryBatch(await deps.duty.asked(userId));
  const right = batch.filter(
    (one) =>
      one.choice !== null &&
      cases.find((other) => other.caseId === one.caseId)?.answer === one.choice,
  );
  if (batch.length < ENTRY_CASES || right.length < batch.length) return { ok: true };
  const events = await deps.duty.eventsOf(userId);
  if (standingOf(events).passed) return { ok: true };
  return (await deps.duty.record([nextEvent(deps, userId, events, 'passed')]))
    ? { ok: true }
    : CONFLICT;
}

// ---------------------------------------------------------------------------
// The sweep
// ---------------------------------------------------------------------------

/** Go through the week: ask the cases of an open duty day, or close the last one.
 *  `overdue` are the accounts of jurors who were drawn for a dispute before the duty
 *  day and have not voted.  Returns who still has a case to answer. */
export async function syncDuty(
  deps: JuryDutyDeps,
  deploymentId: string,
  overdue: ReadonlySet<string>,
  onError: (error: unknown) => void,
): Promise<ReadonlySet<string>> {
  let cases: PracticeCaseRecord[];
  try {
    cases = await syncPracticeCases(deps);
  } catch (error) {
    onError(error);
    cases = await deps.duty.listCases();
  }
  for (const one of cases) {
    if (one.answer !== null || one.withheld) continue;
    const answers = await deps.duty.answersTo(one.caseId);
    const answer = clearAnswer(answers.flatMap(({ choice }) => choice ?? []));
    if (answer !== null) await deps.duty.settleCase(one.caseId, answer, isoNow(deps));
  }
  const day = dutyDay(deps.now());
  const rows = await deps.jurors.listAll(deploymentId);
  const seated = rows.filter(
    (one): one is JurorRecord & { userId: string } =>
      one.wanted && one.place !== null && one.userId !== null,
  );
  if (day.opens > deps.now()) {
    // A case of an account that somebody had before is still theirs to decide.
    const late = new Set(rows.flatMap((one) => (overdue.has(one.actorId) ? one.userId : [])));
    await closeDay(deps, day.week - 1, seated, late, onError);
    return new Set();
  }
  const asked = await deps.duty.askedInWeek(day.week);
  for (const { userId } of seated) {
    if (asked.some((one) => one.userId === userId)) continue;
    try {
      const chosen = await chooseCases(deps, userId, cases);
      await deps.duty.ask(userId, chosen, day.week, isoNow(deps));
    } catch (error) {
      onError(error);
    }
  }
  const now = await deps.duty.askedInWeek(day.week);
  return new Set(now.filter((one) => owes(cases, one)).map((one) => one.userId));
}

/** The cases for one juror: disputes that are over first, the oldest first, so that
 *  each soon has its fifteen answers.  Written ones fill the gaps: a duty day always
 *  asks for something. */
async function chooseCases(
  deps: JuryDutyDeps,
  userId: string,
  cases: readonly PracticeCaseRecord[],
): Promise<string[]> {
  const last = lastAsked(await deps.duty.asked(userId));
  const chosen: string[] = [];
  for (const one of cases) {
    if (isWritten(one) || one.withheld || one.answer !== null || last.has(one.caseId)) continue;
    if (chosen.length === PRACTICE_CASES) return chosen;
    if (await isStranger(deps, userId, one.proposalId ?? '')) chosen.push(one.caseId);
  }
  return [...chosen, ...writtenInTurn(cases, last).slice(0, PRACTICE_CASES - chosen.length)];
}

/** Whether somebody had no part in a dispute: not a member of its room, not one of
 *  its sides, and not one of its jurors. */
async function isStranger(
  deps: JuryDutyDeps,
  userId: string,
  proposalId: string,
): Promise<boolean> {
  const proposal = await deps.proposals.getById(proposalId);
  if (proposal === null || (await deps.rooms.isMember(proposal.roomId, userId))) return false;
  const files = await deps.dealFiles.list(proposalId);
  if (files.some((one) => [one.authorUserId, one.replyAuthorUserId].includes(userId))) return false;
  if ((await deps.duty.drawsOf(userId)).includes(proposalId)) return false;
  return !(await deps.duty.opinionsOn(proposalId)).some((one) => one.userId === userId);
}

/** Whoever was asked later than this before the end had too little time to miss it. */
const FAIR_MS = 86_400_000;

/** Write down who did the duty day that is over, and end the places that end by it.
 *  It is for those who were asked, whatever became of their place since: leaving and
 *  coming back gets nobody out of it. */
async function closeDay(
  deps: JuryDutyDeps,
  week: number,
  seated: readonly (JurorRecord & { userId: string })[],
  late: ReadonlySet<string | null>,
  onError: (error: unknown) => void,
): Promise<void> {
  const fair = new Date(dutyDayOf(week).closes - FAIR_MS).toISOString();
  const closed = new Set((await deps.duty.eventsOfWeek(week)).map((one) => one.userId));
  const [cases, asked] = await Promise.all([deps.duty.listCases(), deps.duty.askedInWeek(week)]);
  for (const userId of new Set(asked.map((one) => one.userId))) {
    if (closed.has(userId)) continue;
    const mine = asked.filter((one) => one.userId === userId);
    const open = mine.filter((one) => owes(cases, one));
    if (open.some((one) => one.askedAt > fair)) continue;
    try {
      const events = await deps.duty.eventsOf(userId);
      // The place may have ended since the sweep began: then a review is what counts.
      if (standingOf(events).barred !== null) continue;
      const missed = late.has(userId) || open.length > 0;
      const first = nextEvent(deps, userId, events, missed ? 'missed' : 'done', { week });
      const all = [...events, first];
      const points = pointsOf(
        events,
        outcomesOf(cases, await deps.duty.asked(userId), await deps.duty.opinionsBy(userId)),
      );
      const end: JurorEventKind | null =
        points >= OUT_POINTS ? 'points' : missedInRow(all) >= MISSED_DUTY_DAYS ? 'absent' : null;
      const last = end === null ? [] : [nextEvent(deps, userId, all, end)];
      if (!(await deps.duty.record([first, ...last]))) continue;
      // Who has left is not written to.
      if (!seated.some((one) => one.userId === userId)) continue;
      if (missed || end !== null || points >= WARNING_POINTS) await deps.notifyUser(userId);
    } catch (error) {
      onError(error);
    }
  }
}

// ---------------------------------------------------------------------------
// What a person decides
// ---------------------------------------------------------------------------

/** Ask for a person to look at why a place ended.  Once for each time. */
export async function requestReview(
  deps: JuryDutyDeps,
  input: { userId: string; statement: string },
): Promise<TreasuryGovernanceError | { ok: true }> {
  const { userId, statement } = input;
  const events = await deps.duty.eventsOf(userId);
  const { barred, review } = standingOf(events);
  if (barred === null || review !== 'none') {
    return tgErr(409, 'no_review', 'There is nothing to look at again.');
  }
  const event = nextEvent(deps, userId, events, 'review', { note: statement });
  return (await deps.duty.record([event])) ? { ok: true } : CONFLICT;
}

/** Decide a review, or end a juror's place because a bribe was proven. */
export async function decideJuror(
  deps: JuryDutyDeps,
  input: {
    userId: string;
    decision: 'cleared' | 'upheld' | 'bribery';
    note: string;
    byUserId: string;
  },
): Promise<TreasuryGovernanceError | { ok: true }> {
  const { userId, decision, note, byUserId } = input;
  if (userId === byUserId) {
    return tgErr(403, 'own_case', 'Somebody else has to decide about you.');
  }
  const events = await deps.duty.eventsOf(userId);
  const { passed, barred, review } = standingOf(events);
  const allowed = decision === 'bribery' ? passed && barred !== 'bribery' : review === 'requested';
  if (!allowed) return tgErr(409, 'no_review', 'There is nothing to decide about this juror.');
  const event = nextEvent(deps, userId, events, decision, { note, byUserId });
  if (!(await deps.duty.record([event]))) return CONFLICT;
  await deps.notifyUser(userId);
  return { ok: true };
}

/** Rulings against a clear answer are shown for so long. */
const DOUBTFUL_MS = 180 * 86_400_000;

/** What waits for a person: jurors who asked for a review, rulings that the jurors
 *  who practised on them clearly disagree with, and who has earned the bonus of the
 *  last quarter.  Licio's server cannot move money, so a person pays it. */
export async function juryOversight(
  deps: JuryDutyDeps,
  deploymentId: string | null,
): Promise<JuryOversight> {
  const cases = await deps.duty.listCases();
  const reviews = await Promise.all(
    (await deps.duty.waiting('review')).map(async ({ userId, note, at }) => {
      const events = await deps.duty.eventsOf(userId);
      const outcomes = outcomesOf(
        cases,
        await deps.duty.asked(userId),
        await deps.duty.opinionsBy(userId),
      );
      return {
        user_id: userId,
        barred: standingOf(events).barred,
        ended_because:
          events.filter(({ kind }) => kind === 'points' || kind === 'bribery').at(-1)?.note ?? null,
        statement: note ?? '',
        asked_at: at,
        points: pointsOf(events, outcomes),
        results: outcomes.map(({ title, choice, answer }) => ({ title, choice, answer })),
      };
    }),
  );
  const since = new Date(deps.now() - DOUBTFUL_MS).toISOString();
  const doubtful = await Promise.all(
    cases
      .filter(({ ruled, answer, settledAt }) => {
        const clear = answer === 'payer' || answer === 'payee';
        return clear && ruled !== null && ruled !== answer && (settledAt ?? '') >= since;
      })
      .map(async ({ proposalId, title, ruled, answer, settledAt }) => ({
        proposal_id: proposalId ?? '',
        title,
        ruled: ruled as LedgerSide,
        answer: answer as LedgerSide,
        settled_at: settledAt ?? '',
        votes: (await deps.duty.opinionsOn(proposalId ?? ''))
          .filter((one) => one.cast)
          .map((one) => ({
            user_id: one.userId,
            on_appeal: one.onAppeal,
            choice: one.choice,
            reasons: one.reasons,
          })),
      })),
  );
  const { from, to } = lastQuarter(deps.now());
  const quarter = { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
  const days = new Map<string, { done: number; missed: number }>();
  for (const { userId, kind } of await deps.duty.eventsBetween(quarter.from, quarter.to)) {
    if (kind !== 'done' && kind !== 'missed') continue;
    const count = days.get(userId) ?? { done: 0, missed: 0 };
    count[kind] += 1;
    days.set(userId, count);
  }
  const rows = deploymentId === null ? [] : await deps.jurors.listAll(deploymentId);
  const bonus: JuryOversight['bonus'] = [];
  for (const [userId, { done, missed }] of days) {
    if (done < BONUS_DUTY_DAYS || missed > BONUS_MISSED_DAYS) continue;
    if (standingOf(await deps.duty.eventsOf(userId)).barred === 'bribery') continue;
    // Nobody checks any more whose the account of an earlier wallet is.
    const account = rows.find((one) => one.wanted && one.userId === userId)?.actorId ?? null;
    bonus.push({ user_id: userId, ledger_account: account, duty_days: done });
  }
  return { reviews, doubtful, bonus, quarter };
}
