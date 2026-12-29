// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-L.3 / LI.2 — the client of `knomosis-gateway`, the HTTP face of the
// Knomosis ledger.  Its contract is the OpenAPI document of the pinned
// Knomosis release (`gateway_contract_version` in pin.config.json).
//
// `POST /v1/actions` takes a signed ledger action in the ledger's own binary
// encoding and answers with a verdict and, if it is accepted, with the entry
// (`seq`) the action has in the ledger's log.  Reads are snapshots that each name
// the last entry they reflect, and show what the ledger has run a moment ago;
// L1 can still take that back.  Events page by cursor and are final.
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
  type LedgerUnsignedAction,
} from '@licio/shared';
import type { z } from 'zod';
import { DevLedgerDeals, type LedgerPayment } from './dev-ledger-deals.js';
import { DevLedgerRooms } from './dev-ledger-rooms.js';
import {
  type GatewayDeal,
  type GatewayJury,
  type GatewayJuryPlace,
  type GatewayJuryPool,
  type GatewayProposal,
  type GatewayRoom,
  gatewayAccountSchema,
  gatewayBalanceListSchema,
  gatewayBudgetSchema,
  gatewayDealSchema,
  gatewayEventPageSchema,
  type gatewayEventSchema,
  gatewayInfoSchema,
  gatewayJuryPlaceSchema,
  gatewayJuryPoolSchema,
  gatewayJurySchema,
  gatewayLimitsSchema,
  gatewayOutlookSchema,
  gatewayProposalSchema,
  gatewayRoomSchema,
  gatewayVerdictSchema,
} from './gateway-schemas.js';
import { isDealAction, ledgerEventOf } from './room-events.js';

export type GatewaySubmitResult =
  /** The entry it has in the ledger's log, until L1 says otherwise. */
  | { kind: 'accepted'; seq: string }
  /** The ledger does not have it. */
  | { kind: 'declined'; reason: string }
  /** The ledger has an action with its nonce, which may be this one. */
  | { kind: 'nonce_spent' }
  | { kind: 'unavailable'; detail: string }
  /** The gateway is not the pinned one, so it was sent nothing. */
  | { kind: 'mismatch'; detail: string };

export type GatewayEvent = z.infer<typeof gatewayEventSchema>;
export type GatewayAccount = z.infer<typeof gatewayAccountSchema>;
export type GatewayBudget = z.infer<typeof gatewayBudgetSchema>;
export type GatewayLimits = z.infer<typeof gatewayLimitsSchema>;
export type GatewayOutlook = z.infer<typeof gatewayOutlookSchema>;

export type GatewayEventsResult =
  | {
      kind: 'events';
      /** Whole log entries only: a page never ends inside one. */
      events: GatewayEvent[];
      /** Where the next page starts. */
      nextCursor: string;
      hasMore: boolean;
    }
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
  /** Would the ledger run this action now?  Nobody need have signed it. */
  checkAction(action: LedgerUnsignedAction): Promise<GatewayRead<GatewayOutlook>>;
  /** The account registered for an L1 address. */
  getAccountByAddress(address: string): Promise<GatewayRead<GatewayAccount>>;
  getAccount(actorId: string): Promise<GatewayRead<GatewayAccount>>;
  getBalances(actorId: string): Promise<GatewayRead<GatewayBalances>>;
  getBudget(actorId: string): Promise<GatewayRead<GatewayBudget>>;
  /** The limits to propose to whoever signs an action now. */
  getLimits(): Promise<GatewayRead<GatewayLimits>>;
  getRoom(room: string): Promise<GatewayRead<GatewayRoom>>;
  getProposal(room: string, proposal: string): Promise<GatewayRead<GatewayProposal>>;
  /** An open deal; one that is closed is missing. */
  getDeal(payer: string, deal: string): Promise<GatewayRead<GatewayDeal>>;
  /** The jury that decides it now. */
  getJury(payer: string, deal: string): Promise<GatewayRead<GatewayJury>>;
  getJuryPool(pool: string): Promise<GatewayRead<GatewayJuryPool>>;
  getJuryPlace(pool: string, place: string): Promise<GatewayRead<GatewayJuryPlace>>;
  /** The final entries after `sinceSeq`. */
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

/** What an action costs here, and for how many turns one is proposed to run. */
const DEV_CHARGE = 1n;
const DEV_TURNS_AHEAD = 10n;

const OFFLINE = { kind: 'unavailable', detail: 'gateway offline (simulated)' } as const;

export class FakeKnomosisGateway implements KnomosisGateway {
  readonly #accounts = new Map<string, FakeAccount>();
  readonly #balances = new Map<string, bigint>();
  readonly #verdicts = new Map<string, GatewaySubmitResult>();
  readonly #events: GatewayEvent[] = [];
  /** `room/proposal`, `payer/deal` or `pool/place` → the last entry that changed it. */
  readonly #changed = new Map<string, bigint>();
  #seq = 0n;
  #declineNext: string | null = null;

  readonly #deals = new DevLedgerDeals();
  /** Its rooms, and its turn. */
  readonly rooms: DevLedgerRooms;
  /** When true, every call reports `unavailable` (outage simulation). */
  offline = false;
  /** When false, an address that is not there stays missing.  In dev the first
   *  lookup registers and funds an account, because nobody bridges money to an
   *  in-memory ledger. */
  createOnLookup = true;
  /** The last entry that is final; null while every entry is, at once. */
  finalSeq: bigint | null = null;

  /** `clock`: the turns that pass by themselves; without one, time stands still
   *  until `rooms.skip`. */
  constructor(clock?: () => bigint) {
    this.rooms = new DevLedgerRooms(this.#deals, clock);
  }

  // --- Controls -------------------------------------------------------------

  /** Make the ledger decline the next action it sees. */
  declineNext(reason: string): void {
    this.#declineNext = reason;
  }

  /** L1 takes the last action out of the log, and has something else there. */
  takeBackLast(): void {
    const at = this.#events.findIndex((event) => event.seq === `${this.#seq}`);
    for (const { type, payload } of this.#events.splice(at)) {
      const { actor, resource, oldValue, oldNonce } = payload;
      const account = this.#account(`${actor}`);
      if (type === 'balanceChanged') {
        this.#balances.set(`${actor}/${resource}`, BigInt(`${oldValue}`));
      } else if (type === 'nonceAdvanced' && account !== undefined) {
        account.nextNonce = BigInt(`${oldNonce}`);
      }
    }
    // The gateway keeps an answer for a shorter time than L1 needs.
    this.#verdicts.clear();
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

  #pay({ from, resource, credits }: LedgerPayment) {
    return credits
      .filter(({ amount }) => amount > 0n)
      .flatMap(({ recipient, amount }) => [
        this.#move(from, resource, -amount),
        this.#move(recipient, resource, amount),
      ]);
  }

  /** What was read, and whether L1 can still take back what wrote it. */
  #marked<T extends object>(
    value: T | null,
    key: string,
  ): GatewayRead<T & { confirming: boolean }> {
    if (value === null) return { kind: 'missing' };
    const changed = this.#changed.get(key) ?? 0n;
    return {
      kind: 'ok',
      value: { ...value, confirming: this.finalSeq !== null && this.finalSeq < changed },
    };
  }

  #account(actorId: string): FakeAccount | undefined {
    return [...this.#accounts.values()].find((account) => account.actorId === actorId);
  }

  /** What the ledger's rules say: why an action is refused, or the payment it
   *  makes, if any.  Its room or its deal has changed then. */
  #judge(
    { action, signer, nonce, limits }: LedgerUnsignedAction,
    account: FakeAccount | undefined,
  ): string | LedgerPayment | null {
    if (account === undefined) return 'unknown signer';
    if (nonce !== account.nextNonce) return 'NotAdmissible';
    if (limits.maxCharge < DEV_CHARGE || limits.lastTurn < this.rooms.turn) return 'PastLimits';
    const canPay = ({ from, resource, credits }: LedgerPayment) =>
      this.#held(from, resource) >= credits.reduce((sum, { amount }) => sum + amount, 0n);
    if (action.kind === 'transfer') {
      if (action.sender !== signer) return 'not the sender';
      const payment = {
        from: account.actorId,
        resource: `${action.resource}`,
        credits: [{ recipient: `${action.recipient}`, amount: action.amount }],
      };
      return canPay(payment) ? payment : 'insufficient balance';
    }
    if (isDealAction(action)) {
      return this.#deals.apply(this.rooms.turn, account.actorId, action, canPay);
    }
    return 'room' in action
      ? this.rooms.apply(account.actorId, action, canPay)
      : 'unsupported action';
  }

  /** The kernel's check and step: null when the action was applied. */
  #apply(signed: LedgerUnsignedAction): string | null {
    const { action, signer, nonce } = signed;
    const account = this.#account(signer.toString());
    const payment = this.#judge(signed, account);
    if (typeof payment === 'string') return payment;
    if (account === undefined) return 'unknown signer';
    for (const [of, number] of [
      ['room', 'proposal'],
      ['payer', 'deal'],
      ['pool', 'place'],
    ] as const) {
      const fields: Partial<Record<string, unknown>> = action;
      if (fields[number] !== undefined) {
        this.#changed.set(`${of} ${fields[of]}/${fields[number]}`, this.#seq + 1n);
      }
    }
    const event = ledgerEventOf(action, account.actorId);
    account.nextNonce += 1n;
    this.append(
      ...(payment === null ? [] : this.#pay(payment)),
      ...(event === null ? [] : [event]),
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
    const { signer, nonce } = args.signedAction;
    if (nonce < (this.#account(`${signer}`)?.nextNonce ?? 0n)) return { kind: 'nonce_spent' };
    const refused = this.#declineNext ?? this.#apply(args.signedAction);
    this.#declineNext = null;
    const result: GatewaySubmitResult =
      refused === null
        ? { kind: 'accepted', seq: `${this.#seq}` }
        : { kind: 'declined', reason: refused };
    this.#verdicts.set(args.idempotencyKey, result);
    return result;
  }

  async checkAction(action: LedgerUnsignedAction): Promise<GatewayRead<GatewayOutlook>> {
    if (this.offline) return OFFLINE;
    const verdict = this.rooms.tried(() => this.#judge(action, this.#account(`${action.signer}`)));
    const runs = typeof verdict !== 'string';
    const text = runs
      ? 'The dev ledger takes this action.'
      : `The dev ledger refuses this action: ${verdict}.`;
    const condition = { name: 'devLedger', text, holds: runs, values: [], change: [] };
    return { kind: 'ok', value: { runs, conditions: [condition] } };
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

  async getLimits(): Promise<GatewayRead<GatewayLimits>> {
    if (this.offline) return OFFLINE;
    const { turn } = this.rooms;
    const lastTurn = `${turn + DEV_TURNS_AHEAD}`;
    return { kind: 'ok', value: { turn: `${turn}`, maxCharge: `${2n * DEV_CHARGE}`, lastTurn } };
  }

  async getRoom(room: string): Promise<GatewayRead<GatewayRoom>> {
    if (this.offline) return OFFLINE;
    const value = this.rooms.room(room);
    return value === null ? { kind: 'missing' } : { kind: 'ok', value };
  }

  async getProposal(room: string, proposal: string): Promise<GatewayRead<GatewayProposal>> {
    if (this.offline) return OFFLINE;
    return this.#marked(this.rooms.proposal(room, proposal), `room ${room}/${proposal}`);
  }

  async getDeal(payer: string, deal: string): Promise<GatewayRead<GatewayDeal>> {
    if (this.offline) return OFFLINE;
    return this.#marked(this.#deals.deal(this.rooms.turn, payer, deal), `payer ${payer}/${deal}`);
  }

  async getJury(payer: string, deal: string): Promise<GatewayRead<GatewayJury>> {
    if (this.offline) return OFFLINE;
    const value = this.#deals.jury(this.rooms.turn, payer, deal);
    return value === null ? { kind: 'missing' } : { kind: 'ok', value };
  }

  async getJuryPool(pool: string): Promise<GatewayRead<GatewayJuryPool>> {
    if (this.offline) return OFFLINE;
    const value = this.#deals.pool(pool);
    return value === null ? { kind: 'missing' } : { kind: 'ok', value };
  }

  async getJuryPlace(pool: string, place: string): Promise<GatewayRead<GatewayJuryPlace>> {
    if (this.offline) return OFFLINE;
    return this.#marked(this.#deals.place(pool, place), `pool ${pool}/${place}`);
  }

  async getEvents(sinceSeq: string | null, limit: number): Promise<GatewayEventsResult> {
    if (this.offline) return OFFLINE;
    const since = BigInt(sinceSeq ?? '0');
    const final = this.finalSeq ?? this.#seq;
    const waiting = this.#events.filter((e) => BigInt(e.seq) > since && BigInt(e.seq) <= final);
    // The page runs to the end of the log entry that reaches the limit.
    const last = waiting[limit - 1]?.seq ?? waiting.at(-1)?.seq ?? since.toString();
    const events = waiting.filter((e) => BigInt(e.seq) <= BigInt(last));
    return {
      kind: 'events',
      events: structuredClone(events),
      nextCursor: last,
      hasMore: events.length < waiting.length,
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

type Failure = { kind: 'unavailable' | 'mismatch'; detail: string };

const describe = (error: unknown): string => (error instanceof Error ? error.message : 'unknown');

export class HttpKnomosisGateway implements KnomosisGateway {
  readonly #options: Required<HttpGatewayOptions>;
  #confirmedAt: number | null = null;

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
   * ledger (LI.5); null when it does.  A match is remembered for
   * `infoRecheckMs`; an outage or a mismatch never is, so the next call asks
   * again.
   */
  async #confirm(): Promise<Failure | null> {
    const known = this.#confirmedAt;
    if (known !== null && Date.now() - known < this.#options.infoRecheckMs) return null;
    this.#confirmedAt = null;
    const unavailable = (detail: string): Failure => ({
      kind: 'unavailable',
      detail: `gateway info: ${detail}`,
    });
    const mismatch = (detail: string): Failure => ({ kind: 'mismatch', detail });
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
    this.#confirmedAt = Date.now();
    return null;
  }

  async submitAction(args: {
    signedAction: LedgerSignedAction;
    idempotencyKey: string;
  }): Promise<GatewaySubmitResult> {
    const failure = await this.#confirm();
    if (failure !== null) return failure;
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
      if (verdict != null && verdict.seq !== null) return { kind: 'accepted', seq: verdict.seq };
      if (verdict?.verdict === 'NotAdmissible') {
        if (verdict.reason === 'NonceSpent') return { kind: 'nonce_spent' };
        return { kind: 'declined', reason: verdict.reason ?? 'not admissible' };
      }
      if (verdict?.verdict === 'ParseError') {
        return { kind: 'declined', reason: 'the ledger could not read it' };
      }
      // Busy, or an answer that cannot be read.  Either way the action may
      // still apply, so it is asked for again under the same key.
      return { kind: 'unavailable', detail: verdict?.verdict ?? 'unreadable verdict' };
    }
    // The gateway read the request and refused its form: asking again with the
    // same bytes cannot help.
    if ([400, 413, 415, 422].includes(response.status)) {
      return { kind: 'declined', reason: `the gateway could not read it (${response.status})` };
    }
    return { kind: 'unavailable', detail: `gateway status ${response.status}` };
  }

  checkAction(action: LedgerUnsignedAction): Promise<GatewayRead<GatewayOutlook>> {
    const signature = new Uint8Array(65); // which the ledger does not look at here
    return this.#read('/v1/actions/check', gatewayOutlookSchema, {
      signedAction: Buffer.from(encodeLedgerSignedAction({ ...action, signature })).toString(
        'base64',
      ),
      encoding: 'cbe',
    });
  }

  /** What is there, or the answer to the question that `body` asks. */
  async #read<T>(path: string, schema: z.ZodType<T>, body?: unknown): Promise<GatewayRead<T>> {
    const failure = await this.#confirm();
    if (failure !== null) return { kind: 'unavailable', detail: failure.detail };
    const response = await this.#request(body === undefined ? 'GET' : 'POST', path, { body });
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

  getLimits(): Promise<GatewayRead<GatewayLimits>> {
    return this.#read('/v1/limits', gatewayLimitsSchema);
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

  getDeal(payer: string, deal: string): Promise<GatewayRead<GatewayDeal>> {
    return this.#read(`/v1/deals/${payer}/${deal}`, gatewayDealSchema);
  }

  getJury(payer: string, deal: string): Promise<GatewayRead<GatewayJury>> {
    return this.#read(`/v1/deals/${payer}/${deal}/jury`, gatewayJurySchema);
  }

  getJuryPool(pool: string): Promise<GatewayRead<GatewayJuryPool>> {
    return this.#read(`/v1/juries/${pool}`, gatewayJuryPoolSchema);
  }

  getJuryPlace(pool: string, place: string): Promise<GatewayRead<GatewayJuryPlace>> {
    return this.#read(`/v1/juries/${pool}/places/${place}`, gatewayJuryPlaceSchema);
  }

  async getEvents(sinceSeq: string | null, limit: number): Promise<GatewayEventsResult> {
    const failure = await this.#confirm();
    if (failure !== null) return { kind: 'unavailable', detail: failure.detail };
    const response = await this.#request(
      'GET',
      `/v1/events?since=${encodeURIComponent(sinceSeq ?? '0')}&limit=${limit}`,
    );
    if ('error' in response) return { kind: 'unavailable', detail: response.error };
    if (response.status !== 200) {
      return { kind: 'unavailable', detail: `gateway status ${response.status}` };
    }
    const page = this.#parse(gatewayEventPageSchema, response.text);
    if (page === null) return { kind: 'unavailable', detail: 'unreadable event page' };
    return { kind: 'events', ...page };
  }
}
