// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-S.3.1a — MLS wrapper tests.  Vector conformance for RFC 9420 itself is
// delegated to the `ts-mls` library's CI (it replays the official MLS test
// vectors); these tests pin the WRAPPER behavior and the integration semantics
// Licio depends on: the cipher-suite pin, the add/remove/commit epoch
// advancement, multi-device convergence via Welcome, the shared epoch
// authenticator, and group-state serialization.
import { describe, expect, it } from 'vitest';
import {
  addMember,
  applyCommit,
  createGroup,
  currentEpoch,
  decodeCommit,
  decodeWelcomeMessage,
  deserializeGroupState,
  encodeCommit,
  encodeWelcomeMessage,
  epochAuthenticator,
  generateMemberKeyPackage,
  keyPackageIdentity,
  MLS_CIPHERSUITE_ID,
  MLS_CIPHERSUITE_NAME,
  type MlsGroup,
  mlsRoomEpochSecret,
  processWelcome,
  ratchetTree,
  removeMember,
  roomAuthenticationService,
  serializeGroupState,
} from '../crypto/mls.js';
import { utf8 } from '../crypto/runtime.js';
import savedByV1 from './fixtures/group-state-ts-mls-1.json' with { type: 'json' };

const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

async function twoDeviceGroup(): Promise<{
  alice: MlsGroup;
  bob: MlsGroup;
  bobKp: Awaited<ReturnType<typeof generateMemberKeyPackage>>;
}> {
  const aliceKp = await generateMemberKeyPackage(utf8('alice'));
  const bobKp = await generateMemberKeyPackage(utf8('bob'));
  let alice = await createGroup(utf8('room-1'), aliceKp);
  const add = await addMember(alice, bobKp.publicPackage);
  alice = add.group;
  if (!add.welcome) throw new Error('expected a Welcome from the Add commit');
  const bob = await processWelcome(add.welcome, bobKp, ratchetTree(alice));
  return { alice, bob, bobKp };
}

// The §11.3 authority predicate is a ROOM-layer concept (it reads the reducer's capability state);
// at the MLS-mechanics layer every committer here is a valid member, so accept any committer.
const ANY_COMMITTER = (): boolean => true;

describe('§10.9 applyCommit — an existing member advances to the committer epoch', () => {
  it('advances a non-committer to the new epoch + converges the epoch authenticator', async () => {
    const aliceKp = await generateMemberKeyPackage(utf8('alice'));
    const bobKp = await generateMemberKeyPackage(utf8('bob'));
    const carolKp = await generateMemberKeyPackage(utf8('carol'));
    let alice = await createGroup(utf8('room-x'), aliceKp);
    // Add bob → epoch 1; bob joins via Welcome.
    const addBob = await addMember(alice, bobKp.publicPackage);
    alice = addBob.group;
    if (!addBob.welcome) throw new Error('no welcome for bob');
    let bob = await processWelcome(addBob.welcome, bobKp, ratchetTree(alice));
    expect(currentEpoch(alice)).toBe(1n);
    expect(currentEpoch(bob)).toBe(1n);

    // Add carol → epoch 2 (committed by alice).  Bob is an EXISTING member, not the
    // committer; he must advance to epoch 2 by APPLYING alice's commit.
    const addCarol = await addMember(alice, carolKp.publicPackage);
    alice = addCarol.group;
    if (!addCarol.welcome) throw new Error('no welcome for carol');
    bob = await applyCommit(bob, addCarol.commit, ANY_COMMITTER);

    expect(currentEpoch(alice)).toBe(2n);
    expect(currentEpoch(bob)).toBe(2n);
    // The epoch authenticator is a public commitment to the group state — equal iff
    // both members hold the identical epoch-2 group.
    expect(toHex(epochAuthenticator(bob))).toBe(toHex(epochAuthenticator(alice)));

    // The freshly-added carol also lands at epoch 2 with the same authenticator.
    const carol = await processWelcome(addCarol.welcome, carolKp, ratchetTree(alice));
    expect(currentEpoch(carol)).toBe(2n);
    expect(toHex(epochAuthenticator(carol))).toBe(toHex(epochAuthenticator(alice)));
  });

  it('a Remove commit applied by a remaining member rotates the epoch', async () => {
    const { alice, bob } = await twoDeviceGroup(); // alice+bob at epoch 1
    const carolKp = await generateMemberKeyPackage(utf8('carol'));
    const addCarol = await addMember(alice, carolKp.publicPackage); // epoch 2
    let a = addCarol.group;
    let b = await applyCommit(bob, addCarol.commit, ANY_COMMITTER);
    expect(currentEpoch(b)).toBe(2n);
    // alice removes carol (leaf 2) → epoch 3; bob applies the Remove commit.
    const rm = await removeMember(a, 2);
    a = rm.group;
    b = await applyCommit(b, rm.commit, ANY_COMMITTER);
    expect(currentEpoch(a)).toBe(3n);
    expect(currentEpoch(b)).toBe(3n);
    expect(toHex(epochAuthenticator(b))).toBe(toHex(epochAuthenticator(a)));
  });

  it('the commit + welcome survive the wire codecs (welcome carries the tree via the §6 extension)', async () => {
    const aliceKp = await generateMemberKeyPackage(utf8('alice'));
    const bobKp = await generateMemberKeyPackage(utf8('bob'));
    const carolKp = await generateMemberKeyPackage(utf8('carol'));
    let alice = await createGroup(utf8('room-w'), aliceKp);
    const addBob = await addMember(alice, bobKp.publicPackage);
    alice = addBob.group;
    if (!addBob.welcome) throw new Error('no welcome');
    let bob = await processWelcome(addBob.welcome, bobKp, ratchetTree(alice));

    const addCarol = await addMember(alice, carolKp.publicPackage);
    alice = addCarol.group;
    if (!addCarol.welcome) throw new Error('no welcome');

    // Existing member bob applies the commit AFTER a wire round-trip.
    const commitBytes = encodeCommit(addCarol.commit);
    bob = await applyCommit(bob, decodeCommit(commitBytes), ANY_COMMITTER);
    expect(currentEpoch(bob)).toBe(2n);
    expect(toHex(epochAuthenticator(bob))).toBe(toHex(epochAuthenticator(alice)));

    // Joiner carol processes the Welcome AFTER a wire round-trip, WITHOUT a separate
    // ratchet tree — proving the §6 ratchet_tree extension travels inside the Welcome.
    const welcomeBytes = encodeWelcomeMessage(addCarol.welcome);
    const carol = await processWelcome(decodeWelcomeMessage(welcomeBytes), carolKp);
    expect(currentEpoch(carol)).toBe(2n);
    expect(toHex(epochAuthenticator(carol))).toBe(toHex(epochAuthenticator(alice)));

    // Fail-closed: garbage / wrong-wireformat bytes are rejected.
    expect(() => decodeCommit(new Uint8Array([1, 2, 3]))).toThrow();
    expect(() => decodeWelcomeMessage(encodeCommit(addCarol.commit))).toThrow();
  });

  it('§11.3 gate (PRIV-CRYPTO-1) — REJECTS a commit whose committer the predicate denies, leaving the epoch unadvanced', async () => {
    const { alice, bob } = await twoDeviceGroup(); // alice+bob at epoch 1
    const carolKp = await generateMemberKeyPackage(utf8('carol'));
    const addCarol = await addMember(alice, carolKp.publicPackage); // alice commits → epoch 2
    // The §11.3 predicate denies the committer (e.g. the committer is NOT an admin in the applier's
    // reduced state): the commit is refused and bob does NOT advance — so a forged Add/Remove can
    // never grant or revoke epoch-key access.
    await expect(applyCommit(bob, addCarol.commit, () => false)).rejects.toThrow(/not authorized/);
    expect(currentEpoch(bob)).toBe(1n);
  });

  it('§11.3 gate — passes the committer’s ROOM device id (its leaf basic-credential identity) to the predicate', async () => {
    const grp = await twoDeviceGroup();
    let bob = grp.bob;
    const carolKp = await generateMemberKeyPackage(utf8('carol'));
    const addCarol = await addMember(grp.alice, carolKp.publicPackage); // committed by alice
    let seenCommitter: string | undefined = 'unset';
    bob = await applyCommit(bob, addCarol.commit, (id) => {
      seenCommitter = id;
      return true;
    });
    expect(seenCommitter).toBe('alice');
    expect(currentEpoch(bob)).toBe(2n);
  });
});

describe('MLS cipher-suite pin (§10.2/§10.7)', () => {
  it('pins MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519 = id 1', () => {
    expect(MLS_CIPHERSUITE_NAME).toBe('MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519');
    expect(MLS_CIPHERSUITE_ID).toBe(1);
  });
});

describe('group lifecycle', () => {
  it('createGroup starts at epoch 0', async () => {
    const kp = await generateMemberKeyPackage(utf8('founder'));
    const group = await createGroup(utf8('room'), kp);
    expect(currentEpoch(group)).toBe(0n);
  });

  it('addMember advances the epoch and produces a Welcome', async () => {
    const aliceKp = await generateMemberKeyPackage(utf8('alice'));
    const bobKp = await generateMemberKeyPackage(utf8('bob'));
    const alice0 = await createGroup(utf8('room'), aliceKp);
    const add = await addMember(alice0, bobKp.publicPackage);
    expect(currentEpoch(add.group)).toBe(1n);
    expect(add.welcome).toBeDefined();
  });

  it('processWelcome admits the new device at the committing epoch, converging state', async () => {
    const { alice, bob } = await twoDeviceGroup();
    expect(currentEpoch(alice)).toBe(1n);
    expect(currentEpoch(bob)).toBe(1n);
    // Both members at the same epoch share the epoch authenticator (group-state commitment).
    expect(toHex(epochAuthenticator(alice))).toBe(toHex(epochAuthenticator(bob)));
  });

  it('removeMember advances the epoch and changes the group commitment', async () => {
    const { alice } = await twoDeviceGroup();
    // remove bob (leaf index 1; alice is leaf 0)
    const removed = await removeMember(alice, 1);
    expect(currentEpoch(removed.group)).toBe(2n);
    expect(toHex(epochAuthenticator(removed.group))).not.toBe(toHex(epochAuthenticator(alice)));
  });

  it('serializes and restores a group handle (epoch + commitment preserved)', async () => {
    const { alice } = await twoDeviceGroup();
    const bytes = serializeGroupState(alice);
    const restored = await deserializeGroupState(bytes);
    expect(currentEpoch(restored)).toBe(currentEpoch(alice));
    expect(toHex(epochAuthenticator(restored))).toBe(toHex(epochAuthenticator(alice)));
  });

  it('deserializeGroupState rejects trailing bytes after a complete group state', async () => {
    const { alice } = await twoDeviceGroup();
    const bytes = serializeGroupState(alice);
    const withSuffix = new Uint8Array([...bytes, 0]);
    await expect(deserializeGroupState(withSuffix)).rejects.toThrow(
      /not a single complete MLS group state/,
    );
  });
});

describe('a group saved by ts-mls 1.x', () => {
  // Written by the wrapper over `ts-mls` 1.6.4: alice and bob at epoch 2, with carol
  // in the group, and alice's commit that removes carol.
  const bytes = (value: string) => new Uint8Array(Buffer.from(value, 'base64'));

  it('opens with the same epoch, commitment and room secret', async () => {
    for (const saved of [savedByV1.aliceState, savedByV1.bobState]) {
      const group = await deserializeGroupState(bytes(saved));
      expect(currentEpoch(group)).toBe(2n);
      expect(epochAuthenticator(group)).toEqual(bytes(savedByV1.epochAuthenticator));
      expect(await mlsRoomEpochSecret(group, utf8('context'))).toEqual(
        bytes(savedByV1.roomEpochSecret),
      );
    }
  });

  it('applies a commit that 1.x wrote, and is saved in the current encoding from then on', async () => {
    const bob = await deserializeGroupState(bytes(savedByV1.bobState));
    const commit = decodeCommit(bytes(savedByV1.removeCarolCommit));
    const advanced = await applyCommit(bob, commit, (committer) => committer === 'alice');
    expect(currentEpoch(advanced)).toBe(3n);
    expect(epochAuthenticator(advanced)).toEqual(bytes(savedByV1.nextEpochAuthenticator));

    const restored = await deserializeGroupState(serializeGroupState(advanced));
    expect(epochAuthenticator(restored)).toEqual(epochAuthenticator(advanced));
  });

  it('is refused with a byte too many, and so is an encoding nobody wrote', async () => {
    const saved = bytes(savedByV1.aliceState);
    await expect(deserializeGroupState(new Uint8Array([...saved, 0]))).rejects.toThrow();
    await expect(deserializeGroupState(new Uint8Array([3, ...saved.slice(1)]))).rejects.toThrow(
      /not a single complete/,
    );
    await expect(deserializeGroupState(new Uint8Array())).rejects.toThrow(/not a single complete/);
  });
});

describe('the credential check of a room leaf (RFC 9420 §5.3.1)', () => {
  const signaturePublicKey = new Uint8Array(32);
  const basic = (identity: string) => ({ credentialType: 1, identity: utf8(identity) }) as const;
  type Batch = Parameters<typeof roomAuthenticationService.validateCredentialBatch>[0][number];
  const x509: Batch[number]['credential'] = { credentialType: 2, certificates: [] };
  const check = async (item: Omit<Batch[number], 'signaturePublicKey'>) =>
    (await roomAuthenticationService.validateCredentialBatch([[{ ...item, signaturePublicKey }]]))
      .kind;
  const from = (credential: Batch[number]['credential']) => ({ credential, signaturePublicKey });

  it('accepts a named device, and an update that keeps the name', async () => {
    expect(await check({ credential: basic('alice') })).toBe('ok');
    expect(await check({ credential: basic('alice'), oldCredential: from(basic('alice')) })).toBe(
      'ok',
    );
  });

  it('reads a key package’s claimed identity, and none from another credential type', async () => {
    const { publicPackage } = await generateMemberKeyPackage(utf8('alice'));
    expect(keyPackageIdentity(publicPackage)).toEqual(utf8('alice'));
    const leafNode = { ...publicPackage.leafNode, credential: x509 };
    expect(keyPackageIdentity({ ...publicPackage, leafNode })).toBeUndefined();
  });

  it('refuses a leaf that names nobody or is not a basic credential', async () => {
    expect(await check({ credential: basic('') })).toBe('error');
    expect(await check({ credential: x509 })).toBe('error');
  });

  it('refuses an update that takes another device’s name', async () => {
    expect(await check({ credential: basic('alice'), oldCredential: from(basic('bob')) })).toBe(
      'error',
    );
    expect(await check({ credential: basic('alice'), oldCredential: from(x509) })).toBe('error');
  });

  it('is the check the group runs: a key package that names nobody cannot join', async () => {
    const group = await createGroup(utf8('room'), await generateMemberKeyPackage(utf8('alice')));
    const nameless = await generateMemberKeyPackage(new Uint8Array());
    await expect(addMember(group, nameless.publicPackage)).rejects.toThrow(/basic credential/);
  });
});
