// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Held grants (docs/planning/25-deals-and-juries.md): a room's payout that the
// Knomosis ledger holds until the work is delivered, and the dispute about one.
//
// The ledger has the money, the offers and the ballots, and it draws the jurors.
// Licio's rows add the text of what was agreed and each side's file, so this
// module reads the ledger every time and writes what a side or a juror may sign.

import { createHash } from 'node:crypto';
import {
  ANSWER_TURNS,
  APPEAL_TURNS,
  appealBond,
  dealDeposit,
  drawTurn,
  JURY_TURNS,
  jurorPay,
  jurySize,
  LEDGER_TURN_SECONDS,
  STANDING_TURNS,
} from '@licio/governance';
import {
  type DealStage,
  type DealStep,
  type DealView,
  type KnomosisReasonCode,
  LEDGER_SIDES,
  LEDGER_TREASURY_BASE,
  type LedgerSide,
} from '@licio/shared';
import type { GovernanceEligibilityDenial } from '../governance/eligibility.js';
import type { KnomosisGateway } from '../knomosis/gateway.js';
import {
  ballotCastSchema,
  dealClosedSchema,
  type GatewayDeal,
  type GatewayDealClosing,
  type GatewayDealTerms,
  type GatewayJury,
  type GatewayJuryPool,
  type GatewayJuryRound,
  gatewayProposalSchema,
  offerFiledSchema,
} from '../knomosis/gateway-schemas.js';
import type { RoomActionDraft, RoomLedgerPort } from '../knomosis/ports.js';
import { canonicalText } from '../knomosis/room-events.js';
import type {
  GovernanceProposalRecord,
  GovernanceProposalStore,
  KnomosisActionStore,
} from '../knomosis/stores.js';
import { type AuditChainDeps, appendChainedAudit } from './audit-chain.js';
import type { JuryDutyStore } from './jury-duty-stores.js';
import { checksOf } from './ledger-effect.js';
import { type TreasuryGovernanceError, tgErr } from './profile.js';
import type { DealFileStore, JurorStore, TreasuryStore, TreasuryTransact } from './stores.js';
import { addressOf, ownsAccount, type WalletDeps, walletOwner } from './wallets.js';

export interface DealDeps extends AuditChainDeps, WalletDeps {
  transact: TreasuryTransact;
  treasuries: TreasuryStore;
  proposals: GovernanceProposalStore;
  actions: KnomosisActionStore;
  dealFiles: DealFileStore;
  jurors: JurorStore;
  duty: JuryDutyStore;
  gateway: () => KnomosisGateway | null;
  governanceEligibility: (userId: string) => Promise<GovernanceEligibilityDenial | null>;
  /** Tell somebody that a deal of theirs has moved, as far as they allow it. */
  notifyUser: (userId: string) => Promise<void>;
  alert: (event: string, meta: Record<string, unknown>) => void;
}

const OTHER = { payer: 'payee', payee: 'payer' } as const;

/** One held grant, in Licio's rows and on the ledger. */
interface Held {
  proposal: GovernanceProposalRecord;
  terms: GatewayDealTerms;
  asset: string;
  deploymentId: string;
  /** Null when the ledger has none that is open: it never did, or it is closed. */
  deal: GatewayDeal | null;
  jury: GatewayJury | null;
}

export type DealReads = Pick<DealDeps, 'proposals' | 'treasuries' | 'gateway'>;

/** The terms a proposal opens a deal with, or null when it does something else. */
export function heldTerms(proposal: GovernanceProposalRecord): GatewayDealTerms | null {
  const effect = gatewayProposalSchema.shape.effect.safeParse(proposal.ledgerEffect);
  return effect.success && effect.data.kind === 'deal' ? effect.data.terms : null;
}

/** The terms and the asset they are in, or null when Licio has nothing to show or to
 *  sign: anybody can open a deal in a token that this deployment does not name. */
function namedTerms(
  proposal: GovernanceProposalRecord | null,
): { proposal: GovernanceProposalRecord; terms: GatewayDealTerms; asset: string } | null {
  const terms = proposal === null ? null : heldTerms(proposal);
  if (proposal === null || terms === null || proposal.asset === null) return null;
  return { proposal, terms, asset: proposal.asset };
}

/** Read a held grant; null when there is none, `unavailable` without the ledger. */
export async function readHeld(
  deps: DealReads,
  proposal: GovernanceProposalRecord | null,
): Promise<Held | 'unavailable' | null> {
  const named = namedTerms(proposal);
  if (named === null) return null;
  const { terms } = named;
  const treasury = await deps.treasuries.getByRoom(named.proposal.roomId);
  const gateway = deps.gateway();
  if (treasury === null || gateway === null) return 'unavailable';
  const { deploymentId } = treasury;
  const number = named.proposal.ledgerNumber ?? '';
  const read = await gateway.getDeal(terms.payer, number);
  if (read.kind === 'unavailable') return 'unavailable';
  const deal = read.kind === 'ok' ? read.value : null;
  // Somebody else's deal took the number.  The proposal gets another as soon as
  // the event of theirs is read (`room-ledger.ts`).
  if (deal !== null && canonicalText(deal.terms) !== canonicalText(terms)) return 'unavailable';
  if (deal?.jury == null) return { ...named, deploymentId, deal, jury: null };
  const jury = await gateway.getJury(terms.payer, number);
  if (jury.kind === 'unavailable') return 'unavailable';
  return { ...named, deploymentId, deal, jury: jury.kind === 'ok' ? jury.value : null };
}

interface Standing {
  stage: DealStage;
  onAppeal: boolean;
  /** The turn the stage ends in. */
  ends: bigint | null;
}

function standingOf({ proposal, deal, jury }: Held): Standing {
  const at = (stage: DealStage, ends: bigint | null = null, onAppeal = false): Standing => ({
    stage,
    onAppeal,
    ends,
  });
  if (deal === null) return at(proposal.executedAt === null ? 'unopened' : 'closed');
  if (deal.closing !== null) return at('final', null, deal.appeal !== null);
  if (!deal.accepted) return at('open', deal.terms.contestBefore);
  if (deal.offered === null) return at('running', deal.terms.contestBefore);
  if (deal.jury === null) return at('answering', deal.offered + ANSWER_TURNS);
  if (deal.appeal === null && deal.jury.decided !== null) {
    return at('ruled', deal.jury.decided.turn + APPEAL_TURNS);
  }
  const { start, decided } = deal.appeal ?? deal.jury;
  if (jury?.random == null) return at('drawing', drawTurn(start), deal.appeal !== null);
  const last = start + JURY_TURNS;
  // Once an appeal is decided, the jurors who are left have one more day.
  const day = decided === null ? last : decided.turn + APPEAL_TURNS;
  return at('voting', day < last ? day : last, deal.appeal !== null);
}

/** The turn in which the jurors who decide now can vote last, or null when nobody
 *  can. */
export function votingEnds(held: Held): bigint | null {
  const { stage, ends } = standingOf(held);
  return stage === 'voting' ? ends : null;
}

/** The side whose offer the first jury rejected, while that can be appealed. */
const canAppeal = (deal: GatewayDeal): LedgerSide | null => {
  const winner = deal.appeal === null && deal.closing === null ? deal.jury?.decided?.winner : null;
  return winner == null ? null : OTHER[winner];
};

const offerOf = (deal: GatewayDeal, side: LedgerSide): bigint | null =>
  side === 'payer' ? deal.payerOffer : deal.payeeOffer;
const givesUp = (deal: GatewayDeal, side: LedgerSide): GatewayDealClosing | null =>
  side === 'payer' ? deal.payerGivesUp : deal.payeeGivesUp;
const bothOffered = (deal: GatewayDeal | null): boolean =>
  deal !== null && deal.payerOffer !== null && deal.payeeOffer !== null;
const canOffer = (deal: GatewayDeal, side: LedgerSide): boolean =>
  deal.accepted && deal.closing === null && offerOf(deal, side) === null;
const accountOf = (terms: GatewayDealTerms, side: LedgerSide): string =>
  side === 'payer' ? terms.agent : terms.payee;
const seatOf = (jury: GatewayJury | null, account: string) =>
  jury?.random == null
    ? undefined
    : jury.seats.find((seat) => seat.juror === account && seat.vote === null);

// ---------------------------------------------------------------------------
// What a side, a juror or anybody signs
// ---------------------------------------------------------------------------

type Fields = Record<string, string>;
type Refusal = Extract<RoomActionDraft, { ok: false }>;
type Built = Refusal | { ok: true; fields: Fields };

const refuse = (code: KnomosisReasonCode, message: string): Refusal => ({
  ok: false,
  code,
  message,
});
const LEDGER_AWAY = refuse('GATEWAY_UNAVAILABLE', 'The Knomosis ledger is not available.');
const NOT_NOW = refuse('POLICY_CONFLICT', 'The deal is not at that step.');
const NOT_YOURS = refuse('ROLE_INSUFFICIENT', 'This wallet is not the one that can do that.');

/** The fields of one step of a held grant, for the account that will sign it. */
export async function draftDealStep(
  deps: DealDeps,
  step: DealStep,
  input: Pick<
    Parameters<RoomLedgerPort['draft']>[0],
    'roomId' | 'userId' | 'deploymentId' | 'proposalId' | 'choice' | 'payeeShare'
  >,
  account: string,
): Promise<Built> {
  const proposal =
    input.proposalId === null ? null : await deps.proposals.getById(input.proposalId);
  const held = await readHeld(deps, proposal?.roomId === input.roomId ? proposal : null);
  if (held === 'unavailable') return LEDGER_AWAY;
  if (held === null || held.deploymentId !== input.deploymentId) {
    return refuse('PAYLOAD_MISMATCH', 'There is no such held grant in this room.');
  }
  const { asset, deal, jury, terms } = held;
  if (deal === null) return NOT_NOW;
  const side = LEDGER_SIDES.find((one) => accountOf(terms, one) === account);
  const fields: Fields = {
    proposalId: held.proposal.proposalId,
    ledgerProposal: held.proposal.ledgerNumber ?? '',
  };
  const paying = async (amount: bigint, more: Fields): Promise<Built> => {
    const read = await deps.gateway()?.getBalances(account);
    if (read === undefined || read.kind === 'unavailable') return LEDGER_AWAY;
    const has = read.kind === 'ok' ? BigInt(read.value.balances[terms.resource] ?? 0) : 0n;
    return has < amount
      ? refuse('CAP_EXCEEDED', 'The account does not have what has to be paid in.')
      : { ok: true, fields: { ...fields, asset, ...more } };
  };
  switch (step) {
    case 'deal_accept': {
      if (side !== 'payee') return NOT_YOURS;
      if (deal.accepted || deal.closing !== null) return NOT_NOW;
      return { ok: true, fields };
    }
    case 'deal_offer': {
      if (side === undefined) return NOT_YOURS;
      if (!canOffer(deal, side)) return NOT_NOW;
      if (input.payeeShare === null || BigInt(input.payeeShare) > terms.amount) {
        return refuse('PAYLOAD_MISMATCH', 'Offer an amount up to the whole grant.');
      }
      const files = await deps.dealFiles.list(held.proposal.proposalId);
      const file = files.find((one) => one.side === side);
      if (file === undefined || file.authorUserId === null) {
        return refuse('PAYLOAD_MISMATCH', 'Write what the jurors should know first.');
      }
      const deposit = side === 'payee' ? deal.deposit : 0n;
      return paying(deposit, {
        payeeShare: input.payeeShare,
        file: file.fileHash,
        deposit: `${deposit}`,
      });
    }
    case 'deal_ballot': {
      const seat = seatOf(jury, account);
      if (jury?.random == null || seat === undefined) return NOT_YOURS;
      if (deal.closing !== null) return NOT_NOW;
      const choice = LEDGER_SIDES.find((one) => one === input.choice);
      if (choice === undefined) return refuse('PAYLOAD_MISMATCH', 'Choose one of the two offers.');
      // The ledger keeps out the accounts of the two sides; the people behind them
      // may have others, and only Licio knows.
      const asSide = await sideOfUser(deps, terms, input.userId);
      if (asSide === 'unavailable') return LEDGER_AWAY;
      if (asSide !== null) {
        return refuse('ROLE_INSUFFICIENT', 'A side of the dispute cannot decide it.');
      }
      // One person, one place: the seat is the person's who asked for it, not
      // anybody's who has taken over its account, and the bar is asked again.
      const rows = await deps.jurors.listByUser(held.deploymentId, input.userId);
      if (!rows.some((row) => row.actorId === account)) return NOT_YOURS;
      const denial = await deps.governanceEligibility(input.userId);
      if (denial !== null) return refuse('ROLE_INSUFFICIENT', denial.message);
      return {
        ok: true,
        fields: {
          ...fields,
          pool: terms.pool,
          onAppeal: `${jury.onAppeal}`,
          seat: seat.seat,
          place: seat.place,
          period: `${jury.period}`,
          random: jury.random,
          choice,
          asset,
          pay: `${jury.pay}`,
        },
      };
    }
    case 'deal_appeal': {
      const loser = canAppeal(deal);
      if (loser === null) return NOT_NOW;
      return side === loser ? paying(deal.bond, { bond: `${deal.bond}` }) : NOT_YOURS;
    }
    case 'deal_close': {
      const closing = deal.closing ?? (side === undefined ? null : givesUp(deal, side));
      if (closing === null) return side === undefined ? NOT_YOURS : NOT_NOW;
      // Whoever signs for an account now gets its money, so they are screened.
      const recipient = await addressOf(deps, terms.payee);
      const appellant = await addressOf(deps, closing.appellant);
      if (recipient === 'unavailable' || appellant === 'unavailable') return LEDGER_AWAY;
      if (recipient === null || appellant === null) {
        return refuse('POLICY_CONFLICT', 'An account that is paid has no wallet to be checked.');
      }
      return {
        ok: true,
        fields: {
          ...fields,
          asset,
          recipient,
          recipientAccount: terms.payee,
          appellant: closing.appellant,
          appellantAddress: appellant,
          toPayer: `${closing.toPayer}`,
          toPayee: `${closing.toPayee}`,
          toAppellant: `${closing.toAppellant}`,
        },
      };
    }
  }
}

// ---------------------------------------------------------------------------
// The deal's page
// ---------------------------------------------------------------------------

export async function sideOfUser(
  deps: DealDeps,
  terms: GatewayDealTerms,
  userId: string,
): Promise<LedgerSide | 'unavailable' | null> {
  const owned = await Promise.all(
    LEDGER_SIDES.map((side) => ownsAccount(deps, userId, accountOf(terms, side))),
  );
  const mine = LEDGER_SIDES.find((_, at) => owned[at] === true);
  return mine ?? (owned.includes('unavailable') ? 'unavailable' : null);
}

/** When the ledger will be in a turn. */
export const isoAt = (deps: Pick<DealDeps, 'now'>, now: bigint, turn: bigint): string =>
  new Date(deps.now() + Number(turn - now) * LEDGER_TURN_SECONDS * 1000).toISOString();

const paymentOf = ({ toPayer, toPayee, toAppellant }: GatewayDealClosing) => ({
  to_payer: `${toPayer}`,
  to_payee: `${toPayee}`,
  to_appellant: `${toAppellant}`,
});

/** A jury's count, once it has decided: until then its jurors are not to see it. */
const rulingOf = (round: GatewayJuryRound | null | undefined) =>
  round?.decided == null
    ? null
    : {
        winner: round.decided.winner,
        for_payer: Number(round.forPayer),
        for_payee: Number(round.forPayee),
      };

/** Pools with fewer people than this are called small: an appeal asks fifteen, and
 *  a group that can buy or bring ten people should not be a large part of it. */
const SMALL_POOL = 100n;

async function poolWarnings(
  deps: DealDeps,
  deploymentId: string,
  pool: GatewayJuryPool | null,
  openedAt: number,
): Promise<DealView['pool_warnings']> {
  // Who may judge a deal is fixed when it is opened.
  const ripe = openedAt - Number(STANDING_TURNS) * LEDGER_TURN_SECONDS * 1000;
  const standing = (await deps.jurors.listAll(deploymentId)).filter(
    (juror) => juror.wanted && juror.place !== null && Date.parse(juror.updatedAt) <= ripe,
  );
  return [
    ...(pool === null || pool.places < SMALL_POOL ? (['small'] as const) : []),
    ...(standing.length < Number(jurySize(true)) ? (['young'] as const) : []),
    // Only Licio knows who its jurors are.
    'private',
  ];
}

/**
 * A held grant as this reader sees it, or null when they may not.  `mayRead` is
 * whether they can read the room; the sides and the jurors can read it anyway.
 */
export async function dealView(
  deps: DealDeps,
  proposalId: string,
  userId: string | null,
  mayRead: (roomId: string) => Promise<boolean>,
): Promise<TreasuryGovernanceError | { ok: true; deal: DealView }> {
  const missing = tgErr(404, 'not_found', 'There is no such held grant.');
  const named = namedTerms(await deps.proposals.getById(proposalId));
  if (named === null) return missing;
  const { proposal, terms, asset } = named;
  const held = await readHeld(deps, proposal);
  const deploymentId =
    held === null || held === 'unavailable'
      ? (await deps.treasuries.getByRoom(proposal.roomId))?.deploymentId
      : held.deploymentId;
  if (deploymentId === undefined) return missing;
  const read = held === 'unavailable' ? null : held;
  const deal = read?.deal ?? null;
  const found = userId === null ? null : await sideOfUser(deps, terms, userId);
  const side = found === 'unavailable' ? null : found;
  // Somebody who changed wallets still decides the cases of the one before.
  const accounts =
    userId === null
      ? []
      : (await deps.jurors.listByUser(deploymentId, userId)).map((juror) => juror.actorId);
  const seated = read?.jury?.seats.some(({ juror }) => juror !== null && accounts.includes(juror));
  const viewer = side ?? (seated ? ('juror' as const) : null);
  if (viewer === null && !(await mayRead(proposal.roomId))) return missing;

  const at = read === null ? null : standingOf(read);
  const steps: DealStep[] = [];
  if (deal !== null && userId !== null) {
    if (side === 'payee' && !deal.accepted && deal.closing === null) steps.push('deal_accept');
    if (side !== null && canOffer(deal, side)) steps.push('deal_offer');
    if (side !== null && canAppeal(deal) === side) steps.push('deal_appeal');
    if (deal.closing !== null || (side !== null && givesUp(deal, side) !== null)) {
      steps.push('deal_close');
    }
    if (
      deal.closing === null &&
      side === null &&
      accounts.some((account) => seatOf(read?.jury ?? null, account))
    ) {
      steps.push('deal_ballot');
    }
  }
  const pool = await deps.gateway()?.getJuryPool(terms.pool);
  // Neither side sees the other's file before it has made its own offer.
  const open = deal === null ? at?.stage === 'closed' : bothOffered(deal);
  const files = (await deps.dealFiles.list(proposalId)).filter(
    (file) => file.authorUserId !== null && (file.side === side || (open && file.filed)),
  );
  const result = dealResult(proposal);
  const largest = jurorPay(terms.amount, terms.minJurorPay);
  const given = deal === null || side === null ? null : givesUp(deal, side);
  // Who decides an appeal starts from the files, not from what the first jury said.
  const hidden = steps.includes('deal_ballot') && deal?.appeal != null;
  const reasons = hidden
    ? []
    : (await deps.duty.opinionsOn(proposalId)).filter(
        (one) =>
          one.cast &&
          one.reasons !== '' &&
          (at?.stage === 'closed' || (one.onAppeal ? deal?.appeal : deal?.jury)?.decided != null),
      );
  return {
    ok: true,
    deal: {
      proposal_id: proposalId,
      room_id: proposal.roomId,
      deployment_id: deploymentId,
      treasury_account: terms.payer,
      title: proposal.title,
      plain_language_summary: proposal.plainLanguageSummary,
      expected_deliverable: proposal.expectedDeliverable,
      checks: checksOf(proposal),
      asset,
      amount: `${terms.amount}`,
      fallback_share: `${terms.fallbackShare}`,
      contest_before: deal === null ? null : isoAt(deps, deal.turn, terms.contestBefore),
      stage: at?.stage ?? 'unavailable',
      on_appeal: at?.onAppeal ?? false,
      stage_ends_at: at?.ends == null || deal === null ? null : isoAt(deps, deal.turn, at.ends),
      confirming: deal?.confirming ?? false,
      viewer,
      steps,
      offers: {
        payer: deal?.payerOffer == null ? null : `${deal.payerOffer}`,
        payee: deal?.payeeOffer == null ? null : `${deal.payeeOffer}`,
      },
      ruling: hidden ? null : rulingOf(deal?.jury),
      appeal: rulingOf(deal?.appeal),
      ruling_hidden: hidden,
      reasons: reasons.map((one) => ({
        on_appeal: one.onAppeal,
        choice: one.choice,
        text: one.reasons,
      })),
      can_reply:
        side !== null &&
        canReply(read) &&
        files.some((one) => one.side === side && one.filed && one.reply === null),
      deposit: `${dealDeposit(terms.amount, terms.minJurorPay)}`,
      juror_pay: `${read?.jury?.pay ?? (bothOffered(deal) ? deal?.jurorPay : largest)}`,
      bond: `${bothOffered(deal) ? deal?.bond : appealBond(largest)}`,
      closing: deal?.closing == null ? null : paymentOf(deal.closing),
      gives_up: given === null ? null : paymentOf(given),
      result,
      files: files.map(({ side: of, body, summary, filed, reply }) => ({
        side: of,
        body,
        summary: summary === '' ? null : summary,
        filed,
        reply: reply === '' ? null : reply,
      })),
      pool_warnings: await poolWarnings(
        deps,
        deploymentId,
        pool?.kind === 'ok' ? pool.value : null,
        deal === null ? deps.now() : Date.parse(isoAt(deps, deal.turn, deal.opened)),
      ),
    },
  };
}

function dealResult(proposal: GovernanceProposalRecord): DealView['result'] {
  const closed = dealClosedSchema.safeParse(proposal.ledgerResult);
  if (!closed.success) return null;
  const { toPayer, toPayee, toAppellant } = closed.data;
  return { to_payer: toPayer, to_payee: toPayee, to_appellant: toAppellant };
}

/** A side can answer the other's file until the first jury is drawn: six hours at
 *  least after the second offer. */
const canReply = (held: Held | null): boolean =>
  held !== null && held.deal?.appeal == null && standingOf(held).stage === 'drawing';

/** Write a side's one answer to the other's file. */
export async function saveDealReply(
  deps: DealDeps,
  input: { proposalId: string; userId: string; reply: string },
): Promise<TreasuryGovernanceError | { ok: true }> {
  const held = await readHeld(deps, await deps.proposals.getById(input.proposalId));
  const side =
    held === null || held === 'unavailable'
      ? held
      : await sideOfUser(deps, held.terms, input.userId);
  if (held === 'unavailable' || side === 'unavailable') {
    return tgErr(503, 'gateway_unavailable', 'The Knomosis ledger is not available.');
  }
  if (held === null || side === null) {
    return tgErr(404, 'not_found', 'There is no such held grant.');
  }
  return canReply(held) &&
    (await deps.dealFiles.setReply(input.proposalId, side, input.reply, input.userId))
    ? { ok: true }
    : tgErr(409, 'reply_fixed', 'You can reply once, before the jurors are drawn.');
}

/** The hash that a side's offer names its file by. */
export const fileHash = (body: string): string =>
  `0x${createHash('sha256').update(body, 'utf8').digest('hex')}`;

/** Write what one side has to say to the jurors.  Its offer fixes it. */
export async function saveDealFile(
  deps: DealDeps,
  input: { proposalId: string; userId: string; body: string },
): Promise<TreasuryGovernanceError | { ok: true }> {
  const { proposalId, userId, body } = input;
  const held = await readHeld(deps, await deps.proposals.getById(proposalId));
  if (held === 'unavailable') {
    return tgErr(503, 'gateway_unavailable', 'The Knomosis ledger is not available.');
  }
  const side = held === null ? null : await sideOfUser(deps, held.terms, userId);
  if (side === 'unavailable') {
    return tgErr(503, 'gateway_unavailable', 'The Knomosis ledger is not available.');
  }
  if (held === null || side === null) {
    return tgErr(404, 'not_found', 'There is no such held grant.');
  }
  const fixed = tgErr(409, 'file_fixed', 'The file cannot be changed at this step.');
  if (held.deal === null || !canOffer(held.deal, side)) return fixed;
  // An offer on its way to the ledger names the file as it is.  One that is sent
  // right after this read still finds its text: the store keeps the one before.
  const offers = await deps.actions.listUnsettledByRoom(held.proposal.roomId, 'deal_offer');
  const signer = accountOf(held.terms, side);
  const sent = offers.some(
    ({ signedAction: { message } }) =>
      message['proposalId'] === proposalId && message['signer'] === signer,
  );
  if (sent) return fixed;
  const saved = await deps.dealFiles.save({
    proposalId,
    side,
    authorUserId: userId,
    body,
    fileHash: fileHash(body),
    updatedAt: new Date(deps.now()).toISOString(),
  });
  return saved === null ? fixed : { ok: true };
}

/** The open held grants this person is a side of. */
export async function dealsOf(
  deps: DealDeps,
  userId: string,
): Promise<{ proposal: GovernanceProposalRecord; side: LedgerSide }[]> {
  const mine: { proposal: GovernanceProposalRecord; side: LedgerSide }[] = [];
  // A side is the account that the terms name, whoever signs for it now.
  const accounts = new Map<string, boolean>();
  const isMine = async (account: string): Promise<boolean> => {
    const known = accounts.get(account) ?? (await ownsAccount(deps, userId, account)) === true;
    accounts.set(account, known);
    return known;
  };
  for (const proposal of await deps.proposals.listOpenDeals()) {
    const terms = namedTerms(proposal)?.terms;
    if (terms === undefined) continue;
    if (await isMine(terms.payee)) mine.push({ proposal, side: 'payee' });
    else if (await isMine(terms.agent)) mine.push({ proposal, side: 'payer' });
  }
  return mine;
}

// ---------------------------------------------------------------------------
// The ledger's log
// ---------------------------------------------------------------------------

const DEAL_EVENTS: ReadonlySet<string> = new Set([
  'dealAccepted',
  'offerFiled',
  'ballotCast',
  'dealAppealed',
  'dealClosed',
]);

export const isDealEvent = (type: string): boolean => DEAL_EVENTS.has(type);

/** Keep whose offer the jurors picked: the ledger forgets it with the deal, and who
 *  voted can have their account erased. */
export async function keepRuling(
  deps: Pick<DealDeps, 'dealFiles'>,
  proposalId: string,
  { appeal, jury }: GatewayDeal,
): Promise<void> {
  const decided = appeal?.decided ?? jury?.decided;
  if (decided != null) await deps.dealFiles.setPicked(proposalId, decided.winner);
}

/** Take in what happened to a deal of one of Licio's rooms. */
export async function applyDealEvent(
  deps: DealDeps,
  deploymentId: string,
  event: Parameters<RoomLedgerPort['onEvent']>[1],
): Promise<void> {
  const { payer, deal: number } = offerFiledSchema
    .pick({ payer: true, deal: true })
    .parse(event.payload);
  // Only rooms open deals with Licio so far, and their treasuries pay them.
  const room = BigInt(payer) - LEDGER_TREASURY_BASE;
  const treasury =
    room < 0n ? null : await deps.treasuries.getByLedgerRoom(deploymentId, `${room}`);
  const proposal =
    treasury === null ? null : await deps.proposals.getByLedgerNumber(treasury.roomId, number);
  const terms = proposal === null ? null : heldTerms(proposal);
  if (treasury === null || proposal === null || terms === null) return;
  const { proposalId, roomId } = proposal;
  if (event.type === 'offerFiled') {
    const { signer, file } = offerFiledSchema.parse(event.payload);
    const side = signer === terms.payee ? 'payee' : 'payer';
    await deps.dealFiles.markFiled(proposalId, side, file);
  }
  if (event.type === 'dealClosed') {
    const result = dealClosedSchema.parse(event.payload);
    const closedAt = new Date(deps.now()).toISOString();
    await deps.transact(async ({ proposals, governanceAudit }) => {
      if (!(await proposals.setLedgerResult(proposalId, result, closedAt))) return;
      await appendChainedAudit(
        { ...deps, governanceAudit },
        {
          roomId,
          actionType: 'deal_closed',
          actorUserId: null,
          details: { proposal_id: proposalId, to_payer: result.toPayer, to_payee: result.toPayee },
          proposalId,
          treasuryId: treasury.treasuryId,
        },
      );
    });
  }
  if (event.type === 'ballotCast') {
    const { signer, onAppeal, choice } = ballotCastSchema.parse(event.payload);
    const rows = await deps.jurors.listAll(deploymentId);
    const userId = rows.find((one) => one.actorId === signer)?.userId ?? null;
    if (userId !== null) {
      const updatedAt = new Date(deps.now()).toISOString();
      await deps.duty.castOpinion({ proposalId, onAppeal, userId, choice, updatedAt });
    }
    // One ballot is nothing to tell the sides; the ruling is.
    const read = await deps.gateway()?.getDeal(payer, number);
    if (read?.kind === 'ok') {
      await keepRuling(deps, proposalId, read.value);
      if ((read.value.appeal ?? read.value.jury)?.decided == null) return;
    }
  }
  await notifySides(deps, terms);
}

/** Tell both sides that their deal has moved.  Best effort: the deal's page says
 *  what happened, and the ledger's log must not wait for a push service. */
export async function notifySides(deps: DealDeps, terms: GatewayDealTerms): Promise<void> {
  for (const side of LEDGER_SIDES) {
    try {
      const address = await addressOf(deps, accountOf(terms, side));
      if (address === null || address === 'unavailable') continue;
      const owner = await walletOwner(deps, address);
      if (owner !== null) await deps.notifyUser(owner);
    } catch (error) {
      deps.alert('treasury.deal.notify_failed', { error: String(error) });
    }
  }
}
