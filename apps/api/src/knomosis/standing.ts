// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-L.3.6a — the RANKING-FIREWALLED Knomosis standing-read client (gateway
// plan G1: read-only, no key custody, no write risk).  Standing (balances /
// budget) is resolved per SELECTED LINKED WALLET (`wallet_account_id`, with
// ownership verified — never a bare account address, so a user's other
// wallets' standing is never returned), validated through zod (the gateway
// client), tagged with the ledger position it was read at, and consumed
// STRICTLY inside the knomosis bounded context (governance weight, treasury
// views, action eligibility).
//
// DOCTRINE (ABSOLUTE — SPEC §17.1 boundary 1; WS-M invariant 4): no value
// returned here may reach any ranking, search, notification, trend, or
// recommendation feature, and no topic/content-access or posting-eligibility
// path may read it — a user without holdings keeps full social participation.
// Structural enforcement: the WS-D.3.2 isolation test covers the standing
// tables; the WS-I.2.1b financial denylist rejects any attempt to register a
// standing value as a ranking feature; and a static import-graph test asserts
// no ranking/feed/search/notification/forum-eligibility module imports this
// file.  Reads are withheld when the crypto flag is off and under the
// wallet-connection kill switch; a gateway failure degrades to "standing
// unavailable" — never open.

import { createHash } from 'node:crypto';
import { canonicalJson } from '@licio/shared';
import type { PwattConfigStore } from '../events/stores.js';
import type { GatewayBalances, GatewayBudget, GatewayRead, KnomosisGateway } from './gateway.js';
import { killSwitchDecision } from './killswitch.js';
import type { FinancialWalletStore, WalletActorMappingStore } from './stores.js';

export interface StandingDeps {
  wallets: FinancialWalletStore;
  actorMappings: WalletActorMappingStore;
  gateway: () => KnomosisGateway | null;
  configStore: PwattConfigStore;
  cryptoEnabled: () => boolean;
  regionForUser: (userId: string) => Promise<string | null>;
  log: (event: string, meta: Record<string, unknown>) => void;
}

export type StandingResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      code:
        | 'crypto_disabled'
        | 'kill_switch_active'
        | 'wallet_not_active'
        | 'no_actor_mapping'
        | 'standing_unavailable';
    };

async function resolveActor(
  deps: StandingDeps,
  userId: string,
  walletAccountId: string,
  deploymentId: string,
): Promise<{ ok: true; actorId: string } | Extract<StandingResult<never>, { ok: false }>> {
  // Fail-closed gates FIRST: flag, then the wallet-connection kill switch.
  if (!deps.cryptoEnabled()) return { ok: false, code: 'crypto_disabled' };
  const region = await deps.regionForUser(userId);
  const decision = await killSwitchDecision(deps.configStore, 'wallet_connection', { region });
  if (decision.engaged) return { ok: false, code: 'kill_switch_active' };

  // Ownership: the SELECTED wallet must belong to the caller and be active —
  // a mismatch is indistinguishable from absence (no cross-user oracle).
  const wallet = await deps.wallets.getById(walletAccountId);
  if (wallet === null || wallet.userId !== userId || wallet.unlinkState !== 'active') {
    return { ok: false, code: 'wallet_not_active' };
  }
  const mapping = await deps.actorMappings.get(walletAccountId, deploymentId);
  if (mapping === null) return { ok: false, code: 'no_actor_mapping' };
  return { ok: true, actorId: mapping.actorId };
}

interface StandingArgs {
  userId: string;
  walletAccountId: string;
  deploymentId: string;
}

async function readStanding<T>(
  deps: StandingDeps,
  args: StandingArgs,
  read: (gateway: KnomosisGateway, actorId: string) => Promise<GatewayRead<T>>,
): Promise<StandingResult<T>> {
  const actor = await resolveActor(deps, args.userId, args.walletAccountId, args.deploymentId);
  if (!actor.ok) return actor;
  const gateway = deps.gateway();
  if (gateway === null) return { ok: false, code: 'standing_unavailable' };
  const result = await read(gateway, actor.actorId);
  if (result.kind === 'ok') return { ok: true, value: result.value };
  deps.log('knomosis.standing.unavailable', {
    detail: result.kind === 'missing' ? 'the ledger has no such account' : result.detail,
  });
  return { ok: false, code: 'standing_unavailable' };
}

/** What the selected wallet's ledger account holds; an absent resource is none. */
export function readBalances(
  deps: StandingDeps,
  args: StandingArgs,
): Promise<StandingResult<GatewayBalances>> {
  return readStanding(deps, args, (gateway, actorId) => gateway.getBalances(actorId));
}

/** The action budget the selected wallet's ledger account has left. */
export function readBudget(
  deps: StandingDeps,
  args: StandingArgs,
): Promise<StandingResult<GatewayBudget>> {
  return readStanding(deps, args, (gateway, actorId) => gateway.getBudget(actorId));
}

/**
 * A SINGLE weak validator over BOTH standing dimensions the `/standing` response
 * carries, so a 304 is served only when NEITHER changed (WS-L.3.6a).
 */
export function composeStandingEtag(body: unknown): string {
  const digest = createHash('sha256').update(canonicalJson(body)).digest('base64url');
  return `W/"${digest.slice(0, 32)}"`;
}
