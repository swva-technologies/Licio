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

import { drawTurn, dutyDay, dutyDayOf, jurySize, STANDING_TURNS } from '@licio/governance';
import type { JurorStatus } from '@licio/shared';
import type { GatewayDeal, GatewayJuryPlace } from '../knomosis/gateway-schemas.js';
import { KNOMOSIS_PIN, type PinnedDeployment } from '../knomosis/pin.js';
import type { GovernanceProposalRecord } from '../knomosis/stores.js';
import { gatewayDeployment } from '../knomosis/wiring.js';
import { type DealDeps, isoAt, keepRuling, readHeld, sideOfUser, votingEnds } from './deals.js';
import { dutyObjection, type JuryDutyDeps, jurorService, syncDuty } from './jury-duty.js';
import { ledgerAccountOf } from './ledger-effect.js';
import { type TreasuryGovernanceError, tgErr } from './profile.js';
import type { Registrar } from './registrar.js';
import type { JurorRecord } from './stores.js';
import { keepsAccount, walletFor } from './wallets.js';

export interface JurorDeps extends DealDeps, JuryDutyDeps {
  registrar: Registrar;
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
  const barred = await dutyObjection(deps, userId);
  if (barred !== null) return barred;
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
  if (row !== null) return { ok: true };
  const exists = 'One person has one place; leave with the other wallet first.';
  // Or the place was ended just now.
  return (await dutyObjection(deps, userId)) ?? tgErr(409, 'juror_exists', exists);
}

/** Ask to leave.  Cases that are open can still draw the juror until they end. */
export async function withdrawJuror(deps: JurorDeps, userId: string): Promise<void> {
  const deployment = juryDeployment();
  if (deployment === null) return;
  await deps.jurors.withdraw(deployment.deployment_id, userId, new Date(deps.now()).toISOString());
}

const has = (place: GatewayJuryPlace | null, juror: JurorRecord): boolean =>
  place?.juror === juror.actorId && place.left === null && place.removed === null;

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
  const told = rows.flatMap((one) => one.toldOf).filter((key) => !isDutyKey(key));
  const ids = new Set(told.map((key) => key.split('/')[0] ?? ''));
  for (const id of ids) {
    const held = await readHeld(deps, await deps.proposals.getById(id));
    if (held === null || held === 'unavailable' || held.deal === null) continue;
    const { deal, jury, proposal } = held;
    const ends = votingEnds(held);
    const seat = jury?.seats.find(
      ({ juror, vote }) => vote === null && rows.some((one) => one.actorId === juror),
    );
    if (jury === null || ends === null || seat === undefined) continue;
    if ((await sideOfUser(deps, held.terms, userId)) !== null) continue;
    cases.push({
      proposal_id: proposal.proposalId,
      title: proposal.title,
      asset: held.asset,
      pay: `${jury.pay}`,
      decide_before: isoAt(deps, deal.turn, ends),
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
      service: await jurorService(deps, userId),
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
  const { number, asset, largest_deal } = deployment.jury_pool;
  const keeper = await deps.registrar.account();
  const pool = await gateway?.getJuryPool(number);
  if (gateway === null || keeper === null || !pool || pool.kind === 'unavailable') return;
  if (pool.kind === 'missing') {
    const resource = deployment.resources[asset];
    if (resource === undefined) throw new Error(`the ledger has no number for ${asset}`);
    await deps.registrar.openPool({ pool: number, resource, largestDeal: largest_deal });
    return;
  }
  const { places } = pool.value;
  if (pool.value.keeper !== keeper) {
    deps.alert('treasury.jury.pool_of_another', { pool: number, keeper: pool.value.keeper });
    return;
  }
  const read = async (place: string | null): Promise<GatewayJuryPlace | null> => {
    const answer = place === null ? null : await gateway.getJuryPlace(number, place);
    if (answer?.kind === 'unavailable') throw new Error('the pool of jurors could not be read');
    return answer?.kind === 'ok' ? answer.value : null;
  };
  const joining: JurorRecord[] = [];
  const ended: { row: JurorRecord; place: GatewayJuryPlace | null }[] = [];
  let seated = 0n;
  for (const row of await deps.jurors.listAll(deployment.deployment_id)) {
    try {
      const place = await read(row.place);
      const wanted = await admitted(deps, row);
      if (has(place, row)) {
        if (wanted) seated += 1n;
        else await deps.registrar.setPlace({ pool: number, place: row.place ?? '', juror: '0' });
      } else if (wanted) joining.push(row);
      else if (!row.wanted) ended.push({ row, place });
    } catch (error) {
      onError(error);
    }
  }
  // A place is one juror's for good, so a pool wears out: a draw that falls on an
  // empty place is lost.  Then the deployment needs the next pool.
  if (places >= jurySize(true) && 5n * (places - seated) > places) {
    deps.alert('treasury.jury.pool_worn', {
      pool: number,
      places: `${places}`,
      seated: `${seated}`,
    });
  }
  await join(deps, number, places, joining, onError);
  await forget(deps, ended, onError);
}

/** Ask for the pool's next places. */
async function join(
  deps: JurorDeps,
  pool: string,
  places: bigint,
  joining: readonly JurorRecord[],
  onError: (error: unknown) => void,
): Promise<void> {
  let next = places;
  // A request of a sweep before may still be on its way to the ledger.  Then the
  // row keeps the number it asked for: another would be a second place.
  const pending = ({ place, updatedAt }: JurorRecord): bigint | null =>
    place !== null && BigInt(place) >= places && Date.parse(updatedAt) + SETTLED_MS > deps.now()
      ? BigInt(place)
      : null;
  const queue = joining.map((row) => ({ row, asked: pending(row) }));
  const last = BigInt(Number.MAX_SAFE_INTEGER);
  queue.sort((a, b) => Number((a.asked ?? last) - (b.asked ?? last)));
  for (const { row, asked } of queue) {
    try {
      const number = asked ?? next;
      const place = `${number}`;
      const now = new Date(deps.now()).toISOString();
      if (!(await deps.jurors.claimPlace(row.jurorId, row.place, place, now))) continue;
      const verdict = await deps.registrar.setPlace({ pool, place, juror: row.actorId });
      if (verdict === 'unavailable') return;
      if (number >= next && (verdict === 'accepted' || asked !== null)) next = number + 1n;
    } catch (error) {
      onError(error);
    }
  }
}

/** Remove the rows of jurors who are gone.  Who had a place when a deal was opened
 *  can be drawn for it until it is closed, and only the row says whose the account is. */
async function forget(
  deps: JurorDeps,
  ended: readonly { row: JurorRecord; place: GatewayJuryPlace | null }[],
  onError: (error: unknown) => void,
): Promise<void> {
  if (ended.length === 0) return;
  let oldest: bigint | null = null;
  for (const proposal of await deps.proposals.listOpenDeals()) {
    const held = await readHeld(deps, proposal);
    if (held === 'unavailable') return;
    const opened = held?.deal?.opened;
    if (opened !== undefined && (oldest === null || opened < oldest)) oldest = opened;
  }
  for (const { row, place } of ended) {
    try {
      const gone = place?.juror === row.actorId ? (place.removed ?? place.left) : null;
      if (oldest !== null && (gone === null || oldest <= gone)) continue;
      // A place that was asked for just before may still be on its way.
      if (row.place !== null && Date.parse(row.updatedAt) + SETTLED_MS > deps.now()) continue;
      await deps.jurors.delete(row.jurorId);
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
  return denial === null && (await keepsAccount(deps, row, row.userId)) !== null;
}

/** What a juror was told about a duty day, among the cases: that it is open, and
 *  that it is nearly over. */
const dutyKey = (week: number, last: boolean): string => `duty/${week}${last ? '/last' : ''}`;
const isDutyKey = (key: string): boolean => key.startsWith('duty/');
/** How long before a duty day ends a juror is told again. */
const REMINDER_MS = 12 * 3_600_000;

/** Tell jurors of the cases they have not been told of, shorten the files, and go
 *  through the week. */
async function syncCases(
  deps: JurorDeps,
  deploymentId: string,
  onError: (error: unknown) => void,
): Promise<void> {
  const drawn = new Map<string, string[]>();
  const day = dutyDay(deps.now());
  const open = day.opens <= deps.now();
  // The duty day that is open, or else the last one.
  const opened = dutyDayOf(open ? day.week : day.week - 1).opens;
  const overdue = new Set<string>();
  const rows = await deps.jurors.listAll(deploymentId);
  for (const proposal of await deps.proposals.listOpenDeals()) {
    const held = await readHeld(deps, proposal);
    // Without an answer nobody's cases are known, so nothing is written.
    if (held === 'unavailable') return;
    const seats = held?.jury?.seats ?? [];
    try {
      const people = rows.filter((row) => seats.some(({ juror }) => juror === row.actorId));
      const userIds = people.flatMap(({ userId }) => userId ?? []);
      await deps.duty.addDraws(proposal.proposalId, userIds);
      if (held?.deal) await keepRuling(deps, proposal.proposalId, held.deal);
    } catch (error) {
      onError(error);
    }
    if (held?.jury?.random == null || held.deal === null || held.deal.closing !== null) continue;
    const key = `${proposal.proposalId}/${held.jury.onAppeal ? 'appeal' : 'jury'}`;
    const { deal, jury } = held;
    const round = deal.appeal ?? deal.jury;
    const early =
      round !== null &&
      round.decided === null &&
      Date.parse(isoAt(deps, deal.turn, drawTurn(round.start))) < opened;
    for (const { juror, vote, seat } of jury.seats) {
      if (juror === null || vote !== null) continue;
      drawn.set(juror, [...(drawn.get(juror) ?? []), key]);
      // The seats after the first ones open later, so those jurors had less time.
      if (early && BigInt(seat) < jurySize(jury.onAppeal)) overdue.add(juror);
    }
    try {
      await shortenFiles(deps, proposal, deal);
    } catch (error) {
      onError(error);
    }
  }
  const busy = await syncDuty(deps, deploymentId, overdue, onError);
  for (const row of await deps.jurors.listAll(deploymentId)) {
    const cases = drawn.get(row.actorId) ?? [];
    if (row.userId !== null && row.wanted && busy.has(row.userId)) {
      cases.push(dutyKey(day.week, false));
      if (day.closes - deps.now() < REMINDER_MS) cases.push(dutyKey(day.week, true));
    }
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

/** Shorten what the sides wrote, and keep their offers: the ledger forgets a deal
 *  that is closed, and a dispute that is over is practice for others later. */
async function shortenFiles(
  deps: JurorDeps,
  proposal: GovernanceProposalRecord,
  deal: GatewayDeal,
): Promise<void> {
  const { proposalId, roomId, title } = proposal;
  for (const { side, body, summary, filed } of await deps.dealFiles.list(proposalId)) {
    const offer = side === 'payer' ? deal.payerOffer : deal.payeeOffer;
    if (!filed || summary !== null || body === '' || offer === null) continue;
    const short = await deps.shortenCaseFile({ ref: `${proposalId}/${side}`, roomId, title, body });
    // An empty one says that it was tried: the jurors then read the file itself.
    await deps.dealFiles.setSummary(proposalId, side, short ?? '', `${offer}`);
  }
}
