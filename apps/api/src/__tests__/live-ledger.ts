// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The whole Knomosis system for a test: the contracts on a local L1 node, and the
// daemons an operator runs, behind the gateway.  Time is L1's block number, so the
// test decides how much of it passes.  Knomosis's `scripts/e2e.sh -- <command>`
// builds the programs, starts the node, deploys, and runs the command with the
// variables read here.

import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  hexAddressSchema,
  hexBytes32Schema,
  type LedgerUnsignedAction,
  ledgerTypedData,
} from '@licio/shared';
import {
  type Abi,
  bytesToHex,
  concatHex,
  encodeFunctionData,
  type Hex,
  hexToBytes,
  numberToHex,
  parseAbi,
  parseEther,
} from 'viem';
import { generatePrivateKey, type PrivateKeyAccount, privateKeyToAccount } from 'viem/accounts';
import { z } from 'zod';
import { HttpKnomosisGateway } from '../knomosis/gateway.js';
import { KNOMOSIS_PIN } from '../knomosis/pin.js';
import { ledgerSignatureBytes } from '../knomosis/signatures.js';

const NODE = 'http://127.0.0.1:8545';
const TOKEN = '0123456789abcdef';
const BLOCK_MS = 12_000;
const TURN_BLOCKS = 30;
const PERIOD_BLOCKS = 60 * TURN_BLOCKS;
/** The block of a period that draws for the next one, and how long a sequencer may
 *  wait before it tells the inbox: it lets others go first. */
const DRAW_BLOCK = 300;
const DRAW_WAIT = 17 * TURN_BLOCKS;
/** Where the chain of claims has the first period that is not settled. */
const MARKER_SLOT = 0;
/** After so many blocks more, L1 cannot take a block back. */
const FINAL_BLOCKS = 100;

const ABI = parseAbi([
  'function START() view returns (uint256)',
  'function enter(uint256 place)',
  'function enqueue(bytes action, uint256 latest)',
  'function accountOf(address owner) view returns (uint64)',
  'function drawOf(uint256 period) view returns (uint256)',
  'function slots(uint256 turn) view returns (uint256)',
  'function depositETHWithFee(uint256 amount, uint16 feeBps)',
]);

const address = hexAddressSchema.transform((text) => text as Hex);

/** What a deployment writes down, checked before any of it is sent to a node.  The
 *  test makes its own money and blocks, so it takes a local chain only. */
const manifestSchema = z.object({
  chainId: z.literal(31337),
  deploymentId: hexBytes32Schema,
  contracts: z.object({
    KnomosisBridge: address,
    KnomosisClaimChain: address,
    KnomosisInbox: address,
    KnomosisSequencerBond: address,
  }),
});
type Contracts = z.infer<typeof manifestSchema>['contracts'];

async function rpc<T>(method: string, ...params: unknown[]): Promise<T> {
  const answer = await fetch(NODE, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const { result, error } = (await answer.json()) as { result: T; error?: { message: string } };
  if (error !== undefined) throw new Error(`${method}: ${error.message}`);
  return result;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what: string, holds: () => Promise<boolean>): Promise<void> {
  for (const end = Date.now() + 120_000; !(await holds()); await sleep(200)) {
    if (Date.now() > end) throw new Error(`${what} did not happen`);
  }
}

/** The number of the block that opened turn 0. */
let start = 0;

/** The newest block, counted from there. */
const height = async (): Promise<number> => Number(await rpc<Hex>('eth_blockNumber')) - start;

/** The base fee falls with every empty block.  A turn that opens at a low one and
 *  is posted at a high one costs more than its signers agreed to, so each block
 *  gets the same. */
async function mine(blocks: number): Promise<void> {
  for (let more = blocks; more > 0; more -= 1) {
    await rpc('anvil_setNextBlockBaseFeePerGas', '0x3b9aca00');
    await rpc('anvil_mine', '0x1');
  }
}

const mineTo = async (block: number): Promise<void> => mine(block - (await height()));

/** Give the newest block this number.  The node needs half an hour to mine a week,
 *  so of the blocks between there are only copies of the one before, where they
 *  open a turn.  The node knows the state of the last ones only: those are mined. */
async function jumpTo(target: number): Promise<void> {
  const block = target - FINAL_BLOCKS;
  if (block <= (await height()) + 1) return mineTo(target);
  await mine(1);
  const from = await height();
  const dump = gunzipSync(hexToBytes(await rpc<Hex>('anvil_dumpState')));
  const state = JSON.parse(dump.toString());
  const newest = state.blocks.find(
    (one: { header: { number: Hex } }) => Number(one.header.number) === state.best_block_number,
  );
  const between = Array.from({ length: block - from }, (_, n) => from + n + 1);
  const kept = between.filter((n) => n % TURN_BLOCKS === 0 || n === block);
  const blocks = kept.map((n) => ({
    ...newest,
    header: { ...newest.header, number: `0x${(start + n).toString(16)}` },
  }));
  // What is left out stays as it is.
  const moved = {
    ...state,
    blocks,
    transactions: [],
    accounts: {},
    block: { ...state.block, number: `0x${(start + block).toString(16)}` },
    best_block_number: start + block,
  };
  await rpc('anvil_loadState', bytesToHex(gzipSync(JSON.stringify(moved))));
  await mineTo(target);
}

/** The gateway, which answers a submission once its reads have the action. */
class SettledGateway extends HttpKnomosisGateway {
  /** The turns whose actions L1 does not have yet, with the slots that the queue
   *  has in them already. */
  readonly unposted = new Map<number, bigint>();

  constructor(
    config: ConstructorParameters<typeof HttpKnomosisGateway>[0],
    private readonly slots: (turn: number) => Promise<bigint>,
  ) {
    super(config);
  }

  override async submitAction(input: Parameters<HttpKnomosisGateway['submitAction']>[0]) {
    const turn = Math.floor((await height()) / TURN_BLOCKS);
    const verdict = await super.submitAction(input);
    if (verdict.kind !== 'accepted') return verdict;
    if (!this.unposted.has(turn)) this.unposted.set(turn, await this.slots(turn));
    const { signer, nonce } = input.signedAction;
    await until('the action', async () => {
      const read = await this.getAccount(`${signer}`);
      return read.kind === 'ok' && BigInt(read.value.nextNonce) > nonce;
    });
    return verdict;
  }
}

export class LiveLedger {
  readonly #keys = new Map<string, PrivateKeyAccount>();
  #accounts = 4;

  private constructor(
    readonly gateway: SettledGateway,
    private readonly contracts: Contracts,
    /** The daemons' output and state. */
    private readonly run: string,
    private readonly stop: () => Promise<void>,
  ) {}

  /** Start the daemons, with a sequencer that has every turn. */
  static async start(): Promise<LiveLedger> {
    const path = process.env['KNOMOSIS_L1_MANIFEST'] ?? '';
    const { deploymentId, contracts } = manifestSchema.parse(
      JSON.parse(readFileSync(path, 'utf8')),
    );
    const dir = mkdtempSync(join(tmpdir(), 'licio-ledger-'));
    // The node keeps blobs but knows no beacon blocks.
    const beacon = createServer(async (request, response) => {
      const hash = new URL(request.url ?? '', NODE).searchParams.get('versioned_hashes');
      response.end(JSON.stringify({ data: [await rpc('anvil_getBlobByHash', hash)] }));
    });
    await new Promise<void>((resolve) => beacon.listen(0, '127.0.0.1', resolve));
    const sequencer = generatePrivateKey();
    const keyFile = join(dir, 'sequencer');
    writeFileSync(keyFile, sequencer.slice(2), { mode: 0o600 });
    const root = process.env['KNOMOSIS_ROOT'] ?? '';
    let stack: ChildProcess | undefined;
    const ledger: LiveLedger = new LiveLedger(
      new SettledGateway(
        {
          baseUrl: 'http://127.0.0.1:18080',
          bearerToken: TOKEN,
          expected: {
            contractVersion: KNOMOSIS_PIN.gateway_contract_version,
            deploymentId: deploymentId.slice(2),
          },
        },
        (turn) => ledger.#view('KnomosisInbox', 'slots', BigInt(turn)),
      ),
      contracts,
      join(dir, 'run'),
      async () => {
        beacon.close();
        // The script stops the daemons before it ends itself.
        const ended = new Promise((resolve) => stack?.once('exit', resolve) ?? resolve(null));
        if (stack?.kill()) await ended;
      },
    );
    start = Number(await ledger.#view('KnomosisInbox', 'START'));
    const owner = privateKeyToAccount(sequencer);
    await ledger.#join(owner);
    await ledger.#send(owner.address, 'KnomosisSequencerBond', 'enter', [0n], '4');
    stack = spawn(join(root, 'scripts/knomosis_l2_sepolia_stack.sh'), {
      stdio: 'inherit',
      env: {
        ...process.env,
        MANIFEST: path,
        RUNDIR: ledger.run,
        KNOMOSIS_BIN: process.env['KNOMOSIS_PRODUCTION_BINARY'],
        RUST_BIN_DIR: join(root, 'runtime/target/debug'),
        HOST_ADDR: '127.0.0.1:19101',
        EVENTS_ADDR: '127.0.0.1:19102',
        GW_LISTEN: '127.0.0.1:18080',
        GW_TOKEN: TOKEN,
        // Weeks go by in a minute here, with all their reads.
        KNX_GW_RATE_LIMIT_RPS: '0',
        L1_RPC_URL: NODE,
        L1_BEACON_URL: `http://127.0.0.1:${(beacon.address() as AddressInfo).port}`,
        SEQUENCER_KEY_FILE: keyFile,
      },
    });
    const ready = () =>
      fetch('http://127.0.0.1:18080/readyz').then(
        (answer) => answer.ok,
        () => false,
      );
    await until('the gateway', ready);
    await ledger.#admitted();
    // A seat that is new now has turns from the third period on.
    await ledger.#enterPeriod(2);
    return ledger;
  }

  async close(): Promise<void> {
    await this.stop();
  }

  /** Somebody new, with a key and money on the ledger. */
  async person(): Promise<Hex> {
    const key = privateKeyToAccount(generatePrivateKey());
    await this.#join(key);
    return key.address.toLowerCase() as Hex;
  }

  /** The key's owner as the server's registrar has it. */
  async registrarKey(): Promise<Hex> {
    const secret = generatePrivateKey();
    await this.#join(privateKeyToAccount(secret));
    return secret;
  }

  async #join(key: PrivateKeyAccount): Promise<void> {
    this.#keys.set(key.address.toLowerCase(), key);
    // `replaceKey`: its number, the account, and the key with its length.
    const account = this.#accounts++;
    const compressed = `0x${Number(`0x${key.publicKey.slice(-1)}`) % 2 === 0 ? '02' : '03'}${key.publicKey.slice(4, 68)}`;
    const action = concatHex([bytesToHex(new Uint8Array([4, 1, account, 33])), compressed as Hex]);
    const latest = BigInt(Math.floor((await height()) / TURN_BLOCKS) + 100);
    await this.#send(key.address, 'KnomosisInbox', 'enqueue', [action, latest], '1');
    const half = [parseEther('0.5'), 5000];
    await this.#send(key.address, 'KnomosisBridge', 'depositETHWithFee', half, '1');
  }

  /** Wait until the queue has run and everybody who came has an account. */
  async admit(): Promise<void> {
    await this.#admitted();
    await this.#turnOpens();
  }

  async #admitted(): Promise<void> {
    await mineTo((await height()) + 4 * TURN_BLOCKS);
    for (const address of this.#keys.keys()) {
      await until(`the account of ${address}`, async () => {
        const read = await this.gateway.getAccountByAddress(address);
        if (read.kind !== 'ok' || read.value.signerAddress === null) return false;
        const { actorId } = read.value;
        const balances = await this.gateway.getBalances(actorId);
        return balances.kind === 'ok' && Object.keys(balances.value.balances).length > 0;
      });
    }
  }

  async sign(address: string, action: LedgerUnsignedAction, salt: Hex): Promise<Uint8Array> {
    const key = this.#keys.get(address.toLowerCase());
    if (key === undefined) throw new Error(`no key for ${address}`);
    const { domain, primaryType, types, message } = ledgerTypedData(action, salt);
    const signature = await key.signTypedData({
      domain: { ...domain, salt },
      types: { [primaryType]: types[primaryType] ?? [] },
      primaryType,
      message,
    });
    return ledgerSignatureBytes(signature);
  }

  /** Let at least so much time pass, and return how much did.  Whatever ran
   *  before is on L1 for good then. */
  async pass(ms: number): Promise<number> {
    const from = await height();
    const target = from + Math.ceil(ms / BLOCK_MS);
    const turns = [...this.gateway.unposted];
    if (turns.length > 0) {
      await mineTo((Math.max(...turns.map(([turn]) => turn)) + 1) * TURN_BLOCKS);
      for (const [turn, queued] of turns) {
        await until(`turn ${turn} on L1`, async () => {
          // The poster looks once a second, and has some blocks to post in.
          await mine(1);
          await sleep(800);
          return (await this.#view('KnomosisInbox', 'slots', BigInt(turn))) > queued;
        });
      }
      this.gateway.unposted.clear();
      await mineTo((await height()) + FINAL_BLOCKS);
    }
    if (target - (await height()) <= PERIOD_BLOCKS / 4) await mineTo(target);
    else {
      // Half a day has every draw, which a jury needs.  A longer time skips some.
      const period = Math.ceil(target / PERIOD_BLOCKS);
      if (from / PERIOD_BLOCKS < period - 1) await this.#enterPeriod(period - 1);
      await this.#enterPeriod(period);
    }
    await this.#turnOpens();
    return ((await height()) - from) * BLOCK_MS;
  }

  /** Wait until the ledger has followed L1 up to the turn that is open now.  A
   *  daemon that is still reading does not find the blocks that a jump leaves out,
   *  and the gateway knows nothing of a turn that nobody holds. */
  async #caughtUp(): Promise<void> {
    const turn = Math.floor((await height()) / TURN_BLOCKS);
    await until(`turn ${turn} on the ledger`, async () =>
      readFileSync(join(this.run, 'l1.out'), 'utf8').includes(`followed L1 turn=${turn} `),
    );
  }

  /** Wait until what is sent goes into the turn that is open on L1. */
  async #turnOpens(): Promise<void> {
    await this.#caughtUp();
    await until('an open turn', async () => (await this.gateway.getLimits()).kind === 'ok');
  }

  /** Go to a block.  No sequencer has a turn while the claims of the ledger's
   *  roots are nine days behind, and nobody claims here: Knomosis tests that
   *  itself.  So L1 gets told that what is over is settled. */
  async #jumpTo(block: number): Promise<void> {
    await jumpTo(block);
    const settled = Math.max(0, Math.floor(block / PERIOD_BLOCKS) - 1);
    const word = (value: number) => numberToHex(value, { size: 32 });
    const chain = this.contracts.KnomosisClaimChain;
    await rpc('anvil_setStorageAt', chain, word(MARKER_SLOT), word(settled));
  }

  /** Go to the start of a period.  The sequencer draws for it in the one before,
   *  and has no turn in a period without a draw. */
  async #enterPeriod(period: number): Promise<void> {
    const draws = (period - 1) * PERIOD_BLOCKS + DRAW_BLOCK;
    await this.#caughtUp();
    // L1 has to make that block itself: the inbox checks its header.
    if ((await height()) < draws) await this.#jumpTo(draws - 1);
    if ((await height()) < draws + DRAW_WAIT) await mineTo(draws + DRAW_WAIT);
    await until(`the draw of period ${period}`, async () => {
      await mine(1);
      return (await this.#view('KnomosisInbox', 'drawOf', BigInt(period))) > 0n;
    });
    await mineTo((await height()) + FINAL_BLOCKS);
    await this.#caughtUp();
    await this.#jumpTo(period * PERIOD_BLOCKS - 1);
    await mine(2);
  }

  async #view(contract: keyof Contracts, functionName: string, ...args: bigint[]): Promise<bigint> {
    const data = encodeFunctionData({ abi: ABI as Abi, functionName, args });
    return BigInt(await rpc<Hex>('eth_call', { to: this.contracts[contract], data }, 'latest'));
  }

  async #send(
    from: Hex,
    contract: keyof Contracts,
    functionName: string,
    args: readonly unknown[],
    ether: string,
  ): Promise<void> {
    const call = {
      from,
      to: this.contracts[contract],
      data: encodeFunctionData({ abi: ABI as Abi, functionName, args }),
      value: `0x${parseEther(ether).toString(16)}`,
      gas: '0xf00000',
    };
    await rpc('anvil_setBalance', from, `0x${parseEther('100').toString(16)}`);
    await rpc('anvil_impersonateAccount', from);
    const hash = await rpc<Hex>('eth_sendTransaction', call);
    let receipt: { status: Hex } | null = null;
    await until(`${functionName} on L1`, async () => {
      receipt = await rpc<typeof receipt>('eth_getTransactionReceipt', hash);
      return receipt !== null;
    });
    if (Object(receipt).status !== '0x1') {
      throw new Error(`${functionName} failed on L1: ${JSON.stringify(receipt)}`);
    }
  }
}
