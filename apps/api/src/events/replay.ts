// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Replay protection (WS-E.1.3b, SPEC §25.5 "forged attention events"). Two
// layers:
//   1. the FAST layer here — a single-use nonce set whose TTL is sized by the
//      caller to the acceptance window (10min online; the full 7 days for the
//      offline-sync path).  Keys carry a non-reversible account ref (never the
//      raw user id) and hold NO attention value, so even at the 7-day offline
//      TTL the set is only an opaque replayed-id memory, not an attention log;
//   2. the DURABLE backstop — the event store's event_id uniqueness, which
//      rejects a replayed event WHILE the row lives (it is retention-purged for
//      `none`/shortened users, which is exactly why layer 1 must span the window).
//
// A NONCE IS HELD BY ONE EVENT, AND SPENT ONCE THAT EVENT IS SAVED.  `claim` runs
// before the save and is one atomic step, so two requests that put different events
// under one nonce cannot both pass.  The holder may claim again until `spend`: a
// failed save leaves the nonce held, and the client's retry of the same event is
// accepted instead of being answered `replay` and dropped.  Two requests racing on
// the SAME event both hold it, and the event_id decides between them.

/** Minimum nonce TTL (the online window); the ingest path raises it to span the
 *  acceptance window so a replay is caught for the window's full duration. */
export const NONCE_TTL_MS = 10 * 60_000;

export interface ReplayNonceStore {
  /**
   * Hold `key` for `holder`. True ⇒ unseen, or already held by this holder and not
   * spent (proceed); false ⇒ replay. Entries expire after `ttlMs`.
   */
  claim(key: string, holder: string, ttlMs: number, now?: number): Promise<boolean>;
  /** Use `key` up: from now until `ttlMs` has passed, nobody can claim it. */
  spend(key: string, ttlMs: number, now?: number): Promise<void>;
  clear(): Promise<void>;
}

/** Single-process adapter (tests / dev). Prunes opportunistically. */
export class InMemoryReplayNonceStore implements ReplayNonceStore {
  readonly #entries = new Map<string, { holder: string | null; expiry: number }>();
  #operations = 0;

  async claim(
    key: string,
    holder: string,
    ttlMs: number,
    now: number = Date.now(),
  ): Promise<boolean> {
    this.#operations += 1;
    if (this.#operations % 1_000 === 0) this.#prune(now);
    const entry = this.#entries.get(key);
    if (entry !== undefined && entry.expiry > now && entry.holder !== holder) return false;
    this.#entries.set(key, { holder, expiry: now + ttlMs });
    return true;
  }

  async spend(key: string, ttlMs: number, now: number = Date.now()): Promise<void> {
    this.#entries.set(key, { holder: null, expiry: now + ttlMs });
  }

  #prune(now: number): void {
    for (const [key, { expiry }] of this.#entries) {
      if (expiry <= now) this.#entries.delete(key);
    }
  }

  async clear(): Promise<void> {
    this.#entries.clear();
  }
}
