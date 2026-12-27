// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The in-memory ledger's rooms refuse what Knomosis's `RoomAction.apply`
// refuses (`LegalKernel/Governance/Action.lean`), one guard at a time.

import { type LedgerAction, ledgerTreasuryAccount } from '@licio/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { DevLedgerDeals } from '../knomosis/dev-ledger-deals.js';
import { DevLedgerRooms, runningClock } from '../knomosis/dev-ledger-rooms.js';

const REGISTRAR = '1';
const STEWARD = '2';
const ALICE = '10';
const BOB = '11';
const room = 7n;

// Half must vote, more than half approve; one turn to vote, one to wait, one to enact.
const rule = {
  quorumBps: 5_000n,
  thresholdBps: 5_000n,
  minApprovals: 1n,
  window: 1n,
  delay: 1n,
  grace: 1n,
};
const charter = {
  charterHash: new Uint8Array(32),
  exitAddress: new Uint8Array(20),
  charterQuorumBps: rule.quorumBps,
  charterThresholdBps: rule.thresholdBps,
  charterMinApprovals: rule.minApprovals,
  charterWindow: rule.window,
  charterDelay: rule.delay,
  charterGrace: rule.grace,
  payoutQuorumBps: 0n,
  payoutThresholdBps: 0n,
  payoutMinApprovals: 0n,
  payoutWindow: 2n,
  payoutDelay: 0n,
  payoutGrace: 1n,
};
const open = {
  kind: 'openRoom',
  room,
  registrar: BigInt(REGISTRAR),
  steward: BigInt(STEWARD),
  ...charter,
} as const;
const admit = (actor: string, member = true) =>
  ({ kind: 'setRole', room, actor: BigInt(actor), member }) as const;
const id = { room, proposal: 0n } as const;
const pay = { resource: 2n, recipient: 11n, amount: 5n } as const;
const officers = { registrar: 20n, steward: 21n } as const;
const vote = (choice: 'approve' | 'reject' | 'abstain') =>
  ({ kind: 'castVote', ...id, choice }) as const;

let rooms: DevLedgerRooms;
type RoomAction = Extract<LedgerAction, { room: bigint }>;
const act = (signer: string, action: RoomAction, canPay = true) =>
  rooms.apply(signer, action, () => canPay);

beforeEach(() => {
  rooms = new DevLedgerRooms(new DevLedgerDeals());
  expect(act(ALICE, open)).toBeNull();
  expect(act(REGISTRAR, admit(ALICE))).toBeNull();
  expect(act(REGISTRAR, admit(BOB))).toBeNull();
  rooms.skip(1n);
});

describe('DevLedgerRooms', () => {
  it('runs on the clock when it is given one', () => {
    let now = 1_000;
    const ledger = new DevLedgerRooms(
      new DevLedgerDeals(),
      runningClock(() => now),
    );
    expect(ledger.turn).toBe(1n);
    now += 359_999;
    expect(ledger.turn).toBe(1n);
    now += 1;
    expect(ledger.turn).toBe(2n);
    ledger.skip(3n);
    expect(ledger.turn).toBe(5n);
  });

  it('opens a room once, with rules that can pass', () => {
    expect(act(ALICE, open)).toBe('room exists');
    expect(act(ALICE, { ...open, room: 8n, payoutWindow: 0n })).toBe('invalid rule');
    expect(act(ALICE, { ...open, room: 1n << 63n })).toBe('invalid room number');
    expect(act(ALICE, { ...vote('approve'), room: 8n })).toBe('no such room');
    expect(rooms.room('7')).toMatchObject({ members: 2n, charter: { charterRule: rule } });
    expect(rooms.room('8')).toBeNull();
  });

  it('lets the registrar alone change the members', () => {
    expect(act(ALICE, admit('12'))).toBe('not the registrar');
    expect(act(REGISTRAR, admit(ALICE))).toBe('nothing to change');
    expect(act(REGISTRAR, admit(ALICE, false))).toBeNull();
    expect(act(REGISTRAR, admit(ALICE, false))).toBe('nothing to change');
    expect(act(ALICE, { kind: 'proposePayout', ...id, ...pay })).toBe('not a member');
  });

  it('counts one vote of each member who was there first', () => {
    expect(act(ALICE, vote('approve'))).toBe('no such proposal');
    expect(act(REGISTRAR, admit('12'))).toBeNull();
    expect(act(ALICE, { kind: 'proposePayout', ...id, ...pay })).toBeNull();
    expect(act(BOB, { kind: 'proposePayout', ...id, ...pay })).toBe('proposal exists');
    expect(act('13', vote('approve'))).toBe('not a member');
    expect(act('12', vote('approve'))).toBe('joined after the proposal opened');
    expect(act(ALICE, vote('approve'))).toBeNull();
    expect(act(ALICE, vote('reject'))).toBe('already voted');
    expect(rooms.proposal('7', '0')).toMatchObject({ electorate: 3n, approve: 1n, reject: 0n });
    rooms.skip(2n);
    expect(act(BOB, vote('approve'))).toBe('the vote is over');
  });

  it('pays what was voted, when it may, if it can', () => {
    act(ALICE, { kind: 'proposePayout', ...id, ...pay });
    act(ALICE, vote('approve'));
    const enact = { kind: 'enactPayout', ...id, ...pay } as const;
    expect(act('99', enact)).toBe('not enactable');
    rooms.skip(2n);
    expect(act('99', { ...enact, amount: 6n })).toBe('another effect than was voted');
    expect(act('99', enact, false)).toBe('insufficient balance');
    expect(act('99', enact)).toEqual({
      from: ledgerTreasuryAccount(`${room}`),
      resource: '2',
      credits: [{ recipient: '11', amount: 5n }],
    });
    expect(act('99', enact)).toBe('not enactable');
    expect(act('99', { ...enact, proposal: 1n })).toBe('no such proposal');
  });

  it('replaces the officers, whom the steward cannot save', () => {
    act(ALICE, { kind: 'proposeOfficers', ...id, ...officers });
    expect(act(STEWARD, { kind: 'cancelProposal', ...id })).toBe(
      'officers cannot cancel their replacement',
    );
    act(ALICE, vote('approve'));
    rooms.skip(2n);
    expect(act(ALICE, { kind: 'enactOfficers', ...id, ...officers })).toBeNull();
    expect(rooms.room('7')).toMatchObject({ registrar: '20', steward: '21' });
  });

  it('replaces the charter and its rules', () => {
    const next = { ...charter, charterHash: new Uint8Array(32).fill(1), payoutQuorumBps: 1n };
    expect(act(ALICE, { kind: 'proposeCharter', ...id, ...next, charterGrace: 0n })).toBe(
      'invalid rule',
    );
    act(ALICE, { kind: 'proposeCharter', ...id, ...next });
    act(ALICE, vote('approve'));
    rooms.skip(2n);
    expect(act(ALICE, { kind: 'enactCharter', ...id, ...next })).toBeNull();
    expect(rooms.room('7')?.charter).toMatchObject({
      charterHash: `0x${'01'.repeat(32)}`,
      payoutRule: { quorumBps: 1n },
    });
  });

  it('lets the steward cancel any other proposal, once', () => {
    act(ALICE, { kind: 'proposePayout', ...id, ...pay });
    expect(act(ALICE, { kind: 'cancelProposal', ...id })).toBe('not the steward');
    expect(act(STEWARD, { kind: 'cancelProposal', ...id })).toBeNull();
    expect(act(STEWARD, { kind: 'cancelProposal', ...id })).toBe('no pending proposal');
    expect(act(ALICE, vote('approve'))).toBe('the vote is over');
  });
});
