// SPDX-License-Identifier: AGPL-3.0-or-later
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  findAttentionAccessIssues,
  findEgressIssues,
  findEgressModuleIssues,
  findGuardIssues,
  findLcapEgressIssues,
  findSchemaIssues,
} from './check-no-raw-egress.js';

describe('findEgressIssues', () => {
  it('passes the sanctioned bucketed-egress import', () => {
    const content = "import { uploadAttentionAggregates } from '../lib/api.js';";
    expect(findEgressIssues('aggregate.ts', content)).toEqual([]);
  });

  it('flags a direct fetch in the signal layer', () => {
    expect(findEgressIssues('processor.ts', "void fetch('/v1/raw', { method: 'POST' });")).toEqual([
      expect.stringContaining('direct fetch()'),
    ]);
  });

  it('flags sendBeacon and WebSocket egress', () => {
    expect(findEgressIssues('a.ts', 'navigator.sendBeacon(url, blob);')).toHaveLength(1);
    expect(findEgressIssues('b.ts', 'const s = new WebSocket(url);')).toHaveLength(1);
  });

  it('flags importing a non-sanctioned BFF function into the signal layer', () => {
    const content = "import { createContribution } from '../lib/api.js';";
    const issues = findEgressIssues('leak.ts', content);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('createContribution');
  });

  // A module edge has many spellings.  Every one that hands over the whole
  // module is refused, whichever `lib/` module it names.
  it.each([
    ['a namespace import', "import * as api from '../lib/api.js';", 'namespace import'],
    ['a default import', "import api from '../lib/api.js';", 'default import'],
    ['a side-effect import', "import '../lib/telemetry.js';", 'side-effect import'],
    ['a star re-export', "export * from '../lib/api.js';", 'star re-export'],
    ['a namespace re-export', "export * as api from '../lib/api.js';", 'namespace re-export'],
    ['a require import', "import api = require('../lib/api.js');", 'require() import'],
    ['a dynamic import', "const m = await import('../../lib/wallet-api.js');", 'dynamic import'],
    ['a template specifier', 'const m = await import(`../lib/api.js`);', 'dynamic import'],
    ['a named re-export', "export { submitStory } from '../lib/api.js';", '"submitStory"'],
    [
      'a renamed import',
      "import { submitStory as uploadAttentionAggregates } from '../lib/api.js';",
      '"submitStory"',
    ],
  ])('flags %s of the BFF client', (_name, content, form) => {
    expect(findEgressIssues('leak.ts', content)).toEqual([expect.stringContaining(form)]);
  });

  it.each([
    ['a type-only import', "import type { Api } from '../lib/api.js';"],
    ['an inline type import', "import { type Api } from '../lib/api.js';"],
    ['a type-only re-export', "export type { Api } from '../lib/api.js';"],
    ['an edge to another directory', "import * as buckets from './buckets.js';"],
    ['a computed specifier', 'const m = await import(name);'],
  ])('permits %s', (_name, content) => {
    expect(findEgressIssues('ok.ts', content)).toEqual([]);
  });

  it('ignores forbidden constructs that only appear in comments', () => {
    const content = '// never call fetch() directly here\nconst x = 1;';
    expect(findEgressIssues('c.ts', content)).toEqual([]);
  });
});

describe('findGuardIssues', () => {
  it('passes when the runtime guard is invoked', () => {
    expect(findGuardIssues('this.add = (a) => assertNoRawEgress(a);')).toEqual([]);
  });

  it('flags removal of the runtime guard', () => {
    expect(findGuardIssues('this.add = (a) => this.pending.push(a);')).toHaveLength(1);
  });

  // The guard is the ONLY check that inspects the value about to egress; the
  // other three are structural. A bare identifier test is satisfied by the
  // import line alone, so deleting the CALL while keeping the import used to
  // pass while the runtime guard no longer ran.
  it('flags a kept import whose CALL was deleted', () => {
    const content = [
      "import { assertNoRawEgress } from './privacy.js';",
      'this.add = (a) => { void assertNoRawEgress; this.pending.push(a); };',
    ].join('\n');
    expect(findGuardIssues(content)).toEqual([expect.stringContaining('no longer invoked')]);
  });

  it('does not count a multi-line import as an invocation', () => {
    const content = [
      'import {',
      '  assertNoRawEgress,',
      "} from './privacy.js';",
      'this.add = (a) => this.pending.push(a);',
    ].join('\n');
    expect(findGuardIssues(content)).toHaveLength(1);
  });

  it('still passes a real invocation that sits alongside its import', () => {
    const content = [
      "import { assertNoRawEgress } from './privacy.js';",
      'this.add = (a) => { assertNoRawEgress(a); this.pending.push(a); };',
    ].join('\n');
    expect(findGuardIssues(content)).toEqual([]);
  });
});

describe('findSchemaIssues', () => {
  const real = readFileSync(
    resolve(import.meta.dirname, '../packages/shared/src/schemas/attention.ts'),
    'utf-8',
  );

  it('passes the shipped schema', () => {
    expect(findSchemaIssues(real)).toEqual([]);
  });

  it.each([
    ['a field with a raw-trace name', 'scrollY: z.number(),'],
    ['a field with an innocent name', 'reading_path: z.string(),'],
    ['a spread', '...moreFields,'],
  ])('flags %s', (_name, field) => {
    const widened = real.replace(
      '  aggregate_id: uuidSchema,',
      `  aggregate_id: uuidSchema,\n  ${field}`,
    );
    expect(findSchemaIssues(widened)).toEqual([expect.stringContaining('not a §22.1 field')]);
  });

  it('flags a lost field, and a schema it cannot find', () => {
    expect(findSchemaIssues(real.replace('  aggregate_id: uuidSchema,', ''))).toEqual([
      expect.stringContaining('lost "aggregate_id"'),
    ]);
    expect(findSchemaIssues('export const other = 1;')).toHaveLength(1);
  });
});

describe('findAttentionAccessIssues', () => {
  const issuesIn = (content: string, path = '/apps/web/src/lib/leak.ts') =>
    findAttentionAccessIssues([{ path, content }]);

  it.each([
    ['the RPC route', 'void client.v1.attention.aggregates.$post({ json });'],
    ['the events route', 'void client.v1.events.attention.$post({ json });'],
    ['a computed member', "void client['v1']['attention'];"],
    ['a cast', 'void (client.v1 as any).attention;'],
    ['a cast of the client', 'void (client as any).v1.events;'],
    ['optional chaining', 'void client?.v1?.attention;'],
    ['an alias of v1', 'const v = client.v1 as any; v.attention.aggregates.$post({ json });'],
    ['destructuring', 'const { attention } = client.v1 as any;'],
    ['nested destructuring', 'const { v1: { attention } } = client as any;'],
    ['a computed route name', 'void (client.v1 as any)[name];'],
    ['a URL', "void apiFetch('/v1/attention/aggregates', init);"],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is the source under test
    ['a templated URL', 'void apiFetch(`${API_BASE}/v1/events/attention`, init);'],
    ['a beacon', "navigator.sendBeacon('/v1/events/attention', blob);"],
    ['a client of its own', "import { hc } from 'hono/client';"],
    ['a lazy client of its own', "const { hc } = await import('hono/client');"],
  ])('flags %s', (_name, content) => {
    expect(issuesIn(content)).not.toEqual([]);
  });

  it.each([
    ['another route', 'void client.v1.feed.$get({ query });'],
    ['an unrelated member of the same name', 'void state.events.length; void item.attention;'],
    ['another URL', "void apiFetch('/v1/private-rooms');"],
    ['a comment', '// see POST /v1/events/attention\nexport const x = 1;'],
  ])('permits %s', (_name, content) => {
    expect(issuesIn(content)).toEqual([]);
  });

  it('permits the shared client module to build the RPC client', () => {
    expect(issuesIn("import { hc } from 'hono/client';", '/apps/web/src/lib/api.ts')).toEqual([]);
  });
});

describe('findEgressModuleIssues', () => {
  const real = readFileSync(
    resolve(import.meta.dirname, '../apps/web/src/lib/attention-egress.ts'),
    'utf-8',
  );
  const guard = 'for (const aggregate of payload.aggregates) assertNoRawEgress(aggregate);';

  it('passes the shipped module', () => {
    expect(findEgressModuleIssues(real)).toEqual([]);
  });

  it.each([
    ['the guard removed', real.replace(guard, ''), 'must call assertNoRawEgress'],
    [
      'the guard only named',
      real.replace(guard, 'void assertNoRawEgress;'),
      'must call assertNoRawEgress',
    ],
    [
      'a second sender',
      `${real}\nasync function other() { await attentionClient.v1.attention.aggregates.$post({} as never); }`,
      'outside sendAttention',
    ],
    ['a send around the client', `${real}\nvoid apiFetch('/x');`, 'calls apiFetch directly'],
    [
      'an exported client',
      real.replace('const attentionClient', 'export const attentionClient'),
      'exports',
    ],
    ['an export clause', `${real}\nexport { sendAttention };`, 'exports by clause'],
    ['the sender renamed', real.replaceAll('sendAttention', 'send'), 'sendAttention is gone'],
  ])('flags %s', (_name, content, message) => {
    expect(content).not.toBe(real);
    expect(findEgressModuleIssues(content)).toContainEqual(expect.stringContaining(message));
  });
});

describe('findLcapEgressIssues (WS-R.14.3 LCAP source scan)', () => {
  it('passes clean LCAP source (incl. content-addressed prose, no bare ip)', () => {
    expect(findLcapEgressIssues('cid.ts', 'export const x = "content-addressed record";')).toEqual(
      [],
    );
  });

  it('flags a raw-trace field token in LCAP source', () => {
    expect(findLcapEgressIssues('rec.ts', 'const dwellMs = 1;')).toEqual([
      expect.stringContaining('dwellMs'),
    ]);
  });

  it('flags a network/location identifier token in LCAP source', () => {
    expect(findLcapEgressIssues('rec.ts', 'const ip_address = peer.addr;')[0]).toContain(
      'ip_address',
    );
    expect(findLcapEgressIssues('rec.ts', 'latitude: z.number()')[0]).toContain('latitude');
  });

  it('ignores forbidden tokens that only appear in comments', () => {
    expect(findLcapEgressIssues('rec.ts', '// never store geolocation\nconst x = 1;')).toEqual([]);
  });
});
