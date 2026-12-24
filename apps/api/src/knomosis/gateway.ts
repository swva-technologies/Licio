// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-L.3 / LI.2 — the client of `knomosis-gateway`, the HTTP face of the
// Knomosis ledger.  Its contract is the OpenAPI document of the pinned
// Knomosis release (`gateway_contract_version` in pin.config.json).
//
// `POST /v1/actions` takes a signed ledger action in the ledger's own binary
// encoding and answers with a verdict; reads are snapshots that each name the
// log position (`seq`) they reflect; events page by cursor, and a cursor older
// than the retained window answers 409, which a consumer must treat as FAIL
// CLOSED (a rebuild, never a silent skip).
//
// Three implementations of one interface:
//  - `FakeKnomosisGateway` — a small in-memory ledger for dev and tests:
//    accounts, nonces, balances, rooms and the ledger's own events, no network.
//    The contract test runs the real gateway beside it.
//  - `HttpKnomosisGateway` — the fetch client, with a file-loaded service
//    token.  It speaks only to a gateway whose `/v1/info` reports the pinned
//    contract and ledger, and an answer it cannot read is never an accept.
//  - absent (gateway not configured) — every caller degrades closed.
//
// The gateway holds no user keys and neither does this client: the wallet
// signed the action, and its bytes are forwarded as they are.

import type { LedgerVoteRule } from '@licio/governance';
import {
  encodeLedgerSignedAction,
  type LedgerSignedAction,
  ledgerTreasuryAccount,
} from '@licio/shared';
import type { z } from 'zod';
import { DevLedgerRooms, type LedgerPayout } from './dev-ledger-rooms.js';
import {
  type GatewayProposal,
  type GatewayRoom,
  gatewayAccountSchema,
  gatewayBalanceListSchema,
  gatewayBudgetSchema,
  gatewayEventPageSchema,
  type gatewayEventSchema,
  gatewayGapSchema,
  gatewayInfoSchema,
  gatewayProposalSchema,
  gatewayRoomSchema,
  gatewayVerdictSchema,
} from './gateway-schemas.js';
import { roomEventOf } from './room-events.js';

export type GatewaySubmitResult =
  | { kind: 'accepted' }
  | { kind: 'declined'; reason: string }
  | { kind: 'unavailable'; detail: string }
  /** The gateway is not the pinned one, or refused the request's form: the
   *  action was not applied by this call. */
  | { kind: 'protocol_error'; detail: string };

export type GatewayEvent = z.infer<typeof gatewayEventSchema>;
export type GatewayAccount = z.infer<typeof gatewayAccountSchema>;
export type GatewayBudget = z.infer<typeof gatewayBudgetSchema>;

export type GatewayEventsResult =
  | {
      kind: 'events';
      /** Whole log entries only: a page never ends inside one. */
      events: GatewayEvent[];
      /** Where the next page starts. */
      nextCursor: string;
      hasMore: boolean;
      /** Whether what the ledger logs is final, or can still be undone. */
      final: boolean;
    }
  /** The cursor fell behind the retained window: an unknown range of events
   *  was lost, so a rebuild is required. */
  | { kind: 'gap'; oldestSeq: string }
  | { kind: 'unavailable'; detail: string };

export type GatewayRead<T> =
  { kind: 'ok'; value: T } | { kind: 'missing' } | { kind: 'unavailable'; detail: string };

/** An account's holdings by resource number; one it does not hold is absent. */
export interface GatewayBalances {
  balances: Record<string, string>;
  seq: string;
}

export interface KnomosisGateway {
  submitAction(args: {
    signedAction: LedgerSignedAction;
    idempotencyKey: string;
  }): Promise<GatewaySubmitResult>;
  /** The account registered for an L1 address. */
  getAccountByAddress(address: string): Promise<GatewayRead<GatewayAccount>>;
  getAccount(actorId: string): Promise<GatewayRead<GatewayAccount>>;
  getBalances(actorId: string): Promise<GatewayRead<GatewayBalances>>;
  getBudget(actorId: string): Promise<GatewayRead<GatewayBudget>>;
  getRoom(room: string): Promise<GatewayRead<GatewayRoom>>;
  getProposal(room: string, proposal: string): Promise<GatewayRead<GatewayProposal>>;
  getEvents(sinceSeq: string | null, limit: number): Promise<GatewayEventsResult>;
}

// ---------------------------------------------------------------------------
// In-memory ledger (dev + tests)
// ---------------------------------------------------------------------------

interface FakeAccount {
  readonly actorId: string;
  readonly address: string;
  nextNonce: bigint;
}

/** What the dev ledger gives an account it registers: resource 2 is the local
 *  deployment's USDC (pin.config.json). */
const DEV_GRANT: Readonly<Record<string, bigint>> = { '2': 10n ** 15n };

/** The rule of a room nobody opened: a day to vote, a day's delay, a week to
 *  enact, at 240 turns a day. */
const DEV_RULE: LedgerVoteRule = {
  quorumBps: 2_000n,
  thresholdBps: 5_000n,
  minApprovals: 1n,
  window: 240n,
  delay: 240n,
  grace: 1_680n,
};

const OFFLINE = { kind: 'unavailable', detail: 'gateway offline (simulated)' } as const;

export class FakeKnomosisGateway implements KnomosisGateway {
  readonly #accounts = new Map<string, FakeAccount>();
  readonly #balances = new Map<string, bigint>();
  readonly #verdicts = new Map<string, GatewaySubmitResult>();
  readonly #events: GatewayEvent[] = [];
  #seq = 0n;
  #oldestRetainedSeq = 1n;
  #declineNext: string | null = null;

  /** Its rooms, and its turn. */
  readonly rooms: DevLedgerRooms;
  /** When true, every call reports `unavailable` (outage simulation). */
  offline = false;
  /** When false, an address that is not there stays missing.  In dev the first
   *  lookup registers and funds an account, because nobody bridges money to an
   *  in-memory ledger. */
  createOnLookup = true;
  /** Whether an entry of this ledger's log is final. */
  final = true;

  /** `clock`: the turns that pass by themselves; without one, time stands still
   *  until `rooms.skip`. */
  constructor(clock?: () => bigint) {
    this.rooms = new DevLedgerRooms(clock);
  }

  // --- Controls -------------------------------------------------------------

  /** Make the ledger decline the next action it sees. */
  declineNext(reason: string): void {
    this.#declineNext = reason;
  }

  /** Drop the retained events before `oldestRetainedSeq`. */
  truncateWindow(oldestRetainedSeq: string): void {
    this.#oldestRetainedSeq = BigInt(oldestRetainedSeq);
    const kept = this.#events.filter((e) => BigInt(e.seq) >= this.#oldestRetainedSeq);
    this.#events.splice(0, this.#events.length, ...kept);
  }

  /** Append one log entry carrying these events; returns its `seq`. */
  append(...events: readonly Pick<GatewayEvent, 'type' | 'payload'>[]): string {
    this.#seq += 1n;
    const seq = this.#seq.toString();
    events.forEach((event, index) => {
      this.#events.push({ seq, index, ...event });
    });
    return seq;
  }

  /** Open a room as its steward would, with the same account as registrar. */
  openRoom(room: string, steward: string, rule: LedgerVoteRule = DEV_RULE): void {
    const officer = BigInt(steward);
    this.rooms.apply(
      steward,
      {
        kind: 'openRoom',
        room: BigInt(room),
        registrar: officer,
        steward: officer,
        charterHash: new Uint8Array(32),
        exitAddress: Uint8Array.from(
          Buffer.from(BigInt(room).toString(16).padStart(40, '0'), 'hex'),
        ),
        charterQuorumBps: rule.quorumBps,
        charterThresholdBps: rule.thresholdBps,
        charterMinApprovals: rule.minApprovals,
        charterWindow: rule.window,
        charterDelay: rule.delay,
        charterGrace: rule.grace,
        payoutQuorumBps: rule.quorumBps,
        payoutThresholdBps: rule.thresholdBps,
        payoutMinApprovals: rule.minApprovals,
        payoutWindow: rule.window,
        payoutDelay: rule.delay,
        payoutGrace: rule.grace,
      },
      () => false,
    );
  }

  setBalance(actorId: string, resource: string, amount: string): void {
    this.append(this.#move(actorId, resource, BigInt(amount) - this.#held(actorId, resource)));
  }

  // --- The ledger -----------------------------------------------------------

  #held(actorId: string, resource: string): bigint {
    return this.#balances.get(`${actorId}/${resource}`) ?? 0n;
  }

  #move(actor: string, resource: string, delta: bigint): Pick<GatewayEvent, 'type' | 'payload'> {
    const oldValue = this.#held(actor, resource);
    const newValue = oldValue + delta;
    this.#balances.set(`${actor}/${resource}`, newValue);
    return {
      type: 'balanceChanged',
      payload: { resource, actor, oldValue: `${oldValue}`, newValue: `${newValue}` },
    };
  }

  #account(actorId: string): FakeAccount | undefined {
    return [...this.#accounts.values()].find((account) => account.actorId === actorId);
  }

  /** The kernel's check and step: null when the action was applied. */
  #apply({ action, signer, nonce }: LedgerSignedAction): string | null {
    const account = this.#account(signer.toString());
    if (account === undefined) return 'unknown signer';
    if (nonce !== account.nextNonce) return 'nonce mismatch';
    let payment: (LedgerPayout & { from: string }) | null = null;
    let event: Pick<GatewayEvent, 'type' | 'payload'>[] = [];
    if (action.kind === 'transfer') {
      if (action.sender !== signer) return 'not the sender';
      payment = {
        from: account.actorId,
        resource: `${action.resource}`,
        recipient: `${action.recipient}`,
        amount: action.amount,
      };
      if (this.#held(payment.from, payment.resource) < payment.amount)
        return 'insufficient balance';
    } else if ('room' in action) {
      const from = ledgerTreasuryAccount(`${action.room}`);
      const paid = this.rooms.apply(
        account.actorId,
        action,
        ({ resource, amount }) => this.#held(from, resource) >= amount,
      );
      if (typeof paid === 'string') return paid;
      if (paid !== null) payment = { ...paid, from };
      event = [roomEventOf(action, account.actorId)];
    } else {
      return 'unsupported action';
    }
    account.nextNonce += 1n;
    this.append(
      ...(payment === null
        ? []
        : [
            this.#move(payment.from, payment.resource, -payment.amount),
            this.#move(payment.recipient, payment.resource, payment.amount),
          ]),
      ...event,
      {
        type: 'nonceAdvanced',
        payload: {
          actor: account.actorId,
          oldNonce: nonce.toString(),
          newNonce: account.nextNonce.toString(),
        },
      },
    );
    return null;
  }

  async submitAction(args: {
    signedAction: LedgerSignedAction;
    idempotencyKey: string;
  }): Promise<GatewaySubmitResult> {
    if (this.offline) return OFFLINE;
    const replay = this.#verdicts.get(args.idempotencyKey);
    if (replay !== undefined) return replay;
    const refused = this.#declineNext ?? this.#apply(args.signedAction);
    this.#declineNext = null;
    const result: GatewaySubmitResult =
      refused === null ? { kind: 'accepted' } : { kind: 'declined', reason: refused };
    this.#verdicts.set(args.idempotencyKey, result);
    return result;
  }

  async getAccountByAddress(address: string): Promise<GatewayRead<GatewayAccount>> {
    if (this.offline) return OFFLINE;
    const key = address.toLowerCase();
    let account = this.#accounts.get(key);
    if (account === undefined) {
      if (!this.createOnLookup) return { kind: 'missing' };
      const actorId = (this.#accounts.size + 100).toString();
      account = { actorId, address: key, nextNonce: 0n };
      this.#accounts.set(key, account);
      this.append({ type: 'identityRegistered', payload: { actor: actorId } });
      for (const [resource, amount] of Object.entries(DEV_GRANT)) {
        this.setBalance(actorId, resource, amount.toString());
      }
    }
    return this.#read(account);
  }

  #read(account: FakeAccount): GatewayRead<GatewayAccount> {
    return {
      kind: 'ok',
      value: {
        actorId: account.actorId,
        signerAddress: account.address,
        nextNonce: account.nextNonce.toString(),
        seq: this.#seq.toString(),
      },
    };
  }

  async getAccount(actorId: string): Promise<GatewayRead<GatewayAccount>> {
    if (this.offline) return OFFLINE;
    const account = this.#account(actorId);
    return account === undefined ? { kind: 'missing' } : this.#read(account);
  }

  async getBalances(actorId: string): Promise<GatewayRead<GatewayBalances>> {
    if (this.offline) return OFFLINE;
    const balances: Record<string, string> = {};
    for (const [key, amount] of this.#balances) {
      const [actor, resource] = key.split('/');
      if (actor === actorId && resource !== undefined) balances[resource] = amount.toString();
    }
    return { kind: 'ok', value: { balances, seq: this.#seq.toString() } };
  }

  async getBudget(actorId: string): Promise<GatewayRead<GatewayBudget>> {
    if (this.offline) return OFFLINE;
    return { kind: 'ok', value: { actorId, remaining: '1000000', seq: this.#seq.toString() } };
  }

  async getRoom(room: string): Promise<GatewayRead<GatewayRoom>> {
    if (this.offline) return OFFLINE;
    const value = this.rooms.room(room);
    return value === null ? { kind: 'missing' } : { kind: 'ok', value };
  }

  async getProposal(room: string, proposal: string): Promise<GatewayRead<GatewayProposal>> {
    if (this.offline) return OFFLINE;
    const value = this.rooms.proposal(room, proposal);
    return value === null ? { kind: 'missing' } : { kind: 'ok', value };
  }

  async getEvents(sinceSeq: string | null, limit: number): Promise<GatewayEventsResult> {
    if (this.offline) return OFFLINE;
    const since = BigInt(sinceSeq ?? '0');
    // Events between the cursor and the window's start were dropped.
    if (since + 1n < this.#oldestRetainedSeq) {
      return { kind: 'gap', oldestSeq: this.#oldestRetainedSeq.toString() };
    }
    const waiting = this.#events.filter((e) => BigInt(e.seq) > since);
    // The page runs to the end of the log entry that reaches the limit.
    const last = waiting[limit - 1]?.seq ?? waiting.at(-1)?.seq ?? since.toString();
    const events = waiting.filter((e) => BigInt(e.seq) <= BigInt(last));
    return {
      kind: 'events',
      events: structuredClone(events),
      nextCursor: last,
      hasMore: events.length < waiting.length,
      final: this.final,
    };
  }
}

// ---------------------------------------------------------------------------
// HTTP client (bearer-token auth; fail-closed parsing)
// ---------------------------------------------------------------------------

export interface HttpGatewayOptions {
  baseUrl: string;
  /** Service bearer token (file-loaded at boot; never logged). */
  bearerToken: string;
  /** What `GET /v1/info` must report before anything else is asked: the pinned
   *  contract version (`gateway_contract_version`) and ledger
   *  (`ledger_deployment_id`).  A gateway in front of another ledger, or
   *  serving another contract, is never spoken to as though it were ours. */
  expected: { contractVersion: string; deploymentId: string };
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** How long a confirmed `/v1/info` is trusted before it is asked again. */
  infoRecheckMs?: number;
}

type GatewayInfo = z.infer<typeof gatewayInfoSchema>;
type Failure = { kind: 'unavailable' | 'mismatch'; detail: string };

const describe = (error: unknown): string => (error instanceof Error ? error.message : 'unknown');

export class HttpKnomosisGateway implements KnomosisGateway {
  readonly #options: Required<HttpGatewayOptions>;
  #info: { value: GatewayInfo; confirmedAt: number } | null = null;

  constructor(options: HttpGatewayOptions) {
    this.#options = {
      fetchImpl: fetch,
      timeoutMs: 10_000,
      infoRecheckMs: 60_000,
      ...options,
      baseUrl: options.baseUrl.replace(/\/$/, ''),
    };
  }

  async #request(
    method: 'GET' | 'POST',
    path: string,
    init: { body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<{ status: number; text: string } | { error: string }> {
    try {
      const response = await this.#options.fetchImpl(`${this.#options.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.#options.bearerToken}`,
          ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...init.headers,
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal: AbortSignal.timeout(this.#options.timeoutMs),
      });
      // Read inside the `try`: a body that stalls or is cut off is an outage.
      return { status: response.status, text: await response.text() };
    } catch (error) {
      return { error: describe(error) };
    }
  }

  /** The body as `schema` reads it, or null when it is not that. */
  #parse<T>(schema: z.ZodType<T>, text: string): T | null {
    try {
      return schema.safeParse(JSON.parse(text)).data ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Confirm the gateway serves the pinned contract in front of the pinned
   * ledger (LI.5).  A match is remembered for `infoRecheckMs`; an outage or a
   * mismatch never is, so the next call asks again.
   */
  async #confirm(): Promise<{ info: GatewayInfo } | { failure: Failure }> {
    const known = this.#info;
    if (known !== null && Date.now() - known.confirmedAt < this.#options.infoRecheckMs) {
      return { info: known.value };
    }
    this.#info = null;
    const unavailable = (detail: string) => ({
      failure: { kind: 'unavailable' as const, detail: `gateway info: ${detail}` },
    });
    const mismatch = (detail: string) => ({ failure: { kind: 'mismatch' as const, detail } });
    const response = await this.#request('GET', '/v1/info');
    if ('error' in response) return unavailable(response.error);
    if (response.status !== 200) return unavailable(`status ${response.status}`);
    const info = this.#parse(gatewayInfoSchema, response.text);
    if (info === null) return mismatch('gateway info is not the pinned contract’s');
    const { contractVersion, deploymentId } = this.#options.expected;
    if (info.contractVersion !== contractVersion) {
      return mismatch(`gateway serves contract ${info.contractVersion}, pinned ${contractVersion}`);
    }
    if (info.deploymentId !== deploymentId) {
      return mismatch(`gateway serves ledger ${info.deploymentId}, pinned ${deploymentId}`);
    }
    this.#info = { value: info, confirmedAt: Date.now() };
    return { info };
  }

  async submitAction(args: {
    signedAction: LedgerSignedAction;
    idempotencyKey: string;
  }): Promise<GatewaySubmitResult> {
    const confirmed = await this.#confirm();
    if ('failure' in confirmed) {
      // A mismatch is a protocol error, never retried as an outage.
      const { kind, detail } = confirmed.failure;
      return { kind: kind === 'mismatch' ? 'protocol_error' : 'unavailable', detail };
    }
    const response = await this.#request('POST', '/v1/actions', {
      body: {
        signedAction: Buffer.from(encodeLedgerSignedAction(args.signedAction)).toString('base64'),
        encoding: 'cbe',
      },
      headers: { 'idempotency-key': args.idempotencyKey },
    });
    if ('error' in response) return { kind: 'unavailable', detail: response.error };
    if (response.status === 200) {
      const verdict = this.#parse(gatewayVerdictSchema, response.text);
      if (verdict?.verdict === 'Ok') return { kind: 'accepted' };
      if (verdict?.verdict === 'NotAdmissible') {
        return { kind: 'declined', reason: verdict.reason ?? 'not admissible' };
      }
      if (verdict?.verdict === 'ParseError') {
        return { kind: 'protocol_error', detail: 'the ledger could not read the action' };
      }
      // Busy, or an answer that cannot be read.  Either way the action may
      // still apply, so it is asked for again under the same key.
      return { kind: 'unavailable', detail: verdict?.verdict ?? 'unreadable verdict' };
    }
    // The gateway read the request and refused its form: asking again with the
    // same bytes cannot help.
    if ([400, 413, 415, 422].includes(response.status)) {
      return { kind: 'protocol_error', detail: `gateway refused the request (${response.status})` };
    }
    return { kind: 'unavailable', detail: `gateway status ${response.status}` };
  }

  async #read<T>(path: string, schema: z.ZodType<T>): Promise<GatewayRead<T>> {
    const confirmed = await this.#confirm();
    if ('failure' in confirmed) return { kind: 'unavailable', detail: confirmed.failure.detail };
    const response = await this.#request('GET', path);
    if ('error' in response) return { kind: 'unavailable', detail: response.error };
    if (response.status === 404) return { kind: 'missing' };
    if (response.status !== 200) {
      return { kind: 'unavailable', detail: `gateway status ${response.status}` };
    }
    const value = this.#parse(schema, response.text);
    return value === null
      ? { kind: 'unavailable', detail: 'unreadable gateway answer' }
      : { kind: 'ok', value };
  }

  getAccountByAddress(address: string): Promise<GatewayRead<GatewayAccount>> {
    return this.#read(`/v1/addresses/${encodeURIComponent(address)}`, gatewayAccountSchema);
  }

  getAccount(actorId: string): Promise<GatewayRead<GatewayAccount>> {
    return this.#read(`/v1/actors/${encodeURIComponent(actorId)}`, gatewayAccountSchema);
  }

  async getBalances(actorId: string): Promise<GatewayRead<GatewayBalances>> {
    const read = await this.#read(
      `/v1/actors/${encodeURIComponent(actorId)}/balances`,
      gatewayBalanceListSchema,
    );
    if (read.kind !== 'ok') return read;
    const { balances, seq } = read.value;
    return {
      kind: 'ok',
      value: { balances: Object.fromEntries(balances.map((b) => [b.resource, b.amount])), seq },
    };
  }

  getBudget(actorId: string): Promise<GatewayRead<GatewayBudget>> {
    return this.#read(`/v1/actors/${encodeURIComponent(actorId)}/budget`, gatewayBudgetSchema);
  }

  getRoom(room: string): Promise<GatewayRead<GatewayRoom>> {
    return this.#read(`/v1/rooms/${encodeURIComponent(room)}`, gatewayRoomSchema);
  }

  getProposal(room: string, proposal: string): Promise<GatewayRead<GatewayProposal>> {
    return this.#read(
      `/v1/rooms/${encodeURIComponent(room)}/proposals/${encodeURIComponent(proposal)}`,
      gatewayProposalSchema,
    );
  }

  async getEvents(sinceSeq: string | null, limit: number): Promise<GatewayEventsResult> {
    const confirmed = await this.#confirm();
    if ('failure' in confirmed) return { kind: 'unavailable', detail: confirmed.failure.detail };
    const response = await this.#request(
      'GET',
      `/v1/events?since=${encodeURIComponent(sinceSeq ?? '0')}&limit=${limit}`,
    );
    if ('error' in response) return { kind: 'unavailable', detail: response.error };
    if (response.status === 409) {
      const gap = this.#parse(gatewayGapSchema, response.text);
      return gap === null
        ? { kind: 'unavailable', detail: 'unreadable gap answer' }
        : { kind: 'gap', oldestSeq: gap.oldestSeq };
    }
    if (response.status !== 200) {
      return { kind: 'unavailable', detail: `gateway status ${response.status}` };
    }
    const page = this.#parse(gatewayEventPageSchema, response.text);
    if (page === null) return { kind: 'unavailable', detail: 'unreadable event page' };
    return { kind: 'events', ...page, final: confirmed.info.okAdmissionStage === 'Finalized' };
  }
}
