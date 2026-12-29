// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-T.6 in-app reply notifications behind the `ReplyNotificationStore`
// boundary: the in-memory adapter serves dev/tests, and the production boot
// swaps in the Drizzle adapter (lib/drizzle-reply-notification-store.ts) so a
// user's notification inbox survives restarts/deploys and reads identically
// from every replica.  Records carry ids + actor handle only: no comment body,
// no scores, no raw attention data, no financial fields.
import { randomUUID } from 'node:crypto';
import { type ReplyNotification, replyNotificationSchema } from '@licio/shared';

export interface ReplyNotificationCreate {
  recipientUserId: string;
  storyId: string;
  threadId: string;
  commentId: string;
  parentCommentId: string;
  /** The replying account — kept so its deletion can anonymize rows it left
   *  in OTHER users' inboxes (null when the author is already erased). */
  actorUserId: string | null;
  actorHandle: string;
}

export interface StoredReplyNotification extends ReplyNotification {
  recipient_user_id: string;
  actor_user_id: string | null;
  /** Whether a push may still announce this reply. */
  alert_wanted: boolean;
  /** When a push announced it; null while it waits. */
  alerted_at: string | null;
}

/** Whether a reply is still waiting for its push. */
export function awaitsAlert(item: StoredReplyNotification): boolean {
  return item.alert_wanted && item.alerted_at === null && item.read_at === null;
}

/** Per-recipient inbox bound: enqueue prunes rows beyond the newest N, so the
 *  inbox stays bounded without a dedicated sweep job.  The one reply that was
 *  announced last is kept as well, because it says when the next digest is due. */
export const REPLY_NOTIFICATIONS_PER_USER_CAP = 200;

/** The house convention for an erased author (matches the comment-projection
 *  fallback when a contribution's author has been anonymized). */
export const DELETED_ACTOR_HANDLE = 'deleted-user';

export interface ReplyNotificationStore {
  /** Idempotent per comment: a re-enqueue returns the existing notification. */
  enqueue(input: ReplyNotificationCreate): Promise<StoredReplyNotification>;
  /** Newest first.  Rows carry account ids: project before they leave the server. */
  listForUser(userId: string, limit?: number): Promise<StoredReplyNotification[]>;
  /** Mark read (owner-scoped); true when the notification belongs to the user. */
  markRead(notificationId: string, userId: string): Promise<boolean>;
  /** Mark everything that arrived up to `until` read. */
  markAllRead(userId: string, until: Date): Promise<void>;
  /**
   * Take these waiting replies for one push.  Of two callers one gets them, and
   * with `notSince` nobody does if the user was alerted after that moment.
   * False means there is nothing to send.
   */
  claimAlert(
    userId: string,
    notificationIds: readonly string[],
    at: Date,
    notSince?: Date,
  ): Promise<boolean>;
  /** Undo the claim made at `at` for these replies: its push reached no device. */
  releaseAlert(userId: string, notificationIds: readonly string[], at: Date): Promise<void>;
  /** No push will announce these; they stay in the inbox. */
  dropAlert(userId: string, notificationIds: readonly string[]): Promise<void>;
  /** Users with a reply waiting, in the order of their ids, from the one after `after`. */
  listAwaitingAlert(limit: number, after?: string): Promise<string[]>;
  /** Hard-deletion purge (WS-D.2.4).  Production TOMBSTONES the users row, so
   *  the FK actions never fire — this is the explicit path: DELETE the user's
   *  own inbox rows, and ANONYMIZE rows in other inboxes where the user was
   *  the actor (actor id nulled, handle replaced) so the erased handle stops
   *  appearing anywhere. */
  purgeForUser(userId: string): Promise<void>;
  reset(): Promise<void>;
}

/** The public projection (schema-validated on every egress). */
export function toPublicNotification(item: StoredReplyNotification): ReplyNotification {
  return replyNotificationSchema.parse({
    notification_id: item.notification_id,
    kind: item.kind,
    story_id: item.story_id,
    thread_id: item.thread_id,
    comment_id: item.comment_id,
    parent_comment_id: item.parent_comment_id,
    actor_handle: item.actor_handle,
    created_at: item.created_at,
    read_at: item.read_at,
  });
}

export class InMemoryReplyNotificationStore implements ReplyNotificationStore {
  readonly #items = new Map<string, StoredReplyNotification>();
  readonly #byComment = new Map<string, string>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  async enqueue(input: ReplyNotificationCreate): Promise<StoredReplyNotification> {
    const existingId = this.#byComment.get(input.commentId);
    if (existingId) {
      return { ...(this.#items.get(existingId) as StoredReplyNotification) };
    }
    const item: StoredReplyNotification = {
      notification_id: randomUUID(),
      recipient_user_id: input.recipientUserId,
      kind: 'reply',
      story_id: input.storyId,
      thread_id: input.threadId,
      comment_id: input.commentId,
      parent_comment_id: input.parentCommentId,
      actor_user_id: input.actorUserId,
      actor_handle: input.actorHandle,
      created_at: new Date(this.#now()).toISOString(),
      read_at: null,
      alert_wanted: true,
      alerted_at: null,
    };
    this.#items.set(item.notification_id, item);
    this.#byComment.set(item.comment_id, item.notification_id);
    // Bound the recipient's inbox to the newest N.
    const forUser = [...this.#items.values()]
      .filter((row) => row.recipient_user_id === input.recipientUserId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    const lastAlert = forUser.reduce<string | null>(
      (last, row) => ((row.alerted_at ?? '') > (last ?? '') ? row.alerted_at : last),
      null,
    );
    const keep = forUser.find((row) => lastAlert !== null && row.alerted_at === lastAlert);
    for (const stale of forUser.slice(REPLY_NOTIFICATIONS_PER_USER_CAP)) {
      if (stale === keep) continue;
      this.#items.delete(stale.notification_id);
      this.#byComment.delete(stale.comment_id);
    }
    return { ...item };
  }

  async listForUser(userId: string, limit = 50): Promise<StoredReplyNotification[]> {
    return [...this.#items.values()]
      .filter((item) => item.recipient_user_id === userId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, limit)
      .map((item) => ({ ...item }));
  }

  #ofUser(userId: string): StoredReplyNotification[] {
    return [...this.#items.values()].filter((item) => item.recipient_user_id === userId);
  }

  #alertedSince(userId: string, since: Date): boolean {
    const after = since.toISOString();
    return this.#ofUser(userId).some((item) => item.alerted_at !== null && item.alerted_at > after);
  }

  async markAllRead(userId: string, until: Date): Promise<void> {
    const readAt = new Date(this.#now()).toISOString();
    for (const item of this.#ofUser(userId)) {
      if (item.read_at === null && item.created_at <= until.toISOString()) item.read_at = readAt;
    }
  }

  async claimAlert(
    userId: string,
    notificationIds: readonly string[],
    at: Date,
    notSince?: Date,
  ): Promise<boolean> {
    if (notSince !== undefined && this.#alertedSince(userId, notSince)) return false;
    const waiting = this.#ofUser(userId).filter(
      (item) => awaitsAlert(item) && notificationIds.includes(item.notification_id),
    );
    for (const item of waiting) item.alerted_at = at.toISOString();
    return waiting.length > 0;
  }

  async releaseAlert(userId: string, notificationIds: readonly string[], at: Date): Promise<void> {
    for (const item of this.#ofUser(userId)) {
      if (item.alerted_at === at.toISOString() && notificationIds.includes(item.notification_id))
        item.alerted_at = null;
    }
  }

  async dropAlert(userId: string, notificationIds: readonly string[]): Promise<void> {
    for (const item of this.#ofUser(userId)) {
      if (notificationIds.includes(item.notification_id)) item.alert_wanted = false;
    }
  }

  async listAwaitingAlert(limit: number, after = ''): Promise<string[]> {
    const users = new Set(
      [...this.#items.values()].filter(awaitsAlert).map((item) => item.recipient_user_id),
    );
    return [...users]
      .filter((id) => id > after)
      .sort()
      .slice(0, limit);
  }

  async markRead(notificationId: string, userId: string): Promise<boolean> {
    const item = this.#items.get(notificationId);
    if (!item || item.recipient_user_id !== userId) return false;
    if (item.read_at === null) item.read_at = new Date(this.#now()).toISOString();
    return true;
  }

  async purgeForUser(userId: string): Promise<void> {
    for (const item of [...this.#items.values()]) {
      if (item.recipient_user_id === userId) {
        this.#items.delete(item.notification_id);
        this.#byComment.delete(item.comment_id);
      } else if (item.actor_user_id === userId) {
        item.actor_user_id = null;
        item.actor_handle = DELETED_ACTOR_HANDLE;
      }
    }
  }

  async reset(): Promise<void> {
    this.#items.clear();
    this.#byComment.clear();
  }
}

let store: ReplyNotificationStore = new InMemoryReplyNotificationStore();

/** Bind the durable adapter (production boot) or a fresh in-memory one (tests). */
export function setReplyNotificationStore(next: ReplyNotificationStore): void {
  store = next;
}

/** The module facade every route/consumer calls — reads THROUGH the bound store. */
export const replyNotifications: ReplyNotificationStore = {
  enqueue: (input) => store.enqueue(input),
  listForUser: (userId, limit) => store.listForUser(userId, limit),
  markRead: (notificationId, userId) => store.markRead(notificationId, userId),
  markAllRead: (userId, until) => store.markAllRead(userId, until),
  claimAlert: (userId, ids, at, notSince) => store.claimAlert(userId, ids, at, notSince),
  releaseAlert: (userId, ids, at) => store.releaseAlert(userId, ids, at),
  dropAlert: (userId, ids) => store.dropAlert(userId, ids),
  listAwaitingAlert: (limit, after) => store.listAwaitingAlert(limit, after),
  purgeForUser: (userId) => store.purgeForUser(userId),
  reset: () => store.reset(),
};
