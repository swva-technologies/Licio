// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The document behind a shared story link (SPEC §19.4): it names the story only when
// anybody may read it and it carries no warning, and otherwise it is byte for byte the
// document of an address that leads nowhere.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoryRecord } from '../ingestion/stores.js';
import { DEMO_IDS } from '../lib/demo-data.js';
import { seedForumDemoData } from '../lib/demo-seed.js';
import { createStoryPageRoutes } from '../routes/story-page.js';
import { freshRankingServices, type RankingFixture } from './ranking-helpers.js';

const PAGE = readFileSync(resolve(import.meta.dirname, '../../../web/index.html'), 'utf-8');
const HEADLINE = 'Regional water board publishes the full testing dataset';
const NOWHERE = '5f5e1000-0000-4000-8000-00000000ffff';

let fx: RankingFixture;
const app = new Hono().route(
  '/stories',
  createStoryPageRoutes(async () => PAGE),
);

const page = async (path: string): Promise<string> => {
  const response = await app.request(`/stories/${path}`);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toMatch(/^text\/html/);
  expect(response.headers.get('cache-control')).toBe('no-cache');
  return response.text();
};

/** The first seeded story, changed in the store's answers. */
async function serveStoryAs(change: Partial<StoryRecord>): Promise<void> {
  const story = await fx.ingestion.stories.getById(DEMO_IDS.STORY_1);
  if (story === null) throw new Error('the seed has no first story');
  vi.spyOn(fx.ingestion.stories, 'getById').mockResolvedValue({ ...story, ...change });
}

beforeEach(async () => {
  vi.stubEnv('CORS_ORIGIN', 'https://licio.example');
  fx = freshRankingServices();
  await seedForumDemoData(fx.forum, fx.ingestion, fx.identity.store);
});
afterEach(() => vi.unstubAllEnvs());

describe('a story anybody may read', () => {
  it('has its headline in the document, and nothing else of the story', async () => {
    const html = await page(DEMO_IDS.STORY_1);
    expect(html).toContain(`<title>${HEADLINE} · Licio</title>`);
    expect(html).toContain(`<meta property="og:title" content="${HEADLINE}" />`);
    expect(html).toContain(
      `<meta property="og:url" content="https://licio.example/stories/${DEMO_IDS.STORY_1}" />`,
    );
    expect(html).not.toMatch(/og:image|og:description|sampling methodology/);
    // The rest of the page is the page.
    expect(html.replace(/<title>[\s\S]*summary" \/>/, '<title>Licio</title>')).toBe(PAGE);
  });

  it('names it on its comments page too, at that address', async () => {
    const html = await page(`${DEMO_IDS.STORY_1}/comments?root=x`);
    expect(html).toContain(`<title>${HEADLINE} · Licio</title>`);
    expect(html).toContain(`/stories/${DEMO_IDS.STORY_1}/comments" />`);
  });

  it('writes a hostile headline as text', async () => {
    await serveStoryAs({ title: `$& </title><script>x</script> "a"\n 'b'` });
    const html = await page(DEMO_IDS.STORY_1);
    expect(html).toContain(
      '<title>$&amp; &lt;/title&gt;&lt;script&gt;x&lt;/script&gt; &quot;a&quot; &#39;b&#39; · Licio</title>',
    );
    expect(html).not.toContain('<script>x');
  });

  it('leaves the address out where the site has no configured one', async () => {
    vi.stubEnv('CORS_ORIGIN', '');
    const html = await page(DEMO_IDS.STORY_1);
    expect(html).toContain('og:title');
    expect(html).not.toContain('og:url');
  });
});

describe('a story that may not be named', () => {
  const cases: [string, Partial<StoryRecord>][] = [
    ['has a graphic warning', { sensitivityLabels: ['graphic'] }],
    ['has a crisis warning', { sensitivityLabels: ['political', 'crisis'] }],
    ['has not been checked for warnings yet', { extractionState: 'pending' }],
    ['is waiting for another try at its source', { extractionState: 'failed' }],
    ['is kept in its room', { visibility: 'room_only' }],
    ['was taken down', { hiddenState: 'takedown' }],
    ['was hidden for safety', { hiddenState: 'safety' }],
  ];
  it.each(cases)('gets the plain page when it %s', async (_, change) => {
    await serveStoryAs(change);
    expect(await page(DEMO_IDS.STORY_1)).toBe(PAGE);
  });

  it('gets the plain page in a private or member-hosted room, whatever its own setting', async () => {
    const room = await fx.forum.rooms.getById(DEMO_IDS.ROOM_1);
    if (room === null) throw new Error('the seed has no first room');
    const rooms = vi.spyOn(fx.forum.rooms, 'getById');
    for (const change of [{ visibility: 'private' }, { storageMode: 'p2p' }] as const) {
      rooms.mockResolvedValue({ ...room, ...change });
      expect(await page(DEMO_IDS.STORY_1)).toBe(PAGE);
    }
    rooms.mockResolvedValue(null);
    expect(await page(DEMO_IDS.STORY_1)).toBe(PAGE);
  });

  it('cannot be told from one that does not exist', async () => {
    expect(await page(DEMO_IDS.STORY_3)).toBe(PAGE);
    expect(await page(NOWHERE)).toBe(PAGE);
    expect(await page('not-a-story')).toBe(PAGE);
  });
});
