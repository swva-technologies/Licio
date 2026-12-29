// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The jurors' service in Postgres (`jury-duty-stores.ts` says what the rows are).

import {
  type createDbClient,
  dealFiles,
  jurorDraws,
  jurorEvents,
  jurorOpinions,
  jurors,
  practiceAnswers,
  practiceCases,
  users,
} from '@licio/db';
import type { JurorEventKind, LedgerSide } from '@licio/shared';
import { and, asc, desc, eq, gte, isNotNull, isNull, lt, not } from 'drizzle-orm';
import { isUniqueViolation } from '../lib/pg-errors.js';
import {
  ENDS_PLACE,
  type JurorEventRecord,
  type JurorOpinionRecord,
  type JuryDutyStore,
  type PracticeAnswerRecord,
  type PracticeCaseRecord,
  WITHHELD,
} from './jury-duty-stores.js';
import { isKept } from './stores.js';

type Db = ReturnType<typeof createDbClient>;

const iso = (date: Date): string => date.toISOString();
const isoOrNull = (date: Date | null): string | null => date?.toISOString() ?? null;

const mapCase = (row: typeof practiceCases.$inferSelect): PracticeCaseRecord => ({
  ...row,
  createdAt: iso(row.createdAt),
  settledAt: isoOrNull(row.settledAt),
});
const mapAnswer = (row: typeof practiceAnswers.$inferSelect): PracticeAnswerRecord => ({
  ...row,
  askedAt: iso(row.askedAt),
  answeredAt: isoOrNull(row.answeredAt),
});
const mapOpinion = (row: typeof jurorOpinions.$inferSelect): JurorOpinionRecord => ({
  ...row,
  updatedAt: iso(row.updatedAt),
});
const mapEvent = (row: typeof jurorEvents.$inferSelect): JurorEventRecord => ({
  ...row,
  at: iso(row.at),
});

const OPINION_KEY = [
  jurorOpinions.proposalId,
  jurorOpinions.onAppeal,
  jurorOpinions.userId,
  jurorOpinions.choice,
];

export class DrizzleJuryDutyStore implements JuryDutyStore {
  constructor(private readonly db: Db) {}

  async addCase(record: PracticeCaseRecord): Promise<boolean> {
    const { proposalId } = record;
    return this.db.transaction(async (tx) => {
      // An erasure of these files waits for the lock, and then finds the case.
      const files =
        proposalId === null
          ? []
          : await tx
              .select({
                authorUserId: dealFiles.authorUserId,
                body: dealFiles.body,
                reply: dealFiles.reply,
              })
              .from(dealFiles)
              .where(and(eq(dealFiles.proposalId, proposalId), dealFiles.filed))
              .for('share');
      const kept = proposalId === null || files.filter(isKept).length === 2;
      const rows = await tx
        .insert(practiceCases)
        .values({
          ...record,
          ...(kept ? {} : WITHHELD),
          createdAt: new Date(record.createdAt),
          settledAt: record.settledAt === null ? null : new Date(record.settledAt),
        })
        .onConflictDoNothing()
        .returning({ caseId: practiceCases.caseId });
      return rows.length > 0;
    });
  }

  async listCases(): Promise<PracticeCaseRecord[]> {
    const rows = await this.db
      .select()
      .from(practiceCases)
      .orderBy(asc(practiceCases.createdAt), asc(practiceCases.caseId));
    return rows.map(mapCase);
  }

  async settleCase(caseId: string, answer: LedgerSide | 'unclear', at: string): Promise<boolean> {
    const rows = await this.db
      .update(practiceCases)
      .set({ answer, settledAt: new Date(at) })
      .where(and(eq(practiceCases.caseId, caseId), isNull(practiceCases.answer)))
      .returning({ caseId: practiceCases.caseId });
    return rows.length > 0;
  }

  async withholdCase(proposalId: string): Promise<void> {
    await this.db
      .update(practiceCases)
      .set(WITHHELD)
      .where(eq(practiceCases.proposalId, proposalId));
  }

  async ask(userId: string, caseIds: readonly string[], week: number, at: string): Promise<void> {
    if (caseIds.length === 0) return;
    const askedAt = new Date(at);
    await this.db
      .insert(practiceAnswers)
      .values(caseIds.map((caseId) => ({ userId, caseId, week, askedAt })))
      .onConflictDoNothing();
  }

  async askEntry(
    userId: string,
    caseIds: readonly string[],
    last: string | null,
    at: string,
  ): Promise<boolean> {
    const askedAt = new Date(at);
    return this.db.transaction(async (tx) => {
      // Two requests of one person come one after the other.
      await tx
        .select({ userId: users.userId })
        .from(users)
        .where(eq(users.userId, userId))
        .for('update');
      const [latest] = await tx
        .select({ askedAt: practiceAnswers.askedAt })
        .from(practiceAnswers)
        .where(and(eq(practiceAnswers.userId, userId), isNull(practiceAnswers.week)))
        .orderBy(desc(practiceAnswers.askedAt))
        .limit(1);
      if (isoOrNull(latest?.askedAt ?? null) !== last) return false;
      if (caseIds.length === 0) return true;
      await tx
        .insert(practiceAnswers)
        .values(caseIds.map((caseId) => ({ userId, caseId, week: null, askedAt })))
        .onConflictDoUpdate({
          target: [practiceAnswers.userId, practiceAnswers.caseId, practiceAnswers.week],
          set: { askedAt, choice: null, answeredAt: null },
        });
      return true;
    });
  }

  async answer(
    { userId, caseId, week }: Pick<PracticeAnswerRecord, 'userId' | 'caseId' | 'week'>,
    choice: LedgerSide,
    at: string,
  ): Promise<boolean> {
    const rows = await this.db
      .update(practiceAnswers)
      .set({ choice, answeredAt: new Date(at) })
      .where(
        and(
          eq(practiceAnswers.userId, userId),
          eq(practiceAnswers.caseId, caseId),
          week === null ? isNull(practiceAnswers.week) : eq(practiceAnswers.week, week),
          isNull(practiceAnswers.choice),
        ),
      )
      .returning({ caseId: practiceAnswers.caseId });
    return rows.length > 0;
  }

  async asked(userId: string): Promise<PracticeAnswerRecord[]> {
    const rows = await this.db
      .select()
      .from(practiceAnswers)
      .where(eq(practiceAnswers.userId, userId));
    return rows.map(mapAnswer);
  }

  async askedInWeek(week: number): Promise<PracticeAnswerRecord[]> {
    const rows = await this.db.select().from(practiceAnswers).where(eq(practiceAnswers.week, week));
    return rows.map(mapAnswer);
  }

  async answersTo(caseId: string): Promise<PracticeAnswerRecord[]> {
    const rows = await this.db
      .select()
      .from(practiceAnswers)
      .where(and(eq(practiceAnswers.caseId, caseId), isNotNull(practiceAnswers.choice)))
      .orderBy(asc(practiceAnswers.answeredAt), asc(practiceAnswers.userId));
    return rows.map(mapAnswer);
  }

  async saveOpinion(record: Omit<JurorOpinionRecord, 'cast'>): Promise<void> {
    const { reasons } = record;
    const updatedAt = new Date(record.updatedAt);
    await this.db
      .insert(jurorOpinions)
      .values({ ...record, updatedAt })
      .onConflictDoUpdate({
        target: OPINION_KEY,
        set: { reasons, updatedAt },
        setWhere: not(jurorOpinions.cast),
      });
  }

  async castOpinion(key: Omit<JurorOpinionRecord, 'cast' | 'reasons'>): Promise<void> {
    await this.db
      .insert(jurorOpinions)
      .values({ ...key, reasons: '', cast: true, updatedAt: new Date(key.updatedAt) })
      .onConflictDoUpdate({
        target: OPINION_KEY,
        set: { cast: true },
      });
  }

  async opinionsOn(proposalId: string): Promise<JurorOpinionRecord[]> {
    const rows = await this.db
      .select()
      .from(jurorOpinions)
      .where(eq(jurorOpinions.proposalId, proposalId));
    return rows.map(mapOpinion);
  }

  async opinionsBy(userId: string): Promise<JurorOpinionRecord[]> {
    const rows = await this.db.select().from(jurorOpinions).where(eq(jurorOpinions.userId, userId));
    return rows.map(mapOpinion);
  }

  async addDraws(proposalId: string, userIds: readonly string[]): Promise<void> {
    if (userIds.length === 0) return;
    const rows = userIds.map((userId) => ({ proposalId, userId }));
    await this.db.insert(jurorDraws).values(rows).onConflictDoNothing();
  }

  async drawsOf(userId: string): Promise<string[]> {
    const rows = await this.db
      .select({ proposalId: jurorDraws.proposalId })
      .from(jurorDraws)
      .where(eq(jurorDraws.userId, userId));
    return rows.map((row) => row.proposalId);
  }

  async eventsOf(userId: string): Promise<JurorEventRecord[]> {
    const rows = await this.db
      .select()
      .from(jurorEvents)
      .where(eq(jurorEvents.userId, userId))
      .orderBy(asc(jurorEvents.seq));
    return rows.map(mapEvent);
  }

  async eventsBetween(from: string, to: string): Promise<JurorEventRecord[]> {
    const rows = await this.db
      .select()
      .from(jurorEvents)
      .where(and(gte(jurorEvents.at, new Date(from)), lt(jurorEvents.at, new Date(to))));
    return rows.map(mapEvent);
  }

  async eventsOfWeek(week: number): Promise<JurorEventRecord[]> {
    const rows = await this.db.select().from(jurorEvents).where(eq(jurorEvents.week, week));
    return rows.map(mapEvent);
  }

  async waiting(kind: JurorEventKind): Promise<JurorEventRecord[]> {
    const last = this.db
      .selectDistinctOn([jurorEvents.userId])
      .from(jurorEvents)
      .orderBy(jurorEvents.userId, desc(jurorEvents.seq))
      .as('last');
    const rows = await this.db.select().from(last).where(eq(last.kind, kind)).orderBy(last.at);
    return rows.map(mapEvent);
  }

  /** The insert takes a share lock on the person's row, by its foreign key, so it and
   *  `DrizzleJurorStore.request` come one after the other. */
  async record(events: readonly JurorEventRecord[]): Promise<boolean> {
    try {
      await this.db.transaction(async (tx) => {
        await tx
          .insert(jurorEvents)
          .values(events.map((one) => ({ ...one, at: new Date(one.at) })));
        for (const { kind, userId, at } of events) {
          if (!ENDS_PLACE.has(kind)) continue;
          await tx
            .update(jurors)
            .set({ wanted: false, updatedAt: new Date(at) })
            .where(and(eq(jurors.userId, userId), jurors.wanted));
        }
      });
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  }

  async eraseUser(userId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.delete(practiceAnswers).where(eq(practiceAnswers.userId, userId));
      await tx.delete(jurorOpinions).where(eq(jurorOpinions.userId, userId));
      await tx.delete(jurorDraws).where(eq(jurorDraws.userId, userId));
      await tx.delete(jurorEvents).where(eq(jurorEvents.userId, userId));
      await tx.update(jurorEvents).set({ byUserId: null }).where(eq(jurorEvents.byUserId, userId));
    });
  }

  async clear(): Promise<void> {
    await this.db.delete(jurorEvents);
    await this.db.delete(jurorOpinions);
    await this.db.delete(jurorDraws);
    await this.db.delete(practiceAnswers);
    await this.db.delete(practiceCases);
  }
}
