// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What Licio keeps of its jurors' service (docs/planning/25-deals-and-juries.md,
// section 7): the practice cases and the answers to them, the reasons behind real
// votes, and what became of each juror.  Points, warnings and who may join are
// worked out from these rows (`jury-duty.ts`), never stored beside them.

import type { JurorEventKind, LedgerSide } from '@licio/shared';
import type { InMemoryDealFileStore, InMemoryJurorStore } from './stores.js';

/** A case that jurors practise on. */
export interface PracticeCaseRecord {
  caseId: string;
  /** The held grant it was made from; null when it was written. */
  proposalId: string | null;
  title: string;
  agreed: string;
  payerSays: string;
  payeeSays: string;
  asset: string;
  amount: string;
  payerOffer: string;
  payeeOffer: string;
  /** What the real jury picked. */
  ruled: LedgerSide | null;
  /** What the jurors who practised on it agree on; null while too few have. */
  answer: LedgerSide | 'unclear' | null;
  /** Its text cannot be shown, or no longer. */
  withheld: boolean;
  createdAt: string;
  settledAt: string | null;
}

export interface PracticeAnswerRecord {
  userId: string;
  caseId: string;
  /** The duty day it was asked on; null before the person joined.  A written case can
   *  be asked again on a later one. */
  week: number | null;
  askedAt: string;
  choice: LedgerSide | null;
  answeredAt: string | null;
}

/** Why a juror voted as they did. */
export interface JurorOpinionRecord {
  proposalId: string;
  onAppeal: boolean;
  userId: string;
  choice: LedgerSide;
  reasons: string;
  /** Does the ledger have the vote? */
  cast: boolean;
  updatedAt: string;
}

export interface JurorEventRecord {
  userId: string;
  seq: number;
  kind: JurorEventKind;
  week: number | null;
  note: string | null;
  /** The person at Licio who decided it. */
  byUserId: string | null;
  at: string;
}

/** Kinds that end a juror's place. */
export const ENDS_PLACE: ReadonlySet<JurorEventKind> = new Set(['absent', 'points', 'bribery']);
/** Kinds that decide whether somebody may have a place at all: the last one counts. */
export const BAR_KINDS = ['points', 'bribery', 'cleared'] as const satisfies JurorEventKind[];

/** What is left of a case that cannot be shown. */
export const WITHHELD = { withheld: true, title: '', agreed: '', payerSays: '', payeeSays: '' };

export interface JuryDutyStore {
  /** Add a case; false when it is there, or one of the same held grant.  It gets no
   *  text when what a side wrote was erased in the meantime: that is looked at in the
   *  same step, and an erasure withholds the cases after it has erased the files. */
  addCase(record: PracticeCaseRecord): Promise<boolean>;
  listCases(): Promise<PracticeCaseRecord[]>;
  /** Write what the first answers come to, once. */
  settleCase(caseId: string, answer: LedgerSide | 'unclear', at: string): Promise<boolean>;
  /** Take away the text of the case made from a held grant. */
  withholdCase(proposalId: string): Promise<void>;

  /** Ask somebody these cases on a duty day, except those they were asked on it. */
  ask(userId: string, caseIds: readonly string[], week: number, at: string): Promise<void>;
  /** Ask somebody the cases that come before joining, all of them or none.  One they
   *  answered before is opened again.  `last` is when they were last asked any; false
   *  when another request was first. */
  askEntry(
    userId: string,
    caseIds: readonly string[],
    last: string | null,
    at: string,
  ): Promise<boolean>;
  /** Take an answer; false when it was not asked, or is answered. */
  answer(
    key: Pick<PracticeAnswerRecord, 'userId' | 'caseId' | 'week'>,
    choice: LedgerSide,
    at: string,
  ): Promise<boolean>;
  asked(userId: string): Promise<PracticeAnswerRecord[]>;
  askedInWeek(week: number): Promise<PracticeAnswerRecord[]>;
  /** The answers to a case, the first ones first. */
  answersTo(caseId: string): Promise<PracticeAnswerRecord[]>;

  /** Write a juror's reasons for one choice, until the ledger has the vote.  Reasons
   *  belong to the choice they were given for: two votes may be drafted, and the
   *  ledger gets one. */
  saveOpinion(record: Omit<JurorOpinionRecord, 'cast'>): Promise<void>;
  /** The ledger has the vote, with the reasons given for that choice if any were. */
  castOpinion(key: Omit<JurorOpinionRecord, 'cast' | 'reasons'>): Promise<void>;
  opinionsOn(proposalId: string): Promise<JurorOpinionRecord[]>;
  opinionsBy(userId: string): Promise<JurorOpinionRecord[]>;

  /** Remember who was drawn for a dispute. */
  addDraws(proposalId: string, userIds: readonly string[]): Promise<void>;
  /** The disputes somebody was drawn for. */
  drawsOf(userId: string): Promise<string[]>;

  eventsOf(userId: string): Promise<JurorEventRecord[]>;
  eventsBetween(from: string, to: string): Promise<JurorEventRecord[]>;
  eventsOfWeek(week: number): Promise<JurorEventRecord[]>;
  /** The last event of everybody whose last one is of this kind. */
  waiting(kind: JurorEventKind): Promise<JurorEventRecord[]>;
  /** Add one person's events, and end their place if one of them does: all of it or
   *  nothing.  False when another event was first. */
  record(events: readonly JurorEventRecord[]): Promise<boolean>;

  eraseUser(userId: string): Promise<void>;
  clear(): Promise<void>;
}

const clone = <T>(value: T): T => structuredClone(value);
const byTime = (a: { answeredAt: string | null }, b: { answeredAt: string | null }): number =>
  (a.answeredAt ?? '').localeCompare(b.answeredAt ?? '');

export class InMemoryJuryDutyStore implements JuryDutyStore {
  readonly #cases = new Map<string, PracticeCaseRecord>();
  #answers: PracticeAnswerRecord[] = [];
  #opinions: JurorOpinionRecord[] = [];
  #events: JurorEventRecord[] = [];
  #draws: { proposalId: string; userId: string }[] = [];

  constructor(
    private readonly jurors: InMemoryJurorStore,
    private readonly files: InMemoryDealFileStore,
  ) {
    jurors.isBarred = (userId) => {
      const last = this.#events
        .filter((r) => r.userId === userId && BAR_KINDS.some((kind) => kind === r.kind))
        .sort((a, b) => a.seq - b.seq)
        .at(-1);
      return last !== undefined && last.kind !== 'cleared';
    };
  }

  #answer(key: Pick<PracticeAnswerRecord, 'userId' | 'caseId' | 'week'>) {
    return this.#answers.find(
      (r) => r.userId === key.userId && r.caseId === key.caseId && r.week === key.week,
    );
  }

  async addCase(record: PracticeCaseRecord): Promise<boolean> {
    const { caseId, proposalId } = record;
    const same = [...this.#cases.values()].some(
      (one) => proposalId !== null && one.proposalId === proposalId,
    );
    if (this.#cases.has(caseId) || same) return false;
    const kept = proposalId === null || this.files.bothKept(proposalId);
    this.#cases.set(caseId, { ...clone(record), ...(kept ? {} : WITHHELD) });
    return true;
  }

  async listCases(): Promise<PracticeCaseRecord[]> {
    return [...this.#cases.values()]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.caseId.localeCompare(b.caseId))
      .map(clone);
  }

  async settleCase(caseId: string, answer: LedgerSide | 'unclear', at: string): Promise<boolean> {
    const row = this.#cases.get(caseId);
    if (row === undefined || row.answer !== null) return false;
    row.answer = answer;
    row.settledAt = at;
    return true;
  }

  async withholdCase(proposalId: string): Promise<void> {
    for (const row of this.#cases.values()) {
      if (row.proposalId !== proposalId) continue;
      Object.assign(row, WITHHELD);
    }
  }

  async ask(
    userId: string,
    caseIds: readonly string[],
    week: number,
    askedAt: string,
  ): Promise<void> {
    for (const caseId of caseIds) {
      if (this.#answer({ userId, caseId, week }) !== undefined) continue;
      this.#answers.push({ userId, caseId, week, askedAt, choice: null, answeredAt: null });
    }
  }

  async askEntry(
    userId: string,
    caseIds: readonly string[],
    last: string | null,
    askedAt: string,
  ): Promise<boolean> {
    const before = this.#answers.filter((r) => r.userId === userId && r.week === null);
    const latest = before.map((r) => r.askedAt).sort();
    if ((latest.at(-1) ?? null) !== last) return false;
    for (const caseId of caseIds) {
      const fresh = { userId, caseId, week: null, askedAt, choice: null, answeredAt: null };
      const row = this.#answer(fresh);
      if (row === undefined) this.#answers.push(fresh);
      else Object.assign(row, fresh);
    }
    return true;
  }

  async answer(
    key: Pick<PracticeAnswerRecord, 'userId' | 'caseId' | 'week'>,
    choice: LedgerSide,
    at: string,
  ): Promise<boolean> {
    const row = this.#answer(key);
    if (row === undefined || row.choice !== null) return false;
    row.choice = choice;
    row.answeredAt = at;
    return true;
  }

  async asked(userId: string): Promise<PracticeAnswerRecord[]> {
    return this.#answers.filter((r) => r.userId === userId).map(clone);
  }

  async askedInWeek(week: number): Promise<PracticeAnswerRecord[]> {
    return this.#answers.filter((r) => r.week === week).map(clone);
  }

  async answersTo(caseId: string): Promise<PracticeAnswerRecord[]> {
    return this.#answers
      .filter((r) => r.caseId === caseId && r.choice !== null)
      .sort((a, b) => byTime(a, b) || a.userId.localeCompare(b.userId))
      .map(clone);
  }

  #opinion(key: Omit<JurorOpinionRecord, 'cast' | 'reasons' | 'updatedAt'>) {
    return this.#opinions.find(
      (r) =>
        r.proposalId === key.proposalId &&
        r.onAppeal === key.onAppeal &&
        r.userId === key.userId &&
        r.choice === key.choice,
    );
  }

  async saveOpinion(record: Omit<JurorOpinionRecord, 'cast'>): Promise<void> {
    const row = this.#opinion(record);
    if (row === undefined) this.#opinions.push({ ...record, cast: false });
    else if (!row.cast) Object.assign(row, record);
  }

  async castOpinion(key: Omit<JurorOpinionRecord, 'cast' | 'reasons'>): Promise<void> {
    const row = this.#opinion(key);
    if (row === undefined) this.#opinions.push({ ...key, reasons: '', cast: true });
    else row.cast = true;
  }

  async opinionsOn(proposalId: string): Promise<JurorOpinionRecord[]> {
    return this.#opinions.filter((r) => r.proposalId === proposalId).map(clone);
  }

  async opinionsBy(userId: string): Promise<JurorOpinionRecord[]> {
    return this.#opinions.filter((r) => r.userId === userId).map(clone);
  }

  async addDraws(proposalId: string, userIds: readonly string[]): Promise<void> {
    for (const userId of userIds) {
      const known = this.#draws.some((r) => r.proposalId === proposalId && r.userId === userId);
      if (!known) this.#draws.push({ proposalId, userId });
    }
  }

  async drawsOf(userId: string): Promise<string[]> {
    return this.#draws.filter((r) => r.userId === userId).map((r) => r.proposalId);
  }

  async eventsOf(userId: string): Promise<JurorEventRecord[]> {
    return this.#events
      .filter((r) => r.userId === userId)
      .sort((a, b) => a.seq - b.seq)
      .map(clone);
  }

  async eventsBetween(from: string, to: string): Promise<JurorEventRecord[]> {
    return this.#events.filter((r) => r.at >= from && r.at < to).map(clone);
  }

  async eventsOfWeek(week: number): Promise<JurorEventRecord[]> {
    return this.#events.filter((r) => r.week === week).map(clone);
  }

  async waiting(kind: JurorEventKind): Promise<JurorEventRecord[]> {
    return this.#events
      .filter(
        (r) => r.kind === kind && !this.#events.some((o) => o.userId === r.userId && o.seq > r.seq),
      )
      .sort((a, b) => a.at.localeCompare(b.at))
      .map(clone);
  }

  async record(events: readonly JurorEventRecord[]): Promise<boolean> {
    const taken = events.some((one) =>
      this.#events.some(
        (r) =>
          r.userId === one.userId &&
          (r.seq === one.seq || (one.week !== null && r.week === one.week)),
      ),
    );
    if (taken) return false;
    this.#events.push(...events.map(clone));
    for (const { kind, userId, at } of events) {
      if (ENDS_PLACE.has(kind)) this.jurors.endPlaces(userId, at);
    }
    return true;
  }

  async eraseUser(userId: string): Promise<void> {
    this.#answers = this.#answers.filter((r) => r.userId !== userId);
    this.#opinions = this.#opinions.filter((r) => r.userId !== userId);
    this.#events = this.#events.filter((r) => r.userId !== userId);
    this.#draws = this.#draws.filter((r) => r.userId !== userId);
    for (const row of this.#events) if (row.byUserId === userId) row.byUserId = null;
  }

  async clear(): Promise<void> {
    this.#cases.clear();
    this.#answers = [];
    this.#opinions = [];
    this.#draws = [];
    this.#events = [];
  }
}
