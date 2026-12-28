// SPDX-License-Identifier: AGPL-3.0-or-later
//
// "N min read" describes the article or the text post, and is left out when
// nobody knows how long that is (SPEC §6.3).
import { UNCLASSIFIED_TOPIC_ID } from '@licio/shared';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it } from 'vitest';
import { extractMetadata } from '../ingestion/extraction.js';
import { countWords, readingMinutes } from '../lib/reading-time.js';
import { createV1Routes } from '../routes/v1.js';
import {
  articleHtml,
  freshIngestionServices,
  type IngestionServicesFixture,
  linkSubmission,
  post,
  seedUserWithSession,
} from './ingestion-test-helpers.js';

const words = (count: number, word = 'water'): string => Array(count).fill(word).join(' ');
const articleWords = (body: string): number | null =>
  extractMetadata(`<html><body>${body}</body></html>`, 'news.example').wordCount;

describe('counting words', () => {
  it('counts words and not spaces or punctuation', () => {
    expect(countWords('  The gauge — moved in 2019 — was wrong.  ')).toBe(7);
    expect(countWords(' \n ')).toBe(0);
  });

  it('counts in a language that puts no spaces between words', () => {
    expect(countWords('河川の水位は昨日より下がりました')).toBeGreaterThan(4);
  });

  it('rounds up to whole minutes, and says 0 for unknown', () => {
    expect([null, 1, 200, 201].map(readingMinutes)).toEqual([0, 1, 1, 2]);
  });
});

describe('the length of a fetched article', () => {
  it('counts the paragraphs and nothing around them', () => {
    const menu = `<p>${words(300, 'menu')}</p>`;
    expect(
      articleWords(
        `<header>${menu}</header><nav>${menu}</nav><div>${words(300, 'button')}</div>` +
          `<article><h1>Title</h1><p>${words(90)}</p><p>${words(60)}</p></article>` +
          `<aside>${menu}</aside><form>${menu}</form><footer>${menu}</footer>`,
      ),
    ).toBe(150);
  });

  it('ends a paragraph with no closing tag where the next block starts', () => {
    expect(articleWords(`<p>${words(80)}<p>${words(70)}<div>${words(500, 'button')}</div>`)).toBe(
      150,
    );
  });

  it('counts through the inline markup of a paragraph', () => {
    expect(articleWords(`<p>${words(80)} <a href="/x"><em>${words(40)}</em></a></p>`)).toBe(120);
  });

  it('is unknown for a page that shows no article', () => {
    expect(articleWords(`<p>${words(99)}</p>`)).toBeNull();
    expect(articleWords(`<div>${words(900)}</div>`)).toBeNull();
  });
});

describe('the estimate a reader sees', () => {
  let fixture: IngestionServicesFixture;
  const app = new Hono().route('/v1', createV1Routes());

  beforeEach(() => {
    fixture = freshIngestionServices({ config: { minAccountAgeMinutes: 0 } });
  });

  async function submitAndRead(request: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { cookie } = await seedUserWithSession(fixture.identity, { nowMs: Date.now() });
    const created = await app.request(post('/v1/stories', request, cookie));
    expect(created.status).toBe(201);
    const { story_id } = (await created.json()) as { story_id: string };
    await fixture.ingestion.settle();
    const read = await app.request(`/v1/stories/${story_id}`, { headers: { cookie } });
    expect(read.status).toBe(200);
    return (await read.json()) as Record<string, unknown>;
  }

  it('is of the article, not of its stored excerpt', async () => {
    const url = 'https://news.example/long-read';
    fixture.pages.set(url, { status: 200, body: articleHtml({ body: words(1_900) }) });
    const story = await submitAndRead(linkSubmission(url));
    expect(story['reading_minutes']).toBe(10);
    // The article's text belongs to its publisher: the summary stays a summary.
    expect(String(story['body_summary']).length).toBeLessThanOrEqual(501);
    expect(story).not.toHaveProperty('body');
  });

  it('is unknown when the page could not be read', async () => {
    const url = 'https://news.example/paywalled';
    fixture.pages.set(url, { status: 200, body: articleHtml({ body: 'Subscribe to read.' }) });
    expect((await submitAndRead(linkSubmission(url)))['reading_minutes']).toBe(0);
  });

  it('is of the whole text post, and the whole post can be read', async () => {
    const link = linkSubmission('https://unused.example') as Record<string, unknown>;
    const { url: _url, reason: _reason, ...shared } = link;
    const body = `## What changed\n\n${words(700)} **the end**`;
    const story = await submitAndRead({ ...shared, submission_type: 'original_brief', body });
    expect(story['reading_minutes']).toBe(4);
    expect(story['body']).toBe(body);
    expect(story['room_name']).toBe('Commons');
    expect(Date.parse(String(story['posted_at']))).not.toBeNaN();
    expect(story['topic_ids']).not.toContain(UNCLASSIFIED_TOPIC_ID);
  });
});
