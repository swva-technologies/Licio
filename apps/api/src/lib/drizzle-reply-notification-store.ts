// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Production Postgres adapter for the WS-T.6 reply-notification inbox, behind
// the same `ReplyNotificationStore` interface as the in-memory adapter: the
// inbox survives restarts/deploys and reads identically from every replica.
// Enqueue is idempotent per comment (unique index; a concurrent duplicate
// resolves to the existing row) and prunes the recipient's inbox to the newest
// N rows, so growth stays bounded without a sweep job.
import { randomUUID } from 'node:crypto';
import { type createDbClient, replyNotifications as replyNotificationsTable } from '@licio/db';
import { and, desc, eq, gt, inArray, isNotNull, isNull, lte, notInArray, sql } from 'drizzle-orm';
import {
  DELETED_ACTOR_HANDLE,
  REPLY_NOTIFICATIONS_PER_USER_CAP,
  type ReplyNotificationCreate,
  type ReplyNotificationStore,
  type StoredReplyNotification,
} from './reply-notifications.js';

type Db = ReturnType<typeof createDbClient>;

const iso = (d: Date): string => d.toISOString();

/** A reply still waiting for its push (the partial index's own condition). */
const WAITING = and(
  replyNotificationsTable.alertWanted,
  isNull(replyNotificationsTable.alertedAt),
  isNull(replyNotificationsTable.readAt),
);

export class DrizzleReplyNotificationStore implements ReplyNotificationStore {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  #toStored(row: typeof replyNotificationsTable.$inferSelect): StoredReplyNotification {
    return {
      notification_id: row.notificationId,
      recipient_user_id: row.recipientUserId,
      kind: 'reply',
      story_id: row.storyId,
      thread_id: row.threadId,
      comment_id: row.commentId,
      parent_comment_id: row.parentCommentId,
      actor_user_id: row.actorUserId,
      actor_handle: row.actorHandle,
      created_at: iso(row.createdAt),
      read_at: row.readAt ? iso(row.readAt) : null,
      alert_wanted: row.alertWanted,
      alerted_at: row.alertedAt ? iso(row.alertedAt) : null,
    };
  }

  async enqueue(input: ReplyNotificationCreate): Promise<StoredReplyNotification> {
    const inserted = await this.#db
      .insert(replyNotificationsTable)
      .values({
        notificationId: randomUUID(),
        recipientUserId: input.recipientUserId,
        storyId: input.storyId,
        threadId: input.threadId,
        commentId: input.commentId,
        parentCommentId: input.parentCommentId,
        actorUserId: input.actorUserId,
        actorHandle: input.actorHandle,
        createdAt: new Date(),
        alertWanted: true,
      })
      .onConflictDoNothing({ target: replyNotificationsTable.commentId })
      .returning();
    const row = inserted[0];
    if (!row) {
      // Idempotent re-enqueue: the comment already has its notification.
      const existing = await this.#db
        .select()
        .from(replyNotificationsTable)
        .where(eq(replyNotificationsTable.commentId, input.commentId))
        .limit(1);
      const found = existing[0];
      if (!found) throw new Error('reply notification vanished during idempotent enqueue');
      return this.#toStored(found);
    }
    // Bound the recipient's inbox to the newest N rows, and the one announced last.
    const keep = this.#db
      .select({ id: replyNotificationsTable.notificationId })
      .from(replyNotificationsTable)
      .where(eq(replyNotificationsTable.recipientUserId, input.recipientUserId))
      .orderBy(
        desc(replyNotificationsTable.createdAt),
        desc(replyNotificationsTable.notificationId),
      )
      .limit(REPLY_NOTIFICATIONS_PER_USER_CAP);
    const lastAlerted = this.#db
      .select({ id: replyNotificationsTable.notificationId })
      .from(replyNotificationsTable)
      .where(
        and(
          eq(replyNotificationsTable.recipientUserId, input.recipientUserId),
          isNotNull(replyNotificationsTable.alertedAt),
        ),
      )
      .orderBy(
        desc(replyNotificationsTable.alertedAt),
        desc(replyNotificationsTable.createdAt),
        desc(replyNotificationsTable.notificationId),
      )
      .limit(1);
    await this.#db
      .delete(replyNotificationsTable)
      .where(
        and(
          eq(replyNotificationsTable.recipientUserId, input.recipientUserId),
          notInArray(replyNotificationsTable.notificationId, keep),
          notInArray(replyNotificationsTable.notificationId, lastAlerted),
        ),
      );
    return this.#toStored(row);
  }

  async listForUser(userId: string, limit = 50): Promise<StoredReplyNotification[]> {
    const rows = await this.#db
      .select()
      .from(replyNotificationsTable)
      .where(eq(replyNotificationsTable.recipientUserId, userId))
      .orderBy(
        desc(replyNotificationsTable.createdAt),
        desc(replyNotificationsTable.notificationId),
      )
      .limit(limit);
    return rows.map((row) => this.#toStored(row));
  }

  async markRead(notificationId: string, userId: string): Promise<boolean> {
    // Owner-scoped; idempotent (an already-read notification keeps its stamp).
    const rows = await this.#db
      .update(replyNotificationsTable)
      .set({ readAt: sql`coalesce(${replyNotificationsTable.readAt}, now())` })
      .where(
        and(
          eq(replyNotificationsTable.notificationId, notificationId),
          eq(replyNotificationsTable.recipientUserId, userId),
        ),
      )
      .returning({ id: replyNotificationsTable.notificationId });
    return rows.length > 0;
  }

  async markAllRead(userId: string, until: Date): Promise<void> {
    await this.#db
      .update(replyNotificationsTable)
      .set({ readAt: sql`now()` })
      .where(
        and(
          eq(replyNotificationsTable.recipientUserId, userId),
          isNull(replyNotificationsTable.readAt),
          lte(replyNotificationsTable.createdAt, until),
        ),
      );
  }

  async claimAlert(
    userId: string,
    notificationIds: readonly string[],
    at: Date,
    notSince?: Date,
  ): Promise<boolean> {
    if (notificationIds.length === 0) return false;
    return this.#db.transaction(async (tx) => {
      // One claim per user at a time: two instances holding DIFFERENT waiting
      // replies would otherwise both find that no alert has gone out today.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`reply-alert:${userId}`}))`);
      if (notSince !== undefined) {
        const recent = await tx
          .select({ id: replyNotificationsTable.notificationId })
          .from(replyNotificationsTable)
          .where(
            and(
              eq(replyNotificationsTable.recipientUserId, userId),
              gt(replyNotificationsTable.alertedAt, notSince),
            ),
          )
          .limit(1);
        if (recent.length > 0) return false;
      }
      const claimed = await tx
        .update(replyNotificationsTable)
        .set({ alertedAt: at })
        .where(
          and(
            eq(replyNotificationsTable.recipientUserId, userId),
            inArray(replyNotificationsTable.notificationId, [...notificationIds]),
            WAITING,
          ),
        )
        .returning({ id: replyNotificationsTable.notificationId });
      return claimed.length > 0;
    });
  }

  async releaseAlert(userId: string, notificationIds: readonly string[], at: Date): Promise<void> {
    if (notificationIds.length === 0) return;
    await this.#db
      .update(replyNotificationsTable)
      .set({ alertedAt: null })
      .where(
        and(
          eq(replyNotificationsTable.recipientUserId, userId),
          inArray(replyNotificationsTable.notificationId, [...notificationIds]),
          eq(replyNotificationsTable.alertedAt, at),
        ),
      );
  }

  async dropAlert(userId: string, notificationIds: readonly string[]): Promise<void> {
    if (notificationIds.length === 0) return;
    await this.#db
      .update(replyNotificationsTable)
      .set({ alertWanted: false })
      .where(
        and(
          eq(replyNotificationsTable.recipientUserId, userId),
          inArray(replyNotificationsTable.notificationId, [...notificationIds]),
        ),
      );
  }

  async listAwaitingAlert(notSince: Date, limit: number): Promise<string[]> {
    const recentlyAlerted = this.#db
      .select({ id: replyNotificationsTable.recipientUserId })
      .from(replyNotificationsTable)
      .where(gt(replyNotificationsTable.alertedAt, notSince));
    const rows = await this.#db
      .selectDistinct({ id: replyNotificationsTable.recipientUserId })
      .from(replyNotificationsTable)
      .where(and(WAITING, notInArray(replyNotificationsTable.recipientUserId, recentlyAlerted)))
      .limit(limit);
    return rows.map((row) => row.id);
  }

  async purgeForUser(userId: string): Promise<void> {
    // Production hard deletion TOMBSTONES the users row, so the schema's FK
    // actions never fire — this explicit path is the real WS-D.2.4 purge.
    await this.#db
      .delete(replyNotificationsTable)
      .where(eq(replyNotificationsTable.recipientUserId, userId));
    await this.#db
      .update(replyNotificationsTable)
      .set({ actorUserId: null, actorHandle: DELETED_ACTOR_HANDLE })
      .where(eq(replyNotificationsTable.actorUserId, userId));
  }

  async reset(): Promise<void> {
    await this.#db.delete(replyNotificationsTable);
  }
}
