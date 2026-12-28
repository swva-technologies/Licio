// SPDX-License-Identifier: AGPL-3.0-or-later
//
// GATED contract test (LI.3): Licio's client against the real gateway of the
// pinned Knomosis release, in its demo mode.  The gateway serves the real wire
// format over a small fixed ledger, and its demo ledger accepts every action.
// Run when KNOMOSIS_GATEWAY_BIN names the binary (CI builds it from the commit
// that pin.config.json names).
//
//   KNOMOSIS_GATEWAY_BIN=…/knomosis-gateway pnpm test knomosis-gateway-contract

import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { ledgerTreasuryAccount } from '@licio/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type GatewayEvent, HttpKnomosisGateway } from '../knomosis/gateway.js';
import { balanceChangedSchema, nonceAdvancedSchema } from '../knomosis/gateway-schemas.js';
import { KNOMOSIS_PIN } from '../knomosis/pin.js';

const BINARY = process.env['KNOMOSIS_GATEWAY_BIN'];
const DEPLOYMENT = '6c6f63616c';
const TOKEN = 'contract-test';
/** The address of private key 1, which the demo ledger knows as account 4. */
const DEMO_ADDRESS = '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf';

describe.skipIf(!BINARY)('the pinned gateway, in demo mode', () => {
  let directory: string;
  let gateway: ChildProcess;
  let client: (over?: { contractVersion?: string; deploymentId?: string }) => HttpKnomosisGateway;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'knomosis-contract-'));
    const tokenFile = join(directory, 'token');
    writeFileSync(tokenFile, TOKEN, { mode: 0o600 });
    gateway = spawn(
      BINARY ?? '',
      `--dev --listen 127.0.0.1:0 --deployment-id ${DEPLOYMENT} --auth-token-file ${tokenFile}`.split(
        ' ',
      ),
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    const listen = await new Promise<string>((resolve, reject) => {
      gateway.once('error', reject);
      gateway.once('exit', (code) => reject(new Error(`the gateway stopped (${code})`)));
      if (gateway.stdout === null) return;
      createInterface(gateway.stdout).on('line', (line) => {
        const address = /"message":"knomosis-gateway listening".*"listen":"([^"]+)"/.exec(line);
        if (address?.[1] !== undefined) resolve(address[1]);
      });
    });
    client = (over = {}) =>
      new HttpKnomosisGateway({
        baseUrl: `http://${listen}`,
        bearerToken: TOKEN,
        expected: {
          contractVersion: KNOMOSIS_PIN.gateway_contract_version,
          deploymentId: DEPLOYMENT,
          ...over,
        },
      });
  });

  afterAll(() => {
    gateway.kill();
    rmSync(directory, { recursive: true, force: true });
  });

  it('serves the pinned contract, and a client pinned to another refuses it', async () => {
    expect(await client().getBudget('1')).toMatchObject({ kind: 'ok' });
    for (const over of [{ contractVersion: '0.0.1' }, { deploymentId: 'ff' }]) {
      expect(await client(over).getBudget('1')).toMatchObject({ kind: 'unavailable' });
    }
  });

  it('reads accounts by address and by id', async () => {
    const account = { actorId: '4', signerAddress: DEMO_ADDRESS, nextNonce: '0' };
    expect(await client().getAccountByAddress(DEMO_ADDRESS)).toMatchObject({ value: account });
    expect(await client().getAccount('4')).toMatchObject({ value: account });
    expect(await client().getAccount('1')).toMatchObject({ value: { nextNonce: '1' } });
    expect(await client().getAccountByAddress(`0x${'aa'.repeat(20)}`)).toEqual({ kind: 'missing' });
  });

  it('reads balances, the action budget, a room and its proposal', async () => {
    expect(await client().getBalances('1')).toMatchObject({
      value: { balances: { '0': '920', '1': '24900' } },
    });
    expect(await client().getBudget('1')).toMatchObject({ value: { actorId: '1' } });
    expect(await client().getRoom('1')).toMatchObject({
      value: { room: '1', steward: '3', treasury: ledgerTreasuryAccount('1'), members: 1n },
    });
    expect(await client().getProposal('1', '0')).toMatchObject({
      value: {
        effect: { kind: 'payout', recipient: '1', amount: 5n },
        outcome: 'pending',
        confirming: false,
      },
    });
    expect(await client().getProposal('1', '9')).toEqual({ kind: 'missing' });
    expect(await client().getRoom('9')).toEqual({ kind: 'missing' });
  });

  it('reads a deal, its jury and the pool that the jurors come from', async () => {
    expect(await client().getDeal('2', '0')).toMatchObject({
      value: {
        terms: { payee: '4', amount: 60n, fallbackShare: 60n, pool: '1' },
        accepted: false,
        payeeOffer: null,
        closing: null,
        payeeGivesUp: { toPayer: 66n },
      },
    });
    expect(await client().getJury('2', '0')).toEqual({ kind: 'missing' });
    expect(await client().getDeal('2', '9')).toEqual({ kind: 'missing' });
    expect(await client().getJuryPool('1')).toMatchObject({ value: { keeper: '2', places: 1n } });
    expect(await client().getJuryPlace('1', '0')).toMatchObject({
      value: { juror: '4', left: null },
    });
  });

  it('pages through the events, whose payloads the ingest can read', async () => {
    const events: GatewayEvent[] = [];
    let cursor: string | null = null;
    for (let more = true; more; ) {
      const page = await client().getEvents(cursor, 2);
      if (page.kind !== 'events') throw new Error(JSON.stringify(page));
      events.push(...page.events);
      cursor = page.nextCursor;
      more = page.hasMore;
    }
    const payloads = (type: string) => events.filter((e) => e.type === type).map((e) => e.payload);
    expect(payloads('balanceChanged').map((p) => balanceChangedSchema.parse(p))[0]).toEqual({
      resource: '0',
      actor: '1',
      oldValue: '1000',
      newValue: '900',
    });
    expect(payloads('nonceAdvanced').map((p) => nonceAdvancedSchema.parse(p))).toEqual([
      { actor: '1', oldNonce: '0' },
    ]);
  });

  it('says that an action would run, and takes it once it is signed', async () => {
    const limits = await client().getLimits();
    if (limits.kind !== 'ok') throw new Error(JSON.stringify(limits));
    const signedAction = {
      action: { kind: 'transfer', resource: 0n, sender: 1n, recipient: 2n, amount: 3n },
      signer: 1n,
      nonce: 1n,
      limits: {
        maxCharge: BigInt(limits.value.maxCharge),
        lastTurn: BigInt(limits.value.lastTurn),
        relayOnly: false,
      },
      signature: new Uint8Array(65),
    } as const;
    const { signature: _, ...unsigned } = signedAction;
    expect(await client().checkAction(unsigned)).toMatchObject({
      value: { runs: true, conditions: [{ name: 'paysSomething', holds: true }] },
    });
    expect(
      await client().submitAction({ signedAction, idempotencyKey: crypto.randomUUID() }),
    ).toEqual({ kind: 'accepted', seq: expect.stringMatching(/^[1-9]\d*$/) });
  });
});
