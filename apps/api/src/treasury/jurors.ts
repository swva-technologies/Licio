// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Licio's pool of jurors on the ledger (docs/planning/25-deals-and-juries.md).
//
// One person has one place, which is why Licio keeps the list: it is the one that
// checks who people are.  Somebody asks with one wallet; the sweep then has the
// registrar give the account a place, and end it when they leave, unlink the
// wallet or no longer meet the bar for governance.  `wanted` is the person's wish
// and the ledger has the place, so a sweep that stops half-way goes on where it
// was.

import { JURY_TURNS, PLACE_FREE_TURNS, STANDING_TURNS } from '@licio/governance';
import type { JurorStatus } from '@licio/shared';
import type { GatewayJuryPlace } from '../knomosis/gateway-schemas.js';
import { KNOMOSIS_PIN, type PinnedDeployment } from '../knomosis/pin.js';
import type { GovernanceProposalRecord } from '../knomosis/stores.js';
import { gatewayDeployment } from '../knomosis/wiring.js';
import { type DealDeps, isoAt, ownsAccount, readHeld, sideOfUser } from './deals.js';
import { ledgerAccountOf } from './ledger-effect.js';
import { type TreasuryGovernanceError, tgErr } from './profile.js';
import type { Registrar } from './registrar.js';
import type { JurorRecord } from './stores.js';
import { activeWallet, walletFor } from './wallets.js';

export interface JurorDeps extends DealDeps {
  registrar: Registrar;
  /** Shorten what a side wrote, or null when no machine is there to do it. */
  shortenCaseFile: (input: {
    ref: string;
    roomId: string;
    title: string;
    body: string;
  }) => Promise<string | null>;
}

/** The deployment whose pool Licio keeps, if there is one. */
export function juryDeployment():
  | (PinnedDeployment & { jury_pool: NonNullable<PinnedDeployment['jury_pool']> })
  | null {
  const deployment = gatewayDeployment(KNOMOSIS_PIN.deployments);
  const { jury_pool } = deployment ?? {};
  return deployment == null || jury_pool === undefined ? null : { ...deployment, jury_pool };
}

/** By then the ledger has the registrar's last request for a row, or never takes
 *  it: a signed action ends long before. */
const SETTLED_MS = 86_400_000;

const noPool = (): TreasuryGovernanceError =>
  tgErr(409, 'no_jury_pool', 'There is no pool of jurors on this ledger.');

/** Why this person may not be a juror, or null. */
async function jurorObjection(deps: JurorDeps, userId: string): Promise<string | null> {
  return (await deps.governanceEligibility(userId))?.message ?? null;
}

/** Ask to be a juror with one wallet.  The sweep takes the place. */
export async function registerJuror(
  deps: JurorDeps,
  input: { userId: string; walletAccountId: string; actor: string },
): Promise<TreasuryGovernanceError | { ok: true }> {
  const deployment = juryDeployment();
  if (deployment === null) return noPool();
  const { userId } = input;
  const wallet = await walletFor(deps, input);
  if (wallet === null) return tgErr(403, 'wallet_not_active', 'The selected wallet is not active.');
  const objection = await jurorObjection(deps, userId);
  if (objection !== null) return tgErr(403, 'juror_ineligible', objection);
  const account = await ledgerAccountOf(deps.gateway(), input.actor);
  if (!account.ok) return account;
  const row = await deps.jurors.request({
    jurorId: deps.uuid(),
    deploymentId: deployment.deployment_id,
    userId,
    walletAccountId: wallet.walletAccountId,
    actorId: account.account.actorId,
    wanted: true,
    place: null,
    toldOf: [],
    updatedAt: new Date(deps.now()).toISOString(),
  });
  return row === null
    ? tgErr(409, 'juror_exists', 'One person has one place; leave with the other wallet first.')
    : { ok: true };
}

/** Ask to leave.  Cases that are open can still draw the juror until they end. */
export async function withdrawJuror(deps: JurorDeps, userId: string): Promise<void> {
  const deployment = juryDeployment();
  if (deployment === null) return;
  await deps.jurors.withdraw(deployment.deployment_id, userId, new Date(deps.now()).toISOString());
}

const has = (place: GatewayJuryPlace | null, juror: JurorRecord): boolean =>
  place?.juror === juror.actorId && place.left === null;

/** Where somebody stands as a juror, and what they are asked to decide. */
export async function jurorStatus(
  deps: JurorDeps,
  userId: string,
): Promise<TreasuryGovernanceError | { ok: true; status: Omit<JurorStatus, 'sides'> }> {
  const deployment = juryDeployment();
  if (deployment === null) return noPool();
  // The first row is the wish; the others are of wallets used before, which can
  // still have cases.
  const rows = await deps.jurors.listByUser(deployment.deployment_id, userId);
  const row = rows[0] ?? null;
  const gateway = deps.gateway();
  const limits = await gateway?.getLimits();
  if (gateway === null || limits?.kind !== 'ok') {
    return tgErr(503, 'gateway_unavailable', 'The Knomosis ledger is not available.');
  }
  const pool = deployment.jury_pool.number;
  const read = row?.place == null ? null : await gateway.getJuryPlace(pool, row.place);
  const place = read?.kind === 'ok' ? read.value : null;
  const seated = row !== null && has(place, row);
  const state = row?.wanted ? (seated ? 'juror' : 'joining') : seated ? 'leaving' : 'none';
  const cases: JurorStatus['cases'] = [];
  const ids = new Set(rows.flatMap((one) => one.toldOf).map((key) => key.split('/')[0] ?? ''));
  for (const id of ids) {
    const held = await readHeld(deps, await deps.proposals.getById(id));
    if (held === null || held === 'unavailable' || held.deal === null) continue;
    const { deal, jury, proposal } = held;
    const round = deal.appeal ?? deal.jury;
    const seat = jury?.seats.find(
      ({ juror, vote }) => vote === null && rows.some((one) => one.actorId === juror),
    );
    if (jury === null || round === null || seat === undefined || deal.closing !== null) continue;
    if ((await sideOfUser(deps, held.terms, userId)) !== null) continue;
    cases.push({
      proposal_id: proposal.proposalId,
      title: proposal.title,
      asset: held.asset,
      pay: `${jury.pay}`,
      decide_before: isoAt(deps, deal.turn, round.start + JURY_TURNS),
    });
  }
  return {
    ok: true,
    status: {
      state,
      drawn_from:
        state === 'juror' && place !== null
          ? isoAt(deps, BigInt(limits.value.turn), place.since + STANDING_TURNS)
          : null,
      ineligible_reason: await jurorObjection(deps, userId),
      cases,
    },
  };
}

// ---------------------------------------------------------------------------
// The sweep
// ---------------------------------------------------------------------------

/** Keep the pool as the rows say, and tell drawn jurors of their cases.  One
 *  row's failure does not hold up the others. */
export async function syncJurors(
  deps: JurorDeps,
  onError: (error: unknown) => void,
): Promise<void> {
  const deployment = juryDeployment();
  if (deployment === null) return;
  await syncPlaces(deps, deployment, onError);
  await syncCases(deps, deployment.deployment_id, onError);
}

async function syncPlaces(
  deps: JurorDeps,
  deployment: NonNullable<ReturnType<typeof juryDeployment>>,
  onError: (error: unknown) => void,
): Promise<void> {
  const gateway = deps.gateway();
  const { number, largest_deal, most_open } = deployment.jury_pool;
  const keeper = await deps.registrar.account();
  const pool = await gateway?.getJuryPool(number);
  const limits = await gateway?.getLimits();
  if (gateway === null || keeper === null || !pool || pool.kind === 'unavailable') return;
  if (limits?.kind !== 'ok') return;
  if (pool.kind === 'missing') {
    await deps.registrar.openPool({ pool: number, largestDeal: largest_deal, mostOpen: most_open });
    return;
  }
  if (pool.value.keeper !== keeper) {
    deps.alert('treasury.jury.pool_of_another', { pool: number, keeper: pool.value.keeper });
    return;
  }
  const turn = BigInt(limits.value.turn);
  const read = async (place: string | null): Promise<GatewayJuryPlace | null> => {
    const answer = place === null ? null : await gateway.getJuryPlace(number, place);
    if (answer?.kind === 'unavailable') throw new Error('the pool of jurors could not be read');
    return answer?.kind === 'ok' ? answer.value : null;
  };
  let next = pool.value.places;
  const isFree = (place: GatewayJuryPlace): boolean =>
    place.left !== null && place.left + PLACE_FREE_TURNS <= turn;
  const joining: JurorRecord[] = [];
  /** The places that somebody else can have, as the ledger says: a row that
   *  remembers one may be long gone.  One that was asked for already is not free. */
  const freePlaces = async (): Promise<string[]> => {
    const asked = new Set(joining.map((row) => row.place));
    const found: string[] = [];
    for (let at = 0n; at < next && found.length < joining.length; at += 1n) {
      if (asked.has(`${at}`)) continue;
      const place = await read(`${at}`);
      if (place !== null && isFree(place)) found.push(`${at}`);
    }
    return found;
  };
  for (const row of await deps.jurors.listAll(deployment.deployment_id)) {
    try {
      const place = await read(row.place);
      const wanted = await admitted(deps, row);
      if (wanted && !has(place, row)) joining.push(row);
      if (!wanted && has(place, row)) {
        await deps.registrar.setPlace({ pool: number, place: row.place ?? '', juror: '0' });
      }
      if (row.wanted || has(place, row)) continue;
      // Until somebody else can have the place, its juror may have open cases.
      if (place?.juror === row.actorId && !isFree(place)) continue;
      // A place that was asked for just before may still be on its way to the
      // ledger, and only this row says whose it is.
      if (row.place !== null && Date.parse(row.updatedAt) + SETTLED_MS > deps.now()) continue;
      await deps.jurors.delete(row.jurorId);
    } catch (error) {
      onError(error);
    }
  }
  const free = joining.length === 0 ? [] : await freePlaces();
  for (const row of joining) {
    try {
      // The number asked for last time, while it can still be the row's: were the
      // first request only slow, a second number would be a second place.
      const asked = await read(row.place);
      const again =
        row.place !== null && (asked === null ? BigInt(row.place) >= next : isFree(asked));
      const place = again && row.place !== null ? row.place : (free.shift() ?? `${next}`);
      if (!(await deps.jurors.claimPlace(row.jurorId, row.place, place))) continue;
      const verdict = await deps.registrar.setPlace({ pool: number, place, juror: row.actorId });
      if (verdict === 'unavailable') return;
      if (verdict === 'accepted' && BigInt(place) === next) next += 1n;
    } catch (error) {
      onError(error);
    }
  }
}

async function admitted(deps: JurorDeps, row: JurorRecord): Promise<boolean> {
  if (!row.wanted || row.userId === null) return false;
  const denial = await deps.governanceEligibility(row.userId);
  // Not knowing is no reason to write: a place that is taken away and given back
  // starts its four weeks again.
  if (denial?.code === 'eligibility_unavailable') throw new Error(denial.message);
  if (denial !== null) return false;
  if ((await activeWallet(deps, row.walletAccountId, row.userId)) === null) return false;
  const owns = await ownsAccount(deps, row.userId, row.actorId);
  if (owns === 'unavailable') throw new Error('a juror’s account could not be read');
  return owns;
}

/** Tell jurors of the cases they have not been told of, and shorten the files. */
async function syncCases(
  deps: JurorDeps,
  deploymentId: string,
  onError: (error: unknown) => void,
): Promise<void> {
  const drawn = new Map<string, string[]>();
  for (const proposal of await deps.proposals.listOpenDeals()) {
    const held = await readHeld(deps, proposal);
    // Without an answer nobody's cases are known, so nothing is written.
    if (held === 'unavailable') return;
    if (held?.jury?.random == null || held.deal?.closing !== null) continue;
    const key = `${proposal.proposalId}/${held.jury.onAppeal ? 'appeal' : 'jury'}`;
    for (const { juror, vote } of held.jury.seats) {
      if (juror !== null && vote === null) drawn.set(juror, [...(drawn.get(juror) ?? []), key]);
    }
    try {
      await shortenFiles(deps, proposal);
    } catch (error) {
      onError(error);
    }
  }
  for (const row of await deps.jurors.listAll(deploymentId)) {
    const cases = drawn.get(row.actorId) ?? [];
    const news = cases.filter((key) => !row.toldOf.includes(key));
    if (news.length === 0 && cases.length === row.toldOf.length) continue;
    try {
      await deps.jurors.setToldOf(row.jurorId, cases);
      if (news.length > 0 && row.userId !== null) await deps.notifyUser(row.userId);
    } catch (error) {
      onError(error);
    }
  }
}

async function shortenFiles(deps: JurorDeps, proposal: GovernanceProposalRecord): Promise<void> {
  const { proposalId, roomId, title } = proposal;
  for (const { side, body, summary, filed } of await deps.dealFiles.list(proposalId)) {
    if (!filed || summary !== null || body === '') continue;
    const short = await deps.shortenCaseFile({ ref: `${proposalId}/${side}`, roomId, title, body });
    // An empty one says that it was tried: the jurors then read the file itself.
    await deps.dealFiles.setSummary(proposalId, side, short ?? '');
  }
}
