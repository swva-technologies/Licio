// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Licio's registrar on the ledger (GL.7): the one key the server holds there.
// It signs what puts an account on a room's list of voters or takes it off, and
// what opens and keeps the pool of jurors; nothing else.  Everything it signs is public.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { type LedgerAction, type LedgerUnsignedAction, ledgerTypedData } from '@licio/shared';
import { isHex } from 'viem';
import { generatePrivateKey, type PrivateKeyAccount, privateKeyToAccount } from 'viem/accounts';
import type { KnomosisGateway } from '../knomosis/gateway.js';
import { KNOMOSIS_PIN, ledgerSalt } from '../knomosis/pin.js';
import { ledgerSignatureBytes } from '../knomosis/signatures.js';
import { gatewayDeployment } from '../knomosis/wiring.js';

export interface Registrar {
  /** Its account's number, or null while the ledger has none for it or is away. */
  account(): Promise<string | null>;
  /** `declined` also when the account already has, or lacks, the role. */
  setRole(role: { room: string; actor: string; member: boolean }): Promise<RegistrarVerdict>;
  openPool(pool: {
    pool: string;
    resource: string;
    largestDeal: string;
  }): Promise<RegistrarVerdict>;
  /** Give the pool's next place to an account, or remove its juror with 0. */
  setPlace(place: { pool: string; place: string; juror: string }): Promise<RegistrarVerdict>;
}

export type RegistrarVerdict = 'accepted' | 'declined' | 'unavailable';

/** No ledger, so no registrar: rooms cannot be opened, nor voters registered. */
const noRegistrar: Registrar = {
  account: async () => null,
  setRole: async () => 'unavailable',
  openPool: async () => 'unavailable',
  setPlace: async () => 'unavailable',
};

/**
 * The registrar this server is.  Its key comes from a file, never from the
 * environment, and a file that cannot be used stops the start.  Outside
 * production a server without one makes a key for its in-memory ledger.
 */
export function loadRegistrar(
  env: { NODE_ENV: string; KNOMOSIS_REGISTRAR_KEY_FILE?: string | undefined },
  gateway: () => KnomosisGateway | null,
): Registrar {
  const file = env.KNOMOSIS_REGISTRAR_KEY_FILE;
  if (file === undefined && env.NODE_ENV === 'production') return noRegistrar;
  const key = file === undefined ? generatePrivateKey() : readFileSync(file, 'utf8').trim();
  // Never the value: this message is logged.
  if (!isHex(key) || key.length !== 66) {
    throw new Error('KNOMOSIS_REGISTRAR_KEY_FILE does not hold a 0x-prefixed 32-byte key');
  }
  return new KeyRegistrar(key, ledgerSalt(gatewayDeployment(KNOMOSIS_PIN.deployments)), gateway);
}

export class KeyRegistrar implements Registrar {
  readonly #key: PrivateKeyAccount;
  /** The next nonce by this process's own count: an accepted action may not be
   *  in the gateway's reads yet. */
  #next = 0n;
  /** One action at a time, so that no two take the same nonce. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(
    privateKey: `0x${string}`,
    private readonly salt: `0x${string}`,
    private readonly gateway: () => KnomosisGateway | null,
  ) {
    this.#key = privateKeyToAccount(privateKey);
  }

  async account(): Promise<string | null> {
    return (await this.#account())?.actorId ?? null;
  }

  async #account() {
    const read = await this.gateway()?.getAccountByAddress(this.#key.address);
    return read?.kind === 'ok' ? read.value : null;
  }

  setRole({ room, actor, member }: Parameters<Registrar['setRole']>[0]) {
    return this.#sign({ kind: 'setRole', room: BigInt(room), actor: BigInt(actor), member });
  }

  openPool({ pool, resource, largestDeal }: Parameters<Registrar['openPool']>[0]) {
    return this.#sign({
      kind: 'openPool',
      pool: BigInt(pool),
      resource: BigInt(resource),
      largestDeal: BigInt(largestDeal),
    });
  }

  setPlace({ pool, place, juror }: Parameters<Registrar['setPlace']>[0]) {
    return this.#sign({
      kind: 'setPlace',
      pool: BigInt(pool),
      place: BigInt(place),
      juror: BigInt(juror),
    });
  }

  #sign(action: LedgerAction): Promise<RegistrarVerdict> {
    const result = this.#queue.then(() => this.#submit(action));
    this.#queue = result.catch(() => {});
    return result;
  }

  async #submit(action: LedgerAction): Promise<RegistrarVerdict> {
    const gateway = this.gateway();
    const account = await this.#account();
    const proposed = await gateway?.getLimits();
    if (gateway === null || account === null || proposed?.kind !== 'ok') return 'unavailable';
    const nextNonce = BigInt(account.nextNonce);
    const nonce = nextNonce > this.#next ? nextNonce : this.#next;
    const unsigned: LedgerUnsignedAction = {
      action,
      signer: BigInt(account.actorId),
      nonce,
      limits: {
        maxCharge: BigInt(proposed.value.maxCharge),
        lastTurn: BigInt(proposed.value.lastTurn),
        relayOnly: false,
      },
    };
    const { domain, primaryType, types, message } = ledgerTypedData(unsigned, this.salt);
    const signature = await this.#key.signTypedData({
      domain: { ...domain, salt: this.salt },
      types: { [primaryType]: types[primaryType] ?? [] },
      primaryType,
      message,
    });
    const verdict = await gateway.submitAction({
      signedAction: { ...unsigned, signature: ledgerSignatureBytes(signature) },
      idempotencyKey: randomUUID(),
    });
    // A nonce that was not taken up must not hold back every later action.
    this.#next = verdict.kind === 'accepted' ? nonce + 1n : 0n;
    if (verdict.kind === 'accepted' || verdict.kind === 'declined') return verdict.kind;
    return 'unavailable';
  }
}
