// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-M.3.2a — §17.7 action budgets over the pure @licio/governance math.
// Budgets are anti-spam CAPACITY, never a status or ranking asset: there is no
// transfer path (no such function exists anywhere), budget values never leave
// the knomosis bounded context, and the ranking feature store cannot reach
// this table (WS-D.3.2 isolation).  Charges are optimistic-CAS loops so a
// concurrent double-spend of the same units loses the write and re-reads.

import {
  type ActionBudgetRules,
  type BudgetState,
  chargeActionBudget,
  refillBudget,
} from '@licio/governance';
import type { ProposalBudget } from '@licio/shared';
import { type TreasuryGovernanceError, tgErr } from './profile.js';
import type { ActionBudgetRecord, ActionBudgetStore } from './stores.js';

export interface BudgetDeps {
  budgets: ActionBudgetStore;
  now: () => number;
  uuid: () => string;
}

const MAX_CAS_RETRIES = 8;

/** A CAS token that CHANGES on every successful write: two charges landing in
 *  the same millisecond would otherwise write an `updatedAt` equal to the one
 *  they both read, letting the second stale write satisfy the compare and
 *  double-spend the same starting balance. */
const nextCasToken = (nowMs: number, existing: ActionBudgetRecord | null): string =>
  new Date(
    existing === null ? nowMs : Math.max(nowMs, Date.parse(existing.updatedAt) + 1),
  ).toISOString();

/** The §17.7 default when the law-pack configures no budget rules: budgeted
 *  actions are FREE (a room without budget rules has no capacity mechanism),
 *  but the structure exists so enabling rules later needs no migration. */
export const NO_BUDGET_RULES: ActionBudgetRules = {
  costs: {},
  refill: { periodSeconds: 86_400, units: 0, max: 0 },
};

/** The action-type key a law pack prices opening a proposal under. */
export const PROPOSAL_SUBMISSION = 'proposal_submission';

/** What a member has before any refill that is due.  One who never spent
 *  anything starts at the refill maximum (full capacity). */
const budgetState = (
  existing: ActionBudgetRecord | null,
  rules: ActionBudgetRules,
  nowMs: number,
): BudgetState =>
  existing === null
    ? { availableUnits: rules.refill.max, lastRefillAtMs: nowMs }
    : {
        availableUnits: existing.availableUnits,
        lastRefillAtMs: Date.parse(existing.lastRefillAt),
      };

/**
 * Charge one budgeted action for a (room, user).  Atomic with acceptance by
 * CONTRACT: the caller charges FIRST and only proceeds on success, and the
 * charge itself is an optimistic-CAS loop (a lost race re-reads and retries,
 * so units are never double-spent or phantom-spent).
 */
export async function chargeRoomActionBudget(
  deps: BudgetDeps,
  input: { roomId: string; userId: string; actionType: string; rules: ActionBudgetRules },
): Promise<TreasuryGovernanceError | { ok: true; charged: number; remaining: number }> {
  const cost = input.rules.costs[input.actionType] ?? 0;
  if (cost === 0) return { ok: true, charged: 0, remaining: Number.MAX_SAFE_INTEGER };
  const actorKey = `user:${input.userId}`;
  for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
    const nowMs = deps.now();
    const existing = await deps.budgets.get(input.roomId, actorKey);
    const state = budgetState(existing, input.rules, nowMs);
    const result = chargeActionBudget(state, input.rules, input.actionType, nowMs);
    if (!result.ok) {
      return tgErr(
        409,
        'insufficient_budget',
        `This action costs ${result.required} budget units; ${result.available} available. ` +
          'Budget refills on the law-pack schedule.',
      );
    }
    const record: ActionBudgetRecord = {
      budgetId: existing?.budgetId ?? deps.uuid(),
      roomId: input.roomId,
      actorKey,
      availableUnits: result.state.availableUnits,
      lastRefillAt: new Date(result.state.lastRefillAtMs).toISOString(),
      rateLimitState: existing?.rateLimitState ?? null,
      updatedAt: nextCasToken(nowMs, existing),
    };
    const written = await deps.budgets.put(record, existing?.updatedAt ?? null);
    if (written !== null) {
      return { ok: true, charged: result.charged, remaining: result.state.availableUnits };
    }
  }
  return tgErr(409, 'budget_contended', 'The action budget is busy; please retry.');
}

/** Credit BACK a charge whose side effect turned out to be a duplicate
 *  (the idempotent-create race loser): CAS-guarded, capped at the refill max
 *  so a refund can never mint capacity beyond the budget ceiling. */
export async function refundActionBudget(
  deps: BudgetDeps,
  input: { roomId: string; userId: string; units: number; rules: ActionBudgetRules },
): Promise<void> {
  if (input.units <= 0) return;
  const actorKey = `user:${input.userId}`;
  for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
    const existing = await deps.budgets.get(input.roomId, actorKey);
    if (existing === null) return; // nothing was ever charged
    const written = await deps.budgets.put(
      {
        ...existing,
        availableUnits: Math.min(input.rules.refill.max, existing.availableUnits + input.units),
        updatedAt: nextCasToken(deps.now(), existing),
      },
      existing.updatedAt,
    );
    if (written !== null) return;
  }
}

/** What opening a proposal would take out of this member's budget (§17.7), or
 *  null where it is free. */
export async function proposalBudget(
  deps: BudgetDeps,
  input: { roomId: string; userId: string; rules: ActionBudgetRules },
): Promise<ProposalBudget | null> {
  const cost = input.rules.costs[PROPOSAL_SUBMISSION] ?? 0;
  if (cost === 0) return null;
  const nowMs = deps.now();
  const existing = await deps.budgets.get(input.roomId, `user:${input.userId}`);
  const state = refillBudget(budgetState(existing, input.rules, nowMs), input.rules, nowMs);
  return { cost, available_units: state.availableUnits };
}
