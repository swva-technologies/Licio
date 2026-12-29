// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-M treasury-and-governance store interfaces + in-memory adapters (the
// house pattern): interfaces + in-memory adapters here; the gated Postgres
// adapters with the SAME surface live in `drizzle-treasury-stores.ts`.  Every
// async method is a Promise so the Postgres drop-in is transparent.  All
// timestamps are ISO strings; monetary amounts are minor-unit decimal STRINGS
// (never floats — compared with @licio/governance exact decimal math).
//
// Isolation note (WS-D.3.2): these stores are the ONLY code that touches the
// WS-M tables of the knomosis bounded context — no method joins, embeds, or
// returns any ranking/attention value, and none accepts one.
//
// Concurrency invariants mirrored from migration 0082 (the in-memory adapters
// EMULATE the database's unique indexes so tests exercise identical semantics):
//  - one payment intent per (user, room, idempotency key);
//  - one asked-for voter per (room, member), one row per (room, account);
//  - one asked-for juror per (deployment, person), one row per account there;
//  - one treasury per room; globally unique treasury addresses;
//  - one charter version number per room.

import { PAYMENT_INTENT_TIMED_STATES } from '@licio/governance';
import type {
  CharterSections,
  LedgerSide,
  PauseFlags,
  PaymentIntentState,
  PaymentTargetType,
  ProposalChallengeState,
  ProposalChallengeType,
  ReconciliationSnapshotResult,
} from '@licio/shared';
import { LEDGER_SIDES, PAYMENT_INTENT_RESTING_STATES } from '@licio/shared';
import type { GovernanceAuditStore, GovernanceProposalStore } from '../knomosis/stores.js';
import { type InMemoryRollback, mapRollback } from '../lib/in-memory-rollback.js';

const clone = <T>(value: T): T => structuredClone(value);

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

export interface GovernanceProfileRecord {
  roomId: string;
  lawPackId: string | null;
  charterVersionId: string | null;
  treasuryId: string | null;
  quorumPolicyRef: Record<string, unknown> | null;
  thresholdPolicyRef: Record<string, unknown> | null;
  timelockPolicyRef: Record<string, unknown> | null;
  freezeState: 'active' | 'frozen';
  freezeReason: string | null;
  pauseFlags: PauseFlags;
  updatedAt: string;
}

export interface CharterVersionRecord {
  charterVersionId: string;
  roomId: string;
  version: number;
  sections: CharterSections;
  /** 0x-prefixed SHA-256 over the canonical sections. */
  contentHash: string;
  createdByUserId: string | null;
  createdAt: string;
}

export interface TreasuryRecord {
  treasuryId: string;
  roomId: string;
  deploymentId: string;
  /** The room's number on the ledger; its treasury is the account above it. */
  ledgerRoom: string;
  acceptedAssets: string[];
  /** asset → minor-unit string; from the LAST RECONCILED snapshot only. */
  balanceSnapshot: Record<string, string> | null;
  balancesReconciledAt: string | null;
  depositLimits: {
    perUserPerPeriod: string;
    perRoomPerPeriod: string;
    perDepositMax: string;
    periodSeconds: number;
  };
  freezeState: 'active' | 'frozen';
  freezeReason: string | null;
  /** True when the freeze is the CASCADE of a room-scope freeze — the
   *  structural marker a room unfreeze keys on (free-form reason text can
   *  coincide across independent holds, PR #144 W10). */
  freezeCascade: boolean;
  pauseFlags: PauseFlags;
  reconciliationState: 'synced' | 'pending' | 'divergent';
  createdAt: string;
}

export interface PaymentIntentRecord {
  paymentIntentId: string;
  /** The member who pays; null once their account is erased. */
  userId: string | null;
  roomId: string;
  treasuryId: string;
  targetType: PaymentTargetType;
  targetId: string;
  asset: string;
  amount: string;
  jurisdictionState: 'allowed' | 'restricted' | 'blocked';
  complianceState: 'pending' | 'cleared' | 'flagged' | 'blocked';
  executionState: PaymentIntentState;
  retryCount: number;
  quoteRef: Record<string, unknown> | null;
  actionRecordId: string | null;
  receiptId: string | null;
  idempotencyKey: string;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

/** Every intent starts with an owner. */
export type NewPaymentIntent = PaymentIntentRecord & { userId: string };

export interface ActionBudgetRecord {
  budgetId: string;
  roomId: string;
  /** `user:<uuid>` or `workflow:<name>`. */
  actorKey: string;
  availableUnits: number;
  lastRefillAt: string;
  rateLimitState: Record<string, unknown> | null;
  updatedAt: string;
}

/** A member who asked to vote on the ledger, by the account they vote with. */
export interface RoomVoterRecord {
  voterId: string;
  roomId: string;
  /** Null once the account is erased. */
  userId: string | null;
  walletAccountId: string | null;
  /** The wallet's account on the ledger. */
  actorId: string;
  /** Does the member ask to be a voter? */
  wanted: boolean;
  /** Is the account one, by the ledger's last word? */
  member: boolean;
  updatedAt: string;
}

export interface ChallengeRecord {
  challengeId: string;
  proposalId: string;
  challengerUserId: string | null;
  challengeType: ProposalChallengeType;
  description: string;
  evidenceRefs: string[];
  state: ProposalChallengeState;
  resolutionNote: string | null;
  resolvedByUserId: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface SnapshotRecord {
  snapshotId: string;
  treasuryId: string;
  asset: string;
  productLedgerBalance: string;
  receiptsBalance: string;
  onchainObservedBalance: string;
  gap: string;
  explanation: Record<string, unknown> | null;
  result: ReconciliationSnapshotResult;
  observedAt: string;
}

export interface AttestationRecord {
  roomId: string;
  item: 'safety_override_acknowledged' | 'external_audit_passed';
  attestedByUserId: string | null;
  note: string;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Store interfaces
// ---------------------------------------------------------------------------

export interface GovernanceProfileStore {
  get(roomId: string): Promise<GovernanceProfileRecord | null>;
  upsert(record: GovernanceProfileRecord): Promise<GovernanceProfileRecord>;
  /** COLUMN-scoped charter-pointer update: a whole-record upsert built from a
   *  stale read could clobber a freeze written in between (PR #144 W7). */
  setCharterPointer(roomId: string, charterVersionId: string, updatedAt: string): Promise<boolean>;
  /** COLUMN-scoped freeze fields — the whole-record upsert wrote back stale
   *  pause flags / pack refs read before the freeze decision (sweep). */
  setProfileFreeze(
    roomId: string,
    state: 'active' | 'frozen',
    reason: string | null,
    updatedAt: string,
  ): Promise<boolean>;
  /** COLUMN-scoped treasury pointer (same stale-clobber hazard). */
  setTreasuryPointer(roomId: string, treasuryId: string, updatedAt: string): Promise<boolean>;
  /** COLUMN-scoped pause flags — a whole-record write from a stale read could
   *  silently unfreeze a room mid-emergency (PR #144 W9). */
  setProfilePauseFlags(roomId: string, flags: PauseFlags, updatedAt: string): Promise<boolean>;
  /** COLUMN-scoped law-pack adoption refs (same stale-clobber hazard). */
  setLawPackRefs(
    roomId: string,
    refs: {
      lawPackId: string;
      quorumPolicyRef: Record<string, unknown>;
      thresholdPolicyRef: Record<string, unknown>;
      timelockPolicyRef: Record<string, unknown>;
    },
    updatedAt: string,
  ): Promise<boolean>;
  /** Every governed room (the scheduler's sweep population). */
  listAll(): Promise<GovernanceProfileRecord[]>;
  clear(): Promise<void>;
}

export interface CharterStore {
  latestByRoom(roomId: string): Promise<CharterVersionRecord | null>;
  getById(charterVersionId: string): Promise<CharterVersionRecord | null>;
  /** Returns null on a (room, version) collision — the caller retries with a
   *  re-read version number (mirrors the unique index). */
  insert(record: CharterVersionRecord): Promise<CharterVersionRecord | null>;
  listByRoom(roomId: string): Promise<CharterVersionRecord[]>;
  clear(): Promise<void>;
}

/** The stores a room's rules and its record of them change in, in one unit. */
export interface TreasuryUnit {
  profiles: GovernanceProfileStore;
  charters: CharterStore;
  proposals: GovernanceProposalStore;
  challenges: ChallengeStore;
  budgets: ActionBudgetStore;
  governanceAudit: GovernanceAuditStore;
}
export type TreasuryTransact = <T>(work: (unit: TreasuryUnit) => Promise<T>) => Promise<T>;

export interface TreasuryStore {
  getById(treasuryId: string): Promise<TreasuryRecord | null>;
  getByRoom(roomId: string): Promise<TreasuryRecord | null>;
  /** Returns null when the room already has a treasury OR the address is
   *  taken (mirrors both unique indexes). */
  insert(record: TreasuryRecord): Promise<TreasuryRecord | null>;
  /** Column-scoped updates (never whole-record clobbering).  `cascaded`
   *  marks a room-freeze cascade — the flag a room unfreeze clears by. */
  setFreeze(
    treasuryId: string,
    state: 'active' | 'frozen',
    reason: string | null,
    cascaded: boolean,
  ): Promise<boolean>;
  setPauseFlags(treasuryId: string, flags: PauseFlags): Promise<boolean>;
  /** A null snapshot PRESERVES the last-reconciled balances (a divergent or
   *  pending tick must never blank the dashboard's last-reconciled view). */
  setReconciliation(
    treasuryId: string,
    state: TreasuryRecord['reconciliationState'],
    balanceSnapshot: Record<string, string> | null,
    reconciledAt: string | null,
  ): Promise<boolean>;
  /** The treasury whose money a ledger room holds. */
  getByLedgerRoom(deploymentId: string, ledgerRoom: string): Promise<TreasuryRecord | null>;
  listAll(): Promise<TreasuryRecord[]>;
  clear(): Promise<void>;
}

export interface PaymentIntentStore {
  getById(paymentIntentId: string): Promise<PaymentIntentRecord | null>;
  findByIdempotencyKey(
    userId: string,
    roomId: string,
    idempotencyKey: string,
  ): Promise<PaymentIntentRecord | null>;
  /** The intent (if any) already bound to a WS-L action record — one action
   *  settles exactly one intent, or a single transfer would double-count. */
  findByActionRecordId(actionRecordId: string): Promise<PaymentIntentRecord | null>;
  /** Returns the EXISTING intent on an idempotency-key collision (WS-M.3.1c:
   *  the key row and the intent are one write — the unique index is the record). */
  insert(record: NewPaymentIntent): Promise<PaymentIntentRecord>;
  /** Remove a just-created intent that its OWN create call aborted atomically
   *  (the post-insert allowance race, WS-M.3.1a): it has no audit, no action, and
   *  no downstream reference, and abandoning it instead would leave a terminal
   *  row holding the idempotency key — so a retry would replay a dead intent that
   *  can never preflight/quote/submit.  Deleting frees the key so the retry mints
   *  a fresh attempt.  NOT a general lifecycle delete: only the create's own
   *  atomic rollback calls it. */
  deleteById(paymentIntentId: string): Promise<boolean>;
  /** CONDITIONAL rollback delete: remove the row ONLY if it is still the untouched
   *  insert (`created` with no bound action).  The create-overshoot rollback uses
   *  this so it cannot yank a row a concurrent idempotent replay already observed
   *  and ADVANCED (e.g. preflighted) — that would leave the replay client with a
   *  404/dangling id.  Returns false when the row changed (it now belongs to the
   *  request that advanced it, and stays). */
  deleteIfUntouched(paymentIntentId: string): Promise<boolean>;
  /** CAS state transition — the ONLY writer of executionState (WS-M.3.1b).
   *  Returns the updated record, or null when the stored state ≠ `from`. */
  transition(
    paymentIntentId: string,
    from: PaymentIntentState,
    to: PaymentIntentState,
    patch: Partial<
      Pick<
        PaymentIntentRecord,
        | 'jurisdictionState'
        | 'complianceState'
        | 'retryCount'
        | 'quoteRef'
        | 'actionRecordId'
        | 'receiptId'
        | 'expiresAt'
      >
    >,
    updatedAt: string,
  ): Promise<PaymentIntentRecord | null>;
  listByRoom(roomId: string, limit: number): Promise<PaymentIntentRecord[]>;
  /** Keyset page over a treasury's FULL intent history (paymentIntentId
   *  ascending) — reconciliation and the accounting export walk every page,
   *  never a fixed newest-N slice that silently drops older rows. */
  listByTreasuryPage(
    treasuryId: string,
    afterId: string | null,
    limit: number,
  ): Promise<PaymentIntentRecord[]>;
  /** Deposit-class intents CREATED in the rolling period for a room — the
   *  complete allowance basis (WS-M.2.2a), bounded by the period itself. */
  listDepositsInPeriod(roomId: string, sinceIso: string): Promise<PaymentIntentRecord[]>;
  /** IN-FLIGHT intents owned by a user (nothing terminal) — the wallet-unlink
   *  obligations check (W12). */
  listActiveByUser(userId: string, limit: number): Promise<PaymentIntentRecord[]>;
  /** Data-rights scrub (W12): null the OWNER on every intent of a deleted
   *  user — the tombstoned users row never fires the FK's SET NULL. */
  anonymizeUser(userId: string): Promise<number>;
  /** Timed-out pre-submission intents for the expiry sweep (WS-M.3.1b) —
   *  keyset-paged (paymentIntentId ascending) so a page of un-abandonable signed
   *  orphans can never starve later expirable rows sitting BEHIND them. */
  listExpired(
    nowIso: string,
    limit: number,
    afterId?: string | null,
  ): Promise<PaymentIntentRecord[]>;
  /** Post-submission intents to reconcile against their action records —
   *  keyset-paged (paymentIntentId ascending) so a stuck first slice can
   *  never starve later reconcilable rows. */
  listByStates(
    states: readonly PaymentIntentState[],
    limit: number,
    afterId?: string | null,
  ): Promise<PaymentIntentRecord[]>;
  /** Intents in one COMPLIANCE state (the WS-N.2.2c fraud-queue read). */
  listByComplianceState(
    state: PaymentIntentRecord['complianceState'],
    limit: number,
  ): Promise<PaymentIntentRecord[]>;
  /** CAS on the ORTHOGONAL compliance column (WS-N.2.2c release/reject:
   *  flagged → cleared/blocked) — never touches executionState.  Returns
   *  null when the stored compliance state ≠ `from`. */
  updateComplianceState(
    paymentIntentId: string,
    from: PaymentIntentRecord['complianceState'],
    to: PaymentIntentRecord['complianceState'],
    updatedAt: string,
  ): Promise<PaymentIntentRecord | null>;
  clear(): Promise<void>;
}

export interface ActionBudgetStore {
  get(roomId: string, actorKey: string): Promise<ActionBudgetRecord | null>;
  /** Optimistic write guarded by `expectedUpdatedAt` (null ⇒ insert-only).
   *  Returns null on a concurrent modification — the caller re-reads. */
  put(
    record: ActionBudgetRecord,
    expectedUpdatedAt: string | null,
  ): Promise<ActionBudgetRecord | null>;
  clear(): Promise<void>;
}

/** What one side of a held grant writes for the jurors. */
export interface DealFileRecord {
  proposalId: string;
  side: LedgerSide;
  /** Null once the account is erased, and the text empty. */
  authorUserId: string | null;
  body: string;
  /** What the side's offer on the ledger names. */
  fileHash: string;
  /** Shortened by a machine for the jurors. */
  summary: string | null;
  /** Has the offer been made?  The file is fixed from then on. */
  filed: boolean;
  /** One short answer to the other side's file, before the jurors are drawn. */
  reply: string | null;
  /** Who wrote the reply: the side's account can have changed hands since the file.
   *  Null once that person's account is erased, and the reply empty. */
  replyAuthorUserId: string | null;
  /** What the side offered, in minor units, once a jury was drawn. */
  offer: string | null;
  /** Did the jurors pick that offer in the end?  Null until a jury has decided. */
  picked: boolean | null;
  updatedAt: string;
}
/** What a side writes; the rest comes later. */
export type DealFileText = Pick<
  DealFileRecord,
  'proposalId' | 'side' | 'authorUserId' | 'body' | 'fileHash' | 'updatedAt'
>;

/** The versions of a side's file that are kept until its offer names one. */
export const DEAL_FILE_VERSIONS = 8;

/** An offer may be on its way to the ledger while its side writes on, so a new
 *  text does not replace the one before it: the offer decides which one stays. */
export interface DealFileStore {
  /** Write a side's file; null once the offer is made. */
  save(record: DealFileText): Promise<DealFileRecord | null>;
  /** One file for each side: the one its offer named, else the newest. */
  list(proposalId: string): Promise<DealFileRecord[]>;
  /** The ledger has the offer that names this file, so the side's others go;
   *  false if there is no such file. */
  markFiled(proposalId: string, side: LedgerSide, fileHash: string): Promise<boolean>;
  /** Keep the offer that named a side's file, and the file in short. */
  setSummary(proposalId: string, side: LedgerSide, summary: string, offer: string): Promise<void>;
  /** Write a side's one reply; false when it has one, or no file. */
  setReply(
    proposalId: string,
    side: LedgerSide,
    reply: string,
    authorUserId: string,
  ): Promise<boolean>;
  /** Keep whose offer the jurors picked; an appeal can change it. */
  setPicked(proposalId: string, winner: LedgerSide): Promise<void>;
  /** The files with something in them that this account wrote. */
  listByAuthor(userId: string): Promise<DealFileRecord[]>;
  /** Erase the text of everything this account wrote, and nobody else's. */
  eraseAuthor(userId: string): Promise<number>;
  clear(): Promise<void>;
}

/** Somebody who asked to be a juror. */
export interface JurorRecord {
  jurorId: string;
  deploymentId: string;
  /** Null once the account is erased. */
  userId: string | null;
  walletAccountId: string | null;
  /** The wallet's account on the ledger. */
  actorId: string;
  /** Does the person ask to be a juror? */
  wanted: boolean;
  /** The place in the pool the registrar asked for; the ledger knows whose it is. */
  place: string | null;
  /** The open cases this juror was told of. */
  toldOf: string[];
  updatedAt: string;
}

export interface JurorStore {
  /** Ask for a place.  Null when the account is asked for by somebody else, this
   *  person is a juror with another wallet, or their place was ended for good: that
   *  is looked at in the same step, so a request on its way undoes no decision. */
  request(record: JurorRecord): Promise<JurorRecord | null>;
  /** The person's rows: the one that is asked for first, then those that are
   *  ending, whose accounts may still have cases to decide. */
  listByUser(deploymentId: string, userId: string): Promise<JurorRecord[]>;
  listAll(deploymentId: string): Promise<JurorRecord[]>;
  /** Take the person's wish back. */
  withdraw(deploymentId: string, userId: string, updatedAt: string): Promise<void>;
  /** The same everywhere, and forget whose the accounts are (erasure). */
  withdrawUser(userId: string, updatedAt: string): Promise<number>;
  /** Take a place for a row that is still wanted and has the place `from`; false
   *  when somebody left, or another sweep was first. */
  claimPlace(
    jurorId: string,
    from: string | null,
    place: string,
    updatedAt: string,
  ): Promise<boolean>;
  setToldOf(jurorId: string, cases: string[]): Promise<void>;
  /** Remove a row that nobody asks for any more. */
  delete(jurorId: string): Promise<void>;
  clear(): Promise<void>;
}

export interface RoomVoterStore {
  /** Ask for the role.  Null when the account is asked for by another member, or
   *  this member already votes with another wallet. */
  request(record: RoomVoterRecord): Promise<RoomVoterRecord | null>;
  /** The member's row: the one that is asked for, else one that is ending. */
  getByUser(roomId: string, userId: string): Promise<RoomVoterRecord | null>;
  listAll(): Promise<RoomVoterRecord[]>;
  /** Take the member's wish back. */
  withdraw(roomId: string, userId: string, updatedAt: string): Promise<void>;
  /** The same in every room, and forget whose the accounts are (erasure). */
  withdrawUser(userId: string): Promise<number>;
  /** What the ledger said about an account's role. */
  setMember(roomId: string, actorId: string, member: boolean, updatedAt: string): Promise<void>;
  /** Remove a row that is neither asked for nor on the ledger. */
  deleteSettled(voterId: string): Promise<void>;
  clear(): Promise<void>;
}

export interface ChallengeStore {
  getById(challengeId: string): Promise<ChallengeRecord | null>;
  insert(record: ChallengeRecord): Promise<ChallengeRecord>;
  /** CAS state transition per the pure challenge table. */
  transition(
    challengeId: string,
    from: ProposalChallengeState,
    to: ProposalChallengeState,
    resolution: { note: string | null; resolvedByUserId: string | null; resolvedAt: string },
  ): Promise<ChallengeRecord | null>;
  listByProposal(proposalId: string): Promise<ChallengeRecord[]>;
  clear(): Promise<void>;
}

export interface SnapshotStore {
  append(record: SnapshotRecord): Promise<SnapshotRecord>;
  latestByTreasuryAsset(treasuryId: string, asset: string): Promise<SnapshotRecord | null>;
  listByTreasury(treasuryId: string, limit: number): Promise<SnapshotRecord[]>;
  clear(): Promise<void>;
}

export interface AttestationStore {
  get(roomId: string, item: AttestationRecord['item']): Promise<AttestationRecord | null>;
  upsert(record: AttestationRecord): Promise<AttestationRecord>;
  clear(): Promise<void>;
}

// ---------------------------------------------------------------------------
// In-memory adapters
// ---------------------------------------------------------------------------

export class InMemoryGovernanceProfileStore implements GovernanceProfileStore, InMemoryRollback {
  readonly #rows = new Map<string, GovernanceProfileRecord>();

  /** Copies the rows: this store edits them in place. */
  beginRollback(): () => void {
    const saved = clone(this.#rows);
    return () => {
      this.#rows.clear();
      for (const [key, row] of saved) this.#rows.set(key, row);
    };
  }

  async get(roomId: string): Promise<GovernanceProfileRecord | null> {
    const row = this.#rows.get(roomId);
    return row ? clone(row) : null;
  }

  async upsert(record: GovernanceProfileRecord): Promise<GovernanceProfileRecord> {
    this.#rows.set(record.roomId, clone(record));
    return clone(record);
  }

  async setCharterPointer(
    roomId: string,
    charterVersionId: string,
    updatedAt: string,
  ): Promise<boolean> {
    const row = this.#rows.get(roomId);
    if (row === undefined) return false;
    row.charterVersionId = charterVersionId;
    row.updatedAt = updatedAt;
    return true;
  }

  async setProfileFreeze(
    roomId: string,
    state: 'active' | 'frozen',
    reason: string | null,
    updatedAt: string,
  ): Promise<boolean> {
    const row = this.#rows.get(roomId);
    if (row === undefined) return false;
    row.freezeState = state;
    row.freezeReason = reason;
    row.updatedAt = updatedAt;
    return true;
  }

  async setTreasuryPointer(
    roomId: string,
    treasuryId: string,
    updatedAt: string,
  ): Promise<boolean> {
    const row = this.#rows.get(roomId);
    if (row === undefined) return false;
    row.treasuryId = treasuryId;
    row.updatedAt = updatedAt;
    return true;
  }

  async setProfilePauseFlags(
    roomId: string,
    flags: PauseFlags,
    updatedAt: string,
  ): Promise<boolean> {
    const row = this.#rows.get(roomId);
    if (row === undefined) return false;
    row.pauseFlags = clone(flags);
    row.updatedAt = updatedAt;
    return true;
  }

  async setLawPackRefs(
    roomId: string,
    refs: {
      lawPackId: string;
      quorumPolicyRef: Record<string, unknown>;
      thresholdPolicyRef: Record<string, unknown>;
      timelockPolicyRef: Record<string, unknown>;
    },
    updatedAt: string,
  ): Promise<boolean> {
    const row = this.#rows.get(roomId);
    if (row === undefined) return false;
    row.lawPackId = refs.lawPackId;
    row.quorumPolicyRef = clone(refs.quorumPolicyRef);
    row.thresholdPolicyRef = clone(refs.thresholdPolicyRef);
    row.timelockPolicyRef = clone(refs.timelockPolicyRef);
    row.updatedAt = updatedAt;
    return true;
  }

  async listAll(): Promise<GovernanceProfileRecord[]> {
    return [...this.#rows.values()].map(clone);
  }

  async clear(): Promise<void> {
    this.#rows.clear();
  }
}

export class InMemoryCharterStore implements CharterStore, InMemoryRollback {
  readonly #rows: CharterVersionRecord[] = [];

  beginRollback(): () => void {
    const { length } = this.#rows;
    return () => {
      this.#rows.length = length;
    };
  }

  async latestByRoom(roomId: string): Promise<CharterVersionRecord | null> {
    const versions = this.#rows.filter((r) => r.roomId === roomId);
    if (versions.length === 0) return null;
    const latest = versions.reduce((a, b) => (b.version > a.version ? b : a));
    return clone(latest);
  }

  async getById(charterVersionId: string): Promise<CharterVersionRecord | null> {
    const row = this.#rows.find((r) => r.charterVersionId === charterVersionId);
    return row ? clone(row) : null;
  }

  async insert(record: CharterVersionRecord): Promise<CharterVersionRecord | null> {
    if (this.#rows.some((r) => r.roomId === record.roomId && r.version === record.version)) {
      return null; // (room, version) unique collision
    }
    this.#rows.push(clone(record));
    return clone(record);
  }

  async listByRoom(roomId: string): Promise<CharterVersionRecord[]> {
    return this.#rows
      .filter((r) => r.roomId === roomId)
      .sort((a, b) => b.version - a.version)
      .map(clone);
  }

  async clear(): Promise<void> {
    this.#rows.length = 0;
  }
}

export class InMemoryTreasuryStore implements TreasuryStore {
  readonly #rows = new Map<string, TreasuryRecord>();

  async getById(treasuryId: string): Promise<TreasuryRecord | null> {
    const row = this.#rows.get(treasuryId);
    return row ? clone(row) : null;
  }

  async getByRoom(roomId: string): Promise<TreasuryRecord | null> {
    for (const row of this.#rows.values()) {
      if (row.roomId === roomId) return clone(row);
    }
    return null;
  }

  async insert(record: TreasuryRecord): Promise<TreasuryRecord | null> {
    for (const row of this.#rows.values()) {
      if (row.roomId === record.roomId) return null; // one treasury per room
      if (row.deploymentId === record.deploymentId && row.ledgerRoom === record.ledgerRoom) {
        return null; // one Licio room per ledger room
      }
    }
    this.#rows.set(record.treasuryId, clone(record));
    return clone(record);
  }

  async setFreeze(
    treasuryId: string,
    state: 'active' | 'frozen',
    reason: string | null,
    cascaded: boolean,
  ): Promise<boolean> {
    const row = this.#rows.get(treasuryId);
    if (!row) return false;
    row.freezeState = state;
    row.freezeReason = reason;
    row.freezeCascade = state === 'frozen' ? cascaded : false;
    return true;
  }

  async setPauseFlags(treasuryId: string, flags: PauseFlags): Promise<boolean> {
    const row = this.#rows.get(treasuryId);
    if (!row) return false;
    row.pauseFlags = clone(flags);
    return true;
  }

  async setReconciliation(
    treasuryId: string,
    state: TreasuryRecord['reconciliationState'],
    balanceSnapshot: Record<string, string> | null,
    reconciledAt: string | null,
  ): Promise<boolean> {
    const row = this.#rows.get(treasuryId);
    if (!row) return false;
    row.reconciliationState = state;
    if (balanceSnapshot !== null) {
      row.balanceSnapshot = clone(balanceSnapshot);
      row.balancesReconciledAt = reconciledAt;
    }
    return true;
  }

  async getByLedgerRoom(deploymentId: string, ledgerRoom: string): Promise<TreasuryRecord | null> {
    for (const row of this.#rows.values()) {
      if (row.deploymentId === deploymentId && row.ledgerRoom === ledgerRoom) return clone(row);
    }
    return null;
  }

  async listAll(): Promise<TreasuryRecord[]> {
    return [...this.#rows.values()].map(clone);
  }

  async clear(): Promise<void> {
    this.#rows.clear();
  }
}

/** Execution states an intent can never leave — it can neither quote/submit nor
 *  be recovered.  A row in one of these is done: it must not appear in a LIVE
 *  view (the fraud queue) or be replayed as a usable intent. */
export const TERMINAL_INTENT_STATES: ReadonlySet<PaymentIntentState> = new Set(
  PAYMENT_INTENT_RESTING_STATES,
);

export class InMemoryPaymentIntentStore implements PaymentIntentStore {
  readonly #rows = new Map<string, PaymentIntentRecord>();

  async getById(paymentIntentId: string): Promise<PaymentIntentRecord | null> {
    const row = this.#rows.get(paymentIntentId);
    return row ? clone(row) : null;
  }

  async deleteById(paymentIntentId: string): Promise<boolean> {
    return this.#rows.delete(paymentIntentId);
  }

  async deleteIfUntouched(paymentIntentId: string): Promise<boolean> {
    const row = this.#rows.get(paymentIntentId);
    if (row === undefined || row.executionState !== 'created' || row.actionRecordId !== null) {
      return false;
    }
    return this.#rows.delete(paymentIntentId);
  }

  async findByIdempotencyKey(
    userId: string,
    roomId: string,
    idempotencyKey: string,
  ): Promise<PaymentIntentRecord | null> {
    for (const row of this.#rows.values()) {
      if (row.roomId === roomId && row.idempotencyKey === idempotencyKey && row.userId === userId) {
        return clone(row);
      }
    }
    return null;
  }

  async findByActionRecordId(actionRecordId: string): Promise<PaymentIntentRecord | null> {
    for (const row of this.#rows.values()) {
      if (row.actionRecordId === actionRecordId) return clone(row);
    }
    return null;
  }

  async insert(record: NewPaymentIntent): Promise<PaymentIntentRecord> {
    const existing = await this.findByIdempotencyKey(
      record.userId,
      record.roomId,
      record.idempotencyKey,
    );
    if (existing !== null) return existing;
    this.#rows.set(record.paymentIntentId, clone(record));
    return clone(record);
  }

  async transition(
    paymentIntentId: string,
    from: PaymentIntentState,
    to: PaymentIntentState,
    patch: Parameters<PaymentIntentStore['transition']>[3],
    updatedAt: string,
  ): Promise<PaymentIntentRecord | null> {
    const row = this.#rows.get(paymentIntentId);
    if (!row || row.executionState !== from) return null;
    // Emulate the 0087 partial unique: ONE intent per action record — the
    // attach race's loser gets a clean CAS-loss null, never a double-settle.
    if (patch.actionRecordId != null) {
      for (const other of this.#rows.values()) {
        if (
          other.paymentIntentId !== paymentIntentId &&
          other.actionRecordId === patch.actionRecordId
        ) {
          return null;
        }
      }
    }
    row.executionState = to;
    row.updatedAt = updatedAt;
    if (patch.jurisdictionState !== undefined) row.jurisdictionState = patch.jurisdictionState;
    if (patch.complianceState !== undefined) row.complianceState = patch.complianceState;
    if (patch.retryCount !== undefined) row.retryCount = patch.retryCount;
    if (patch.quoteRef !== undefined) row.quoteRef = clone(patch.quoteRef);
    if (patch.actionRecordId !== undefined) row.actionRecordId = patch.actionRecordId;
    if (patch.receiptId !== undefined) row.receiptId = patch.receiptId;
    if (patch.expiresAt !== undefined) row.expiresAt = patch.expiresAt;
    return clone(row);
  }

  async listByRoom(roomId: string, limit: number): Promise<PaymentIntentRecord[]> {
    return [...this.#rows.values()]
      .filter((r) => r.roomId === roomId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map(clone);
  }

  async listByTreasuryPage(
    treasuryId: string,
    afterId: string | null,
    limit: number,
  ): Promise<PaymentIntentRecord[]> {
    return [...this.#rows.values()]
      .filter((r) => r.treasuryId === treasuryId)
      .sort((a, b) => (a.paymentIntentId < b.paymentIntentId ? -1 : 1))
      .filter((r) => afterId === null || r.paymentIntentId > afterId)
      .slice(0, limit)
      .map(clone);
  }

  async listDepositsInPeriod(roomId: string, sinceIso: string): Promise<PaymentIntentRecord[]> {
    return [...this.#rows.values()]
      .filter((r) => r.roomId === roomId && r.createdAt >= sinceIso)
      .map(clone);
  }

  async listActiveByUser(userId: string, limit: number): Promise<PaymentIntentRecord[]> {
    // Terminal intents hold NO wallet-unlink obligation (incl.
    // post-finality `disputed`); a retry re-checks the wallet set (W14).  Single source of truth so the
    // set never drifts from a new terminal state.
    return [...this.#rows.values()]
      .filter((r) => r.userId === userId && !TERMINAL_INTENT_STATES.has(r.executionState))
      .slice(0, limit)
      .map(clone);
  }

  async anonymizeUser(userId: string): Promise<number> {
    let scrubbed = 0;
    for (const row of this.#rows.values()) {
      if (row.userId === userId) {
        row.userId = null;
        scrubbed += 1;
      }
    }
    return scrubbed;
  }

  async listExpired(
    nowIso: string,
    limit: number,
    afterId: string | null = null,
  ): Promise<PaymentIntentRecord[]> {
    const timed: readonly PaymentIntentState[] = PAYMENT_INTENT_TIMED_STATES;
    return [...this.#rows.values()]
      .filter((r) => timed.includes(r.executionState) && r.expiresAt <= nowIso)
      .sort((a, b) => (a.paymentIntentId < b.paymentIntentId ? -1 : 1))
      .filter((r) => afterId === null || r.paymentIntentId > afterId)
      .slice(0, limit)
      .map(clone);
  }

  async listByStates(
    states: readonly PaymentIntentState[],
    limit: number,
    afterId: string | null = null,
  ): Promise<PaymentIntentRecord[]> {
    return [...this.#rows.values()]
      .filter((r) => states.includes(r.executionState))
      .sort((a, b) => (a.paymentIntentId < b.paymentIntentId ? -1 : 1))
      .filter((r) => afterId === null || r.paymentIntentId > afterId)
      .slice(0, limit)
      .map(clone);
  }

  async listByComplianceState(
    state: PaymentIntentRecord['complianceState'],
    limit: number,
  ): Promise<PaymentIntentRecord[]> {
    // LIVE only — a fraud-held intent that expired/clawed back to a terminal
    // state (its `complianceState` still `flagged`) must not ride the fraud
    // queue: the reviewer would see a row they cannot release (it can no longer
    // quote or submit), and stale rows would consume the page ahead of live
    // held payments.  Filtered BEFORE the slice so the cap bounds live rows.
    return [...this.#rows.values()]
      .filter((r) => r.complianceState === state && !TERMINAL_INTENT_STATES.has(r.executionState))
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
      .slice(0, limit)
      .map(clone);
  }

  async updateComplianceState(
    paymentIntentId: string,
    from: PaymentIntentRecord['complianceState'],
    to: PaymentIntentRecord['complianceState'],
    updatedAt: string,
  ): Promise<PaymentIntentRecord | null> {
    const row = this.#rows.get(paymentIntentId);
    // CAS on the compliance column AND a LIVE execution state: a review decision
    // (release/reject) must not flip the column of an intent the expiry
    // sweep terminal-ized between the reviewer's read and this write — a
    // `flagged → cleared` on an `abandoned`/`failed` row would report the transfer
    // released while it can never quote or submit.  A terminal row fails the CAS
    // (→ null → 409), the same as a compliance-state mismatch.
    if (!row || row.complianceState !== from || TERMINAL_INTENT_STATES.has(row.executionState)) {
      return null;
    }
    row.complianceState = to;
    row.updatedAt = updatedAt;
    return clone(row);
  }

  async clear(): Promise<void> {
    this.#rows.clear();
  }
}

export class InMemoryActionBudgetStore implements ActionBudgetStore, InMemoryRollback {
  readonly #rows = new Map<string, ActionBudgetRecord>();

  beginRollback(): () => void {
    return mapRollback(this.#rows);
  }

  #key(roomId: string, actorKey: string): string {
    return `${roomId}:${actorKey}`;
  }

  async get(roomId: string, actorKey: string): Promise<ActionBudgetRecord | null> {
    const row = this.#rows.get(this.#key(roomId, actorKey));
    return row ? clone(row) : null;
  }

  async put(
    record: ActionBudgetRecord,
    expectedUpdatedAt: string | null,
  ): Promise<ActionBudgetRecord | null> {
    const key = this.#key(record.roomId, record.actorKey);
    const current = this.#rows.get(key);
    if (expectedUpdatedAt === null) {
      if (current !== undefined) return null; // insert-only collision
    } else if (current === undefined || current.updatedAt !== expectedUpdatedAt) {
      return null; // optimistic-concurrency conflict
    }
    this.#rows.set(key, clone(record));
    return clone(record);
  }

  async clear(): Promise<void> {
    this.#rows.clear();
  }
}

/** Is everything that was written into a file still there? */
export const isKept = (file: Pick<DealFileRecord, 'authorUserId' | 'body' | 'reply'>): boolean =>
  file.authorUserId !== null && file.body !== '' && file.reply !== '';

export class InMemoryDealFileStore implements DealFileStore {
  #rows: DealFileRecord[] = [];

  /** A side's versions: the filed one first, then the newest. */
  #of(proposalId: string, side: LedgerSide): DealFileRecord[] {
    return this.#rows
      .filter((r) => r.proposalId === proposalId && r.side === side)
      .sort((a, b) => Number(b.filed) - Number(a.filed) || b.updatedAt.localeCompare(a.updatedAt));
  }

  async save(record: DealFileText): Promise<DealFileRecord | null> {
    const versions = this.#of(record.proposalId, record.side);
    if (versions[0]?.filed === true) return null;
    const row = {
      ...record,
      summary: null,
      filed: false,
      reply: null,
      replyAuthorUserId: null,
      offer: null,
      picked: null,
    };
    const others = versions.filter((r) => r.fileHash !== record.fileHash);
    const gone = new Set([
      ...versions.filter((r) => r.fileHash === record.fileHash),
      ...others.slice(DEAL_FILE_VERSIONS - 1),
    ]);
    this.#rows = [...this.#rows.filter((r) => !gone.has(r)), row];
    return clone(row);
  }

  /** Is what both sides filed still there?  Without waiting, for the step that
   *  makes a practice case of it (`InMemoryJuryDutyStore.addCase`). */
  bothKept(proposalId: string): boolean {
    return LEDGER_SIDES.every((side) => {
      const file = this.#of(proposalId, side)[0];
      return file?.filed === true && isKept(file);
    });
  }

  async list(proposalId: string): Promise<DealFileRecord[]> {
    return LEDGER_SIDES.flatMap((side) => this.#of(proposalId, side).slice(0, 1)).map(clone);
  }

  async markFiled(proposalId: string, side: LedgerSide, fileHash: string): Promise<boolean> {
    const versions = this.#of(proposalId, side);
    const row = versions.find((r) => r.fileHash === fileHash);
    if (row === undefined) return false;
    row.filed = true;
    this.#rows = this.#rows.filter((r) => r === row || !versions.includes(r));
    return true;
  }

  /** The file a side's offer named; an erased one stays erased. */
  #filed(proposalId: string, side: LedgerSide): DealFileRecord | undefined {
    return this.#of(proposalId, side).find((r) => r.filed && r.authorUserId !== null);
  }

  async setSummary(
    proposalId: string,
    side: LedgerSide,
    summary: string,
    offer: string,
  ): Promise<void> {
    const row = this.#filed(proposalId, side);
    if (row !== undefined) Object.assign(row, { summary, offer });
  }

  async setReply(
    proposalId: string,
    side: LedgerSide,
    reply: string,
    replyAuthorUserId: string,
  ): Promise<boolean> {
    const row = this.#filed(proposalId, side);
    if (row === undefined || row.reply !== null) return false;
    Object.assign(row, { reply, replyAuthorUserId });
    return true;
  }

  async setPicked(proposalId: string, winner: LedgerSide): Promise<void> {
    for (const row of this.#rows) {
      if (row.proposalId === proposalId && row.filed) row.picked = row.side === winner;
    }
  }

  #by(userId: string): DealFileRecord[] {
    return this.#rows.filter((r) => r.authorUserId === userId || r.replyAuthorUserId === userId);
  }

  async listByAuthor(userId: string): Promise<DealFileRecord[]> {
    return this.#by(userId).map(clone);
  }

  async eraseAuthor(userId: string): Promise<number> {
    const rows = this.#by(userId);
    for (const row of rows) {
      if (row.authorUserId === userId) {
        Object.assign(row, { authorUserId: null, body: '', summary: null });
      }
      if (row.replyAuthorUserId === userId) {
        Object.assign(row, { replyAuthorUserId: null, reply: '' });
      }
    }
    return rows.length;
  }

  async clear(): Promise<void> {
    this.#rows = [];
  }
}

export class InMemoryJurorStore implements JurorStore {
  readonly #rows = new Map<string, JurorRecord>();
  /** Set by `InMemoryJuryDutyStore`, which has the events. */
  isBarred: (userId: string) => boolean = () => false;

  #in(deploymentId: string): JurorRecord[] {
    return [...this.#rows.values()].filter((r) => r.deploymentId === deploymentId);
  }

  async request(record: JurorRecord): Promise<JurorRecord | null> {
    if (record.userId !== null && this.isBarred(record.userId)) return null;
    const rows = this.#in(record.deploymentId);
    const same = rows.find((r) => r.actorId === record.actorId);
    if (same?.wanted && same.userId !== record.userId) return null;
    if (rows.some((r) => r !== same && r.wanted && r.userId === record.userId)) return null;
    const { jurorId, place, toldOf } = same ?? record;
    const row = { ...record, jurorId, place, toldOf, wanted: true };
    this.#rows.set(jurorId, row);
    return clone(row);
  }

  async listByUser(deploymentId: string, userId: string): Promise<JurorRecord[]> {
    return this.#in(deploymentId)
      .filter((r) => r.userId === userId)
      .sort((a, b) => Number(b.wanted) - Number(a.wanted))
      .map(clone);
  }

  async listAll(deploymentId: string): Promise<JurorRecord[]> {
    return this.#in(deploymentId).map(clone);
  }

  async withdraw(deploymentId: string, userId: string, updatedAt: string): Promise<void> {
    for (const row of this.#in(deploymentId)) {
      if (row.userId !== userId || !row.wanted) continue;
      row.wanted = false;
      row.updatedAt = updatedAt;
    }
  }

  /** End the person's place everywhere, with the event that says why
   *  (`InMemoryJuryDutyStore.record`), so in the same step as it. */
  endPlaces(userId: string, updatedAt: string): void {
    for (const row of this.#rows.values()) {
      if (row.userId === userId && row.wanted) Object.assign(row, { wanted: false, updatedAt });
    }
  }

  async withdrawUser(userId: string, updatedAt: string): Promise<number> {
    const rows = [...this.#rows.values()].filter((r) => r.userId === userId);
    for (const row of rows) {
      row.userId = null;
      row.walletAccountId = null;
      row.wanted = false;
      row.updatedAt = updatedAt;
    }
    return rows.length;
  }

  async claimPlace(
    jurorId: string,
    from: string | null,
    place: string,
    updatedAt: string,
  ): Promise<boolean> {
    const row = this.#rows.get(jurorId);
    if (row === undefined || !row.wanted || row.place !== from) return false;
    row.place = place;
    if (from !== place) row.updatedAt = updatedAt;
    return true;
  }

  async setToldOf(jurorId: string, cases: string[]): Promise<void> {
    const row = this.#rows.get(jurorId);
    if (row !== undefined) row.toldOf = [...cases];
  }

  async delete(jurorId: string): Promise<void> {
    if (this.#rows.get(jurorId)?.wanted === false) this.#rows.delete(jurorId);
  }

  async clear(): Promise<void> {
    this.#rows.clear();
  }
}

export class InMemoryRoomVoterStore implements RoomVoterStore {
  readonly #rows = new Map<string, RoomVoterRecord>();

  async request(record: RoomVoterRecord): Promise<RoomVoterRecord | null> {
    const rows = [...this.#rows.values()].filter((r) => r.roomId === record.roomId);
    const same = rows.find((r) => r.actorId === record.actorId);
    if (same !== undefined && same.userId !== record.userId && (same.wanted || same.member)) {
      return null;
    }
    if (rows.some((r) => r !== same && r.wanted && r.userId === record.userId)) return null;
    const row: RoomVoterRecord = {
      ...record,
      voterId: same?.voterId ?? record.voterId,
      wanted: true,
      member: same?.member ?? false,
    };
    this.#rows.set(row.voterId, row);
    return clone(row);
  }

  async getByUser(roomId: string, userId: string): Promise<RoomVoterRecord | null> {
    const rows = [...this.#rows.values()].filter((r) => r.roomId === roomId && r.userId === userId);
    const row = rows.find((r) => r.wanted) ?? rows[0];
    return row === undefined ? null : clone(row);
  }

  async listAll(): Promise<RoomVoterRecord[]> {
    return [...this.#rows.values()].map(clone);
  }

  async withdraw(roomId: string, userId: string, updatedAt: string): Promise<void> {
    for (const row of this.#rows.values()) {
      if (row.roomId !== roomId || row.userId !== userId || !row.wanted) continue;
      row.wanted = false;
      row.updatedAt = updatedAt;
    }
  }

  async withdrawUser(userId: string): Promise<number> {
    const rows = [...this.#rows.values()].filter((r) => r.userId === userId);
    for (const row of rows) {
      row.userId = null;
      row.walletAccountId = null;
      row.wanted = false;
    }
    return rows.length;
  }

  async setMember(
    roomId: string,
    actorId: string,
    member: boolean,
    updatedAt: string,
  ): Promise<void> {
    for (const row of this.#rows.values()) {
      if (row.roomId !== roomId || row.actorId !== actorId) continue;
      row.member = member;
      row.updatedAt = updatedAt;
    }
  }

  async deleteSettled(voterId: string): Promise<void> {
    const row = this.#rows.get(voterId);
    if (row !== undefined && !row.wanted && !row.member) this.#rows.delete(voterId);
  }

  async clear(): Promise<void> {
    this.#rows.clear();
  }
}

export class InMemoryChallengeStore implements ChallengeStore, InMemoryRollback {
  readonly #rows = new Map<string, ChallengeRecord>();

  beginRollback(): () => void {
    return mapRollback(this.#rows);
  }

  async getById(challengeId: string): Promise<ChallengeRecord | null> {
    const row = this.#rows.get(challengeId);
    return row ? clone(row) : null;
  }

  async insert(record: ChallengeRecord): Promise<ChallengeRecord> {
    this.#rows.set(record.challengeId, clone(record));
    return clone(record);
  }

  async transition(
    challengeId: string,
    from: ProposalChallengeState,
    to: ProposalChallengeState,
    resolution: { note: string | null; resolvedByUserId: string | null; resolvedAt: string },
  ): Promise<ChallengeRecord | null> {
    const row = this.#rows.get(challengeId);
    if (!row || row.state !== from) return null;
    const resolved: ChallengeRecord = {
      ...row,
      state: to,
      resolutionNote: resolution.note,
      resolvedByUserId: resolution.resolvedByUserId,
      // An escalation is a routing step, not a resolution — resolvedAt stays null
      // until the final disposition (upheld/dismissed).
      resolvedAt: to === 'escalated' ? null : resolution.resolvedAt,
    };
    this.#rows.set(challengeId, resolved);
    return clone(resolved);
  }

  async listByProposal(proposalId: string): Promise<ChallengeRecord[]> {
    return [...this.#rows.values()]
      .filter((r) => r.proposalId === proposalId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map(clone);
  }

  async clear(): Promise<void> {
    this.#rows.clear();
  }
}

export class InMemorySnapshotStore implements SnapshotStore {
  readonly #rows: SnapshotRecord[] = [];

  async append(record: SnapshotRecord): Promise<SnapshotRecord> {
    this.#rows.push(clone(record));
    return clone(record);
  }

  async latestByTreasuryAsset(treasuryId: string, asset: string): Promise<SnapshotRecord | null> {
    for (let i = this.#rows.length - 1; i >= 0; i -= 1) {
      const row = this.#rows[i];
      if (row && row.treasuryId === treasuryId && row.asset === asset) return clone(row);
    }
    return null;
  }

  async listByTreasury(treasuryId: string, limit: number): Promise<SnapshotRecord[]> {
    return this.#rows
      .filter((r) => r.treasuryId === treasuryId)
      .slice(-limit)
      .reverse()
      .map(clone);
  }

  async clear(): Promise<void> {
    this.#rows.length = 0;
  }
}

export class InMemoryAttestationStore implements AttestationStore {
  readonly #rows = new Map<string, AttestationRecord>();

  async get(roomId: string, item: AttestationRecord['item']): Promise<AttestationRecord | null> {
    const row = this.#rows.get(`${roomId}:${item}`);
    return row ? clone(row) : null;
  }

  async upsert(record: AttestationRecord): Promise<AttestationRecord> {
    this.#rows.set(`${record.roomId}:${record.item}`, clone(record));
    return clone(record);
  }

  async clear(): Promise<void> {
    this.#rows.clear();
  }
}
