// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The service of Licio's jurors: the cases before joining, the duty days, the points
// that end a place, disputes that become practice, and what a person decides.

import { randomUUID } from 'node:crypto';
import { dutyDay, dutyDayOf } from '@licio/governance';
import type { LedgerSide } from '@licio/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import type { GovernanceProposalRecord } from '../knomosis/stores.js';
import {
  answerPractice,
  decideJuror,
  dutyObjection,
  type JuryDutyDeps,
  jurorService,
  juryOversight,
  requestReview,
  startEntry,
  syncDuty,
} from '../treasury/jury-duty.js';
import { InMemoryJuryDutyStore } from '../treasury/jury-duty-stores.js';
import {
  maskCase,
  scaleAmounts,
  syncPracticeCases,
  tellsSecret,
} from '../treasury/practice-cases.js';
import { InMemoryDealFileStore, InMemoryJurorStore } from '../treasury/stores.js';

const DEPLOYMENT = randomUUID();
const DAY = 86_400_000;
const ROOM = randomUUID();
const users = Array.from({ length: 17 }, () => randomUUID()) as readonly string[] as readonly [
  string,
  string,
  ...string[],
];
const [ANNA, BEN] = users;
const STAFF = randomUUID();

let now: number;
let told: string[];
let members: Set<string>;
let publicRoom: boolean;
let closed: GovernanceProposalRecord[];
let deps: JuryDutyDeps & { jurors: InMemoryJurorStore; duty: InMemoryJuryDutyStore };

const iso = () => new Date(now).toISOString();
const fail = (error: unknown) => {
  throw error;
};
const sync = (overdue: string[] = []) => syncDuty(deps, DEPLOYMENT, new Set(overdue), fail);
const service = (userId: string) => jurorService(deps, userId);
const kinds = async (userId: string) => (await deps.duty.eventsOf(userId)).map((one) => one.kind);
/** A week that begins after everything so far. */
const nextWeek = () => dutyDay(now).week + (dutyDay(now).opens <= now ? 1 : 0);
const accountOf = (userId: string) => `${users.indexOf(userId) + 10}`;

/** Somebody who passed the entry cases and has a place. */
async function seat(userId: string): Promise<void> {
  await deps.duty.record([
    { userId, seq: 1, kind: 'passed', week: null, note: null, byUserId: null, at: iso() },
  ]);
  const record = await deps.jurors.request({
    jurorId: randomUUID(),
    deploymentId: DEPLOYMENT,
    userId,
    walletAccountId: null,
    actorId: accountOf(userId),
    wanted: true,
    place: null,
    toldOf: [],
    updatedAt: iso(),
  });
  await deps.jurors.claimPlace(record?.jurorId ?? '', null, '1', iso());
}

const answerAll = async (userId: string, pick: (caseId: string) => LedgerSide) => {
  for (const { caseId, choice } of await deps.duty.asked(userId)) {
    if (choice === null) await answerPractice(deps, { userId, caseId, choice: pick(caseId) });
  }
};
const isWanted = async (userId: string) =>
  (await deps.jurors.listAll(DEPLOYMENT)).find((one) => one.userId === userId)?.wanted;

/** A dispute that is over, with what the sides wrote. */
async function dispute(payerSays = 'The report by Karl Weber cost 5,000 USDC and is late.') {
  const proposalId = randomUUID();
  closed.push({
    proposalId,
    roomId: ROOM,
    title: 'A river survey',
    plainLanguageSummary: 'Pay Karl Weber for a survey.',
    expectedDeliverable: 'A report, see https://example.org/karl.',
    asset: 'USDC',
    requestedAmount: '1000000000',
    requestedAction: {},
  } as GovernanceProposalRecord);
  const said: [LedgerSide, string, string][] = [
    ['payer', payerSays, '200000000'],
    ['payee', 'It came on time. Karl told them so.', '900000000'],
  ];
  for (const [side, body, offer] of said) {
    const fileHash = `0x${side}`;
    const author = randomUUID();
    await deps.dealFiles.save({
      proposalId,
      side,
      authorUserId: author,
      body,
      fileHash,
      updatedAt: iso(),
    });
    await deps.dealFiles.markFiled(proposalId, side, fileHash);
    await deps.dealFiles.setSummary(proposalId, side, '', offer);
  }
  return proposalId;
}

beforeEach(() => {
  now = dutyDayOf(2970).opens - 3 * DAY;
  told = [];
  members = new Set();
  publicRoom = true;
  closed = [];
  const jurors = new InMemoryJurorStore();
  const dealFiles = new InMemoryDealFileStore();
  deps = {
    jurors,
    duty: new InMemoryJuryDutyStore(jurors, dealFiles),
    dealFiles,
    proposals: {
      listClosedDeals: async () => closed,
      getById: async (id: string) => closed.find((one) => one.proposalId === id) ?? null,
    } as unknown as JuryDutyDeps['proposals'],
    rooms: {
      isMember: async (_: string, userId: string) => members.has(userId),
      contentVisibleToUser: async () => publicRoom,
    } as unknown as JuryDutyDeps['rooms'],
    shortenCaseFile: async () => null,
    notifyUser: async (userId) => {
      told.push(userId);
    },
    now: () => now,
    uuid: randomUUID,
  };
});

describe('the cases before joining', () => {
  const rightly = async () => {
    const cases = await deps.duty.listCases();
    return (caseId: string) =>
      cases.find((one) => one.caseId === caseId)?.answer === 'payer' ? 'payer' : 'payee';
  };

  it('let in who answers all three rightly', async () => {
    await syncPracticeCases(deps);
    expect(await dutyObjection(deps, ANNA)).toMatchObject({ code: 'juror_untested' });
    expect(await startEntry(deps, ANNA)).toEqual({ ok: true });
    // Asking again gives the same ones.
    expect(await startEntry(deps, ANNA)).toEqual({ ok: true });
    expect((await service(ANNA)).cases).toHaveLength(3);
    await answerAll(ANNA, await rightly());
    expect(await dutyObjection(deps, ANNA)).toBeNull();
    // Without a place, nothing is asked of them.
    expect(await service(ANNA)).toMatchObject({ passed: true, points: 0, cases: [] });
    expect(await startEntry(deps, ANNA)).toMatchObject({ code: 'juror_tested' });
  });

  it('give who gets one wrong others a week later', async () => {
    await syncPracticeCases(deps);
    await startEntry(deps, ANNA);
    const right = await rightly();
    await answerAll(ANNA, (caseId) => (right(caseId) === 'payer' ? 'payee' : 'payer'));
    expect(await dutyObjection(deps, ANNA)).toMatchObject({ code: 'juror_untested' });
    expect((await service(ANNA)).retry_at).toBe(new Date(now + 7 * DAY).toISOString());
    expect(await startEntry(deps, ANNA)).toMatchObject({ code: 'juror_retry_later' });
    const before = (await deps.duty.asked(ANNA)).map((one) => one.caseId);
    now += 7 * DAY;
    expect(await startEntry(deps, ANNA)).toEqual({ ok: true });
    const { cases, retry_at: retry } = await service(ANNA);
    expect(retry).toBeNull();
    expect(cases).toHaveLength(3);
    for (const one of cases) expect(before).not.toContain(one.case_id);
    await answerAll(ANNA, right);
    expect(await dutyObjection(deps, ANNA)).toBeNull();
  });

  it('can be tried again for as long as it takes', async () => {
    await syncPracticeCases(deps);
    const right = await rightly();
    const written = (await deps.duty.listCases()).length;
    const seen = new Set<string>();
    for (let tries = 0; tries < written; tries += 1) {
      expect(await startEntry(deps, ANNA)).toEqual({ ok: true });
      const { cases } = await service(ANNA);
      expect(cases).toHaveLength(3);
      for (const one of cases) seen.add(one.case_id);
      await answerAll(ANNA, (caseId) => (right(caseId) === 'payer' ? 'payee' : 'payer'));
      expect(await startEntry(deps, ANNA)).toMatchObject({ code: 'juror_retry_later' });
      now += 7 * DAY;
    }
    expect(seen.size).toBe(written);
    await startEntry(deps, ANNA);
    await answerAll(ANNA, right);
    expect(await dutyObjection(deps, ANNA)).toBeNull();
  });

  it('need all three answers, also when a second request comes late', async () => {
    await syncPracticeCases(deps);
    const right = await rightly();
    const askEntry = deps.duty.askEntry.bind(deps.duty);
    let late = async () => {};
    deps.duty.askEntry = async (...args) => {
      late = async () => void (await askEntry(...args));
      return true;
    };
    await startEntry(deps, ANNA);
    deps.duty.askEntry = askEntry;
    await startEntry(deps, ANNA);
    const [one] = (await service(ANNA)).cases;
    const caseId = one?.case_id ?? '';
    const answer = () => answerPractice(deps, { userId: ANNA, caseId, choice: right(caseId) });
    await answer();
    now += 1000;
    await late();
    await answer();
    expect((await service(ANNA)).cases).toHaveLength(2);
    expect(await dutyObjection(deps, ANNA)).toMatchObject({ code: 'juror_untested' });
  });

  it('take no answer to a case that was not asked', async () => {
    await syncPracticeCases(deps);
    const [one] = await deps.duty.listCases();
    expect(
      await answerPractice(deps, { userId: ANNA, caseId: one?.caseId ?? '', choice: 'payer' }),
    ).toMatchObject({ code: 'not_found' });
  });
});

describe('the duty day', () => {
  it('asks two cases, and ends the place of who misses two in a row', async () => {
    await seat(ANNA);
    await seat(BEN);
    expect(await sync()).toEqual(new Set());
    expect((await service(ANNA)).day.open).toBe(false);
    for (const missed of [1, 2]) {
      now = dutyDayOf(nextWeek()).opens;
      expect(await sync()).toEqual(new Set([ANNA, BEN]));
      expect(await sync()).toEqual(new Set([ANNA, BEN]));
      const { cases, day } = await service(BEN);
      expect(day.open).toBe(true);
      expect(cases).toHaveLength(2);
      await answerAll(BEN, () => 'payee');
      expect(await sync()).toEqual(new Set([ANNA]));
      now = Date.parse(day.closes_at);
      const late = (await deps.duty.asked(ANNA)).at(-1)?.caseId ?? '';
      expect(
        await answerPractice(deps, { userId: ANNA, caseId: late, choice: 'payer' }),
      ).toMatchObject({ code: 'duty_day_over' });
      await sync();
      await sync();
      expect(await isWanted(ANNA)).toBe(missed === 1);
    }
    expect(await kinds(ANNA)).toEqual(['passed', 'missed', 'missed', 'absent']);
    expect(await kinds(BEN)).toEqual(['passed', 'done', 'done']);
    expect(told).toEqual([ANNA, ANNA]);
    // Who was away can come back, and starts again.
    expect(await dutyObjection(deps, ANNA)).toBeNull();
    expect((await service(ANNA)).missed).toBe(0);
  });

  it('counts a real case left undecided as missed, and nobody who has just joined', async () => {
    await seat(ANNA);
    now = dutyDayOf(nextWeek()).opens;
    await sync();
    await seat(BEN);
    await answerAll(ANNA, () => 'payee');
    now = dutyDayOf(dutyDay(now).week).closes;
    await sync([accountOf(ANNA), accountOf(BEN)]);
    expect(await kinds(ANNA)).toEqual(['passed', 'missed']);
    expect(await kinds(BEN)).toEqual(['passed']);
  });

  it('counts a case that was left undecided with an earlier wallet', async () => {
    await seat(ANNA);
    now = dutyDayOf(nextWeek()).opens;
    await sync();
    await answerAll(ANNA, () => 'payee');
    const [row] = await deps.jurors.listByUser(DEPLOYMENT, ANNA);
    if (row === undefined) throw new Error('no place');
    await deps.jurors.withdraw(DEPLOYMENT, ANNA, iso());
    const next = { ...row, jurorId: randomUUID(), actorId: '99', place: null, updatedAt: iso() };
    await deps.jurors.request(next);
    await deps.jurors.claimPlace(next.jurorId, null, '2', iso());
    now = dutyDayOf(dutyDay(now).week).closes;
    await sync([row.actorId]);
    expect(await kinds(ANNA)).toEqual(['passed', 'missed']);
  });

  it('leaves alone who asked for a review while the day was being closed', async () => {
    await seat(ANNA);
    now = dutyDayOf(nextWeek()).opens;
    await sync();
    now = dutyDayOf(dutyDay(now).week).closes;
    const { duty } = deps;
    const eventsOfWeek = duty.eventsOfWeek.bind(duty);
    duty.eventsOfWeek = async (week) => {
      duty.eventsOfWeek = eventsOfWeek;
      const of = { userId: ANNA, note: 'Proof.', byUserId: STAFF };
      expect(await decideJuror(deps, { ...of, decision: 'bribery' })).toEqual({ ok: true });
      expect(await requestReview(deps, { userId: ANNA, statement: 'No.' })).toEqual({ ok: true });
      return eventsOfWeek(week);
    };
    await sync();
    expect(await kinds(ANNA)).toEqual(['passed', 'bribery', 'review']);
    expect((await juryOversight(deps, DEPLOYMENT)).reviews).toMatchObject([{ user_id: ANNA }]);
  });

  it('is missed also by who leaves and comes back, but not by who was asked late', async () => {
    await seat(ANNA);
    const again = async (userId: string) => {
      const row = (await deps.jurors.listByUser(DEPLOYMENT, userId))[0];
      if (row) await deps.jurors.request({ ...row, updatedAt: iso() });
    };
    now = dutyDayOf(nextWeek()).opens;
    await sync();
    now += DAY;
    await deps.jurors.withdraw(DEPLOYMENT, ANNA, iso());
    await again(ANNA);
    now = dutyDayOf(dutyDay(now).week).closes - DAY / 2;
    await seat(BEN);
    await sync();
    await again(ANNA);
    now = dutyDayOf(dutyDay(now).week).closes;
    await sync();
    expect(await kinds(ANNA)).toEqual(['passed', 'missed']);
    expect(await kinds(BEN)).toEqual(['passed']);
  });

  it('is missed also by who stays away until it has been closed', async () => {
    await seat(ANNA);
    now = dutyDayOf(nextWeek()).opens;
    await sync();
    await deps.jurors.withdraw(DEPLOYMENT, ANNA, iso());
    now = dutyDayOf(dutyDay(now).week).closes;
    await sync();
    await sync();
    expect(await kinds(ANNA)).toEqual(['passed', 'missed']);
    // Who has left is not written to.
    expect(told).toEqual([]);
  });

  it('does not ask for a case whose text was taken away', async () => {
    await seat(ANNA);
    const proposalId = await dispute();
    await sync();
    now = dutyDayOf(nextWeek()).opens;
    await sync();
    const real = (await deps.duty.listCases()).find((one) => one.proposalId === proposalId);
    for (const { caseId } of await deps.duty.asked(ANNA)) {
      if (caseId === real?.caseId) continue;
      await answerPractice(deps, { userId: ANNA, caseId, choice: 'payee' });
    }
    expect(await sync()).toEqual(new Set([ANNA]));
    await deps.duty.withholdCase(proposalId);
    expect(await sync()).toEqual(new Set());
    now = dutyDayOf(dutyDay(now).week).closes;
    await sync();
    expect(await kinds(ANNA)).toEqual(['passed', 'done']);
  });

  it('asks written cases again once somebody has had them all', async () => {
    await seat(ANNA);
    await syncPracticeCases(deps);
    const known = await deps.duty.listCases();
    const right = (caseId: string) =>
      known.find((one) => one.caseId === caseId)?.answer === 'payer' ? 'payer' : 'payee';
    for (let n = 0; n < 9; n += 1) {
      now = dutyDayOf(nextWeek()).opens;
      await sync();
      const { cases } = await service(ANNA);
      expect(cases).toHaveLength(2);
      if (n < 8) await answerAll(ANNA, right);
      now = dutyDayOf(dutyDay(now).week).closes;
      await sync();
    }
    expect((await kinds(ANNA)).slice(-2)).toEqual(['done', 'missed']);
  });
});

/** Seventeen jurors decide one real dispute after another; `wrong` go against. */
async function practise(rounds: number, wrong: readonly string[], extra = '') {
  for (let n = 0; n < rounds; n += 1) {
    await dispute(`They did not deliver ${'all '.repeat(n)}${extra}.`);
    await sync();
    now = dutyDayOf(nextWeek()).opens;
    await sync();
    const real = new Set(
      (await deps.duty.listCases()).filter((one) => one.proposalId).map((one) => one.caseId),
    );
    const written = await deps.duty.listCases();
    for (const userId of users) {
      await answerAll(userId, (caseId) =>
        real.has(caseId)
          ? wrong.includes(userId)
            ? 'payer'
            : 'payee'
          : ((written.find((one) => one.caseId === caseId)?.answer ?? 'payee') as LedgerSide),
      );
    }
    now = dutyDayOf(dutyDay(now).week).closes;
    await sync();
  }
}

describe('points', () => {
  beforeEach(async () => {
    for (const userId of users) await seat(userId);
  });

  it('warn who is often wrong, then end the place, until a person clears them', async () => {
    await practise(3, [ANNA]);
    expect(await service(ANNA)).toMatchObject({ points: 9, barred: null });
    expect(told).toEqual([ANNA]);
    expect(await service(BEN)).toMatchObject({ points: 0 });
    expect((await service(ANNA)).results.filter((one) => one.choice !== one.answer)).toHaveLength(
      3,
    );
    await practise(3, [ANNA], 'again');
    expect(await isWanted(ANNA)).toBe(false);
    expect((await kinds(ANNA)).at(-1)).toBe('points');
    expect(await service(ANNA)).toMatchObject({ points: 18, barred: 'points', review: 'none' });
    expect(await dutyObjection(deps, ANNA)).toMatchObject({ code: 'juror_barred' });

    // One review, by somebody else, with everything that was counted.
    expect(await requestReview(deps, { userId: BEN, statement: 'Me too.' })).toMatchObject({
      code: 'no_review',
    });
    const ask = () => requestReview(deps, { userId: ANNA, statement: 'I read them closely.' });
    const decide = (
      decision: 'cleared' | 'upheld' | 'bribery',
      userId = ANNA,
      by: string = STAFF,
    ) => decideJuror(deps, { userId, decision, note: 'Because.', byUserId: by });
    expect(await decide('cleared')).toMatchObject({ code: 'no_review' });
    expect(await ask()).toEqual({ ok: true });
    expect(await ask()).toMatchObject({ code: 'no_review' });
    const { reviews } = await juryOversight(deps, DEPLOYMENT);
    expect(reviews).toMatchObject([
      { user_id: ANNA, barred: 'points', statement: 'I read them closely.', points: 18 },
    ]);
    expect(await decide('cleared', ANNA, ANNA)).toMatchObject({ code: 'own_case' });
    now += 1000;
    expect(await decide('cleared')).toEqual({ ok: true });
    expect(await service(ANNA)).toMatchObject({ points: 0, barred: null });
    expect(await dutyObjection(deps, ANNA)).toBeNull();

    // A proven bribe ends it whatever the points are, and a review can stand by it.
    expect(await decide('bribery', BEN)).toEqual({ ok: true });
    expect(await decide('bribery', BEN)).toMatchObject({ code: 'no_review' });
    expect(await isWanted(BEN)).toBe(false);
    await requestReview(deps, { userId: BEN, statement: 'It was a gift.' });
    expect(await decide('upheld', BEN)).toEqual({ ok: true });
    expect(await service(BEN)).toMatchObject({ barred: 'bribery', review: 'upheld' });
    expect(await requestReview(deps, { userId: BEN, statement: 'Again.' })).toMatchObject({
      code: 'no_review',
    });
  });

  it('count a real vote once its case has a clear answer, and show the ruling to staff', async () => {
    const proposalId = await dispute();
    for (const userId of [ANNA, BEN]) {
      const key = {
        proposalId,
        onAppeal: false,
        userId,
        choice: 'payer' as const,
        updatedAt: iso(),
      };
      await deps.duty.saveOpinion({ ...key, reasons: 'It was late.' });
      await deps.duty.castOpinion(key);
    }
    await deps.dealFiles.setPicked(proposalId, 'payer');
    expect((await service(ANNA)).points).toBe(0);
    await practise(1, []);
    // Those two are not asked about their own case; the other fifteen are.
    expect((await service(ANNA)).points).toBe(3);
    const { doubtful } = await juryOversight(deps, DEPLOYMENT);
    expect(doubtful).toMatchObject([{ proposal_id: proposalId, ruled: 'payer', answer: 'payee' }]);
    expect(doubtful[0]?.votes).toHaveLength(2);
  });

  it('list who did a quarter of duty days for the bonus', async () => {
    now = dutyDayOf(dutyDay(Date.UTC(2027, 0, 9)).week).opens - DAY;
    await syncPracticeCases(deps);
    const cases = await deps.duty.listCases();
    const right = (caseId: string) =>
      cases.find((one) => one.caseId === caseId)?.answer === 'payer' ? 'payer' : 'payee';
    for (let n = 0; n < 12; n += 1) {
      now = dutyDayOf(nextWeek()).opens;
      await sync();
      for (const userId of users) if (userId !== BEN || n % 3 > 0) await answerAll(userId, right);
      now = dutyDayOf(dutyDay(now).week).closes;
      await sync();
    }
    now = Date.UTC(2027, 3, 5);
    // She has another wallet now, and the row of the first one is still there.
    const other = `${accountOf(ANNA)}9`;
    const [row] = await deps.jurors.listByUser(DEPLOYMENT, ANNA);
    await deps.jurors.withdraw(DEPLOYMENT, ANNA, iso());
    if (row) await deps.jurors.request({ ...row, jurorId: randomUUID(), actorId: other });
    expect(await deps.jurors.listByUser(DEPLOYMENT, ANNA)).toHaveLength(2);
    const { bonus, quarter } = await juryOversight(deps, DEPLOYMENT);
    expect(quarter.from).toBe('2027-01-01T00:00:00.000Z');
    expect(bonus.map((one) => one.user_id)).not.toContain(BEN);
    expect(bonus.find((one) => one.user_id === ANNA)?.ledger_account).toBe(other);
  });
});

describe('disputes that are over', () => {
  const real = async () => {
    await syncPracticeCases(deps);
    return (await deps.duty.listCases()).find((one) => one.proposalId !== null);
  };

  it('become practice without names, links or real amounts', async () => {
    await dispute();
    const one = await real();
    expect(one).toMatchObject({ withheld: false, answer: null });
    const words = `${one?.title} ${one?.agreed} ${one?.payerSays} ${one?.payeeSays}`;
    expect(words).not.toMatch(/karl|weber|example\.org|5,000/i);
    expect(one?.amount).not.toBe('1000000000');
    const parts = [one?.amount, one?.payerOffer, one?.payeeOffer].map(Number) as [
      number,
      number,
      number,
    ];
    expect(parts[1] / parts[0]).toBeCloseTo(0.2, 1);
    expect(parts[2] / parts[0]).toBeCloseTo(0.9, 1);
    expect(await real()).toEqual(one);
  });

  it('are left out when they were private, erased, or tell a name again', async () => {
    publicRoom = false;
    await dispute();
    expect(await real()).toMatchObject({ withheld: true, agreed: '', payerSays: '' });
    publicRoom = true;
    await deps.duty.clear();
    deps.shortenCaseFile = async () => 'It is about Karl.';
    expect(await real()).toMatchObject({ withheld: true, payerSays: '' });
    await deps.duty.clear();
    closed = [];
    await dispute('');
    expect(await real()).toMatchObject({ withheld: true });
  });

  it('are left out when a sentence begins with what may be a name', async () => {
    await dispute('Alice never sent the report.');
    expect(await real()).toMatchObject({ withheld: true, payerSays: '' });
    await deps.duty.clear();
    deps.shortenCaseFile = async () => 'The report was never sent.';
    expect(await real()).toMatchObject({ withheld: false });
  });

  it('tell the points that were agreed on', async () => {
    await dispute();
    Object.assign(closed[0] ?? {}, {
      requestedAction: {
        held: {
          deliver_by: new Date(now + DAY).toISOString(),
          fallback_share: '0',
          checks: ['The raw data is a public file'],
        },
      },
    });
    expect((await real())?.agreed).toContain('The raw data is a public file');
  });

  it('are left out when a side is erased while the case is made', async () => {
    const proposalId = await dispute();
    deps.shortenCaseFile = async () => {
      const [file] = await deps.dealFiles.list(proposalId);
      await deps.dealFiles.eraseAuthor(file?.authorUserId ?? '');
      return 'The report was never sent.';
    };
    expect(await real()).toMatchObject({ withheld: true, title: '', payerSays: '' });
  });

  it('are never shown to a member of their room', async () => {
    await seat(ANNA);
    await seat(BEN);
    members.add(BEN);
    await dispute();
    await sync();
    now = dutyDayOf(nextWeek()).opens;
    await sync();
    const caseId = (await real())?.caseId ?? '';
    expect((await service(ANNA)).cases.map((one) => one.case_id)).toContain(caseId);
    expect((await service(BEN)).cases.map((one) => one.case_id)).not.toContain(caseId);
    expect((await service(BEN)).cases).toHaveLength(2);
  });

  it('are never shown to who was drawn for them, voted or not, or answered in them', async () => {
    const people = [ANNA, BEN, users[2] as string];
    for (const userId of people) await seat(userId);
    const proposalId = await dispute();
    await deps.duty.addDraws(proposalId, [ANNA]);
    await deps.dealFiles.setReply(proposalId, 'payee', 'It was there.', BEN);
    await sync();
    now = dutyDayOf(nextWeek()).opens;
    await sync();
    const caseId = (await real())?.caseId ?? '';
    const shown = await Promise.all(
      people.map(async (one) =>
        (await service(one)).cases.some((practice) => practice.case_id === caseId),
      ),
    );
    expect(shown).toEqual([false, false, true]);
  });

  it('are left out once a reply in them is erased', async () => {
    const proposalId = await dispute();
    await deps.dealFiles.setReply(proposalId, 'payee', 'It was there.', BEN);
    await deps.dealFiles.eraseAuthor(BEN);
    expect(await real()).toMatchObject({ withheld: true });
  });

  it('are masked word by word', () => {
    const { masked, secrets } = maskCase({
      title: 'Work for @ada',
      agreed: 'Three pages. Paid to 0xab12 by 3.4.2026.',
      payerSays: 'We asked Ada for three pages. Ada sent 2 pages.',
      payeeSays: 'I sent all of them to a@b.org.',
    });
    expect(masked.payerSays).toBe('We asked someone for three pages. someone sent 2 pages.');
    expect(masked.agreed).toBe('Three pages. Paid to an account by a number.');
    expect(masked.payeeSays).toMatch(/an address/);
    expect(tellsSecret(masked, secrets)).toBe(false);
    expect(tellsSecret({ ...masked, title: 'Ada' }, secrets)).toBe(true);
  });

  it('keep the proportions of their amounts', () => {
    for (let n = 0; n < 20; n += 1) {
      const scaled = scaleAmounts({ a: '100000000', b: '50000000' }, 'USDC', `${n}`);
      expect(BigInt(scaled.a)).not.toBe(100_000_000n);
      expect(Number(scaled.b) / Number(scaled.a)).toBeCloseTo(0.5, 1);
    }
  });
});
