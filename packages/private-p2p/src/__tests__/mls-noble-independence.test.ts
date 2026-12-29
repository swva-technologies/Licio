// SPDX-License-Identifier: AGPL-3.0-or-later
//
// `pnpm-workspace.yaml` lets `ts-mls` run beside any 2.x release of the
// `@noble/*` packages, where `ts-mls` itself names one exact version of each.
// That is safe for one reason: under the pinned cipher suite `ts-mls` never
// calls them (WebCrypto and `@hpke/core` do the work).  This suite holds the
// reason.  Whatever `ts-mls` imports from `@noble/*` is replaced by functions
// that throw, and a whole room lifecycle must still run.
import { createRequire, registerHooks } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { utf8 } from '../crypto/runtime.js';

const REFUSED = 'licio-refused';
const refusedModules = new Set<string>();
const require = createRequire(import.meta.url);

/** Source with the real module's export names, each of which throws when used. */
function refusingSource(url: string): string {
  const real = new URL(url);
  real.searchParams.delete(REFUSED);
  const names = Object.keys(require(real.pathname)).filter((name) => name !== 'default');
  return [
    `const refuse = (name) => () => { throw new Error('refused @noble call: ' + name); };`,
    `const stub = (name) => new Proxy(refuse(name), { get: refuse(name), apply: refuse(name) });`,
    ...names.map((name) => `export const ${name} = stub('${name}');`),
  ].join('\n');
}

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);
    if (!specifier.startsWith('@noble/') || !context.parentURL?.includes('/ts-mls/')) {
      return resolved;
    }
    refusedModules.add(specifier);
    const url = new URL(resolved.url);
    url.searchParams.set(REFUSED, '1');
    return { ...resolved, url: url.href, shortCircuit: true };
  },
  load(url, context, nextLoad) {
    if (!url.includes(REFUSED)) return nextLoad(url, context);
    return { format: 'module', source: refusingSource(url), shortCircuit: true };
  },
});
afterAll(() => hooks.deregister());

describe('the pinned MLS suite does not depend on @noble/*', () => {
  let mls: typeof import('../crypto/mls.js');
  beforeAll(async () => {
    // After the hooks: a static import would load the real packages first.
    mls = await import('../crypto/mls.js');
  });

  it('creates, joins, commits, removes, exports and restores with every @noble call refused', async () => {
    const aliceKeys = await mls.generateMemberKeyPackage(utf8('alice'));
    const bobKeys = await mls.generateMemberKeyPackage(utf8('bob'));
    const carolKeys = await mls.generateMemberKeyPackage(utf8('carol'));

    const founded = await mls.createGroup(utf8('room'), aliceKeys);
    const addBob = await mls.addMember(founded, bobKeys.publicPackage);
    if (!addBob.welcome) throw new Error('expected a Welcome');
    const welcome = mls.decodeWelcomeMessage(mls.encodeWelcomeMessage(addBob.welcome));
    let bob = await mls.processWelcome(welcome, bobKeys);

    const addCarol = await mls.addMember(addBob.group, carolKeys.publicPackage);
    const commit = mls.decodeCommit(mls.encodeCommit(addCarol.commit));
    bob = await mls.applyCommit(bob, commit, () => true);
    const removeCarol = await mls.removeMember(addCarol.group, 2);
    bob = await mls.applyCommit(bob, removeCarol.commit, () => true);
    bob = await mls.deserializeGroupState(mls.serializeGroupState(bob));

    const context = utf8('context');
    expect(mls.epochAuthenticator(bob)).toEqual(mls.epochAuthenticator(removeCarol.group));
    expect(await mls.mlsRoomEpochSecret(bob, context)).toEqual(
      await mls.mlsRoomEpochSecret(removeCarol.group, context),
    );
  });

  it('really stood in for what ts-mls imports, and no curve was among it', () => {
    // Without the first half, the lifecycle would also pass with no stand-in at
    // all.  `ts-mls` imports a curve only where WebCrypto is missing.
    expect([...refusedModules].sort()).toEqual(['@noble/hashes/hmac.js', '@noble/hashes/sha2.js']);
  });
});
