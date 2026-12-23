// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { type LedgerVoteRecord, ledgerVoteStanding } from '../ledger-vote.js';

// Ten members, a fifth must vote, more than half must approve; the vote takes
// turns 5 and 6, the delay turn 7, and it may be enacted in turns 8 and 9.
const record = (over: Partial<LedgerVoteRecord> = {}): LedgerVoteRecord => ({
  rule: {
    quorumBps: 2_000n,
    thresholdBps: 5_000n,
    minApprovals: 1n,
    window: 2n,
    delay: 1n,
    grace: 2n,
  },
  opened: 5n,
  turn: 5n,
  electorate: 10n,
  approve: 2n,
  reject: 1n,
  abstain: 0n,
  outcome: 'pending',
  ...over,
});

describe('ledgerVoteStanding', () => {
  it.each([
    [5n, 'voting'],
    [6n, 'voting'],
    [7n, 'waiting'],
    [8n, 'enactable'],
    [9n, 'enactable'],
    [10n, 'lapsed'],
  ] as const)('a passing proposal in turn %s is %s', (turn, state) => {
    expect(ledgerVoteStanding(record({ turn }))).toEqual({
      state,
      passing: true,
      votingEnds: 7n,
      enactableFrom: 8n,
      enactableUntil: 10n,
    });
  });

  it.each([
    ['a tie', { approve: 1n, reject: 1n }, false],
    ['one vote short of the quorum', { approve: 1n, reject: 0n }, false],
    ['an abstention that makes the quorum', { approve: 1n, reject: 0n, abstain: 1n }, true],
    ['abstentions alone', { approve: 0n, reject: 0n, abstain: 9n }, false],
    ['nobody in a room with no members', { electorate: 0n, approve: 0n, reject: 0n }, false],
  ])('%s: passing is %s', (_name, over, passing) => {
    expect(ledgerVoteStanding(record(over)).passing).toBe(passing);
    expect(ledgerVoteStanding(record({ ...over, turn: 7n })).state).toBe(
      passing ? 'waiting' : 'rejected',
    );
  });

  it('counts approvals, not votes, where 2 of 3 must approve', () => {
    const rule = { ...record().rule, minApprovals: 2n };
    const three = { rule, electorate: 3n, reject: 0n };
    expect(ledgerVoteStanding(record({ ...three, approve: 1n, abstain: 2n })).passing).toBe(false);
    expect(ledgerVoteStanding(record({ ...three, approve: 2n })).passing).toBe(true);
  });

  it('says what was done, whatever the turn', () => {
    for (const outcome of ['enacted', 'cancelled'] as const) {
      expect(ledgerVoteStanding(record({ outcome })).state).toBe(outcome);
    }
  });
});
