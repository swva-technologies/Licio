// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a shared story link says about itself before anyone opens it (SPEC §19.4,
// §20.3).  Chat apps and search engines read the document at the address and never
// run the app, so the headline has to be in the document.
//
// Only the headline is shown, because the document is readable before the 18+
// question.  A story that is not open to everybody, or that carries a content
// warning, says nothing: its document is the one any address gets.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { contentWarningsFor, escapeHtml } from '@licio/shared';
import type { RoomRecord } from '../forum/stores.js';
import type { StoryRecord } from '../ingestion/stores.js';

/** The built page, beside this workspace in a checkout and in the API image. */
const BUILT_PAGE = resolve(import.meta.dirname, '../../../web/dist/index.html');

export const readBuiltPage = (): Promise<string> => readFile(BUILT_PAGE, 'utf-8');

/** The headline a link to `story` may show, or null when it may show nothing. */
export function previewHeadline(story: StoryRecord | null, room: RoomRecord | null): string | null {
  if (story === null || room === null) return null;
  if (room.storageMode !== 'server' || room.visibility !== 'public') return null;
  if (story.visibility !== 'public' || story.hiddenState !== null) return null;
  // Until the text has been read, nobody knows whether the story needs a warning.  A
  // failed fetch is tried again, and is classified only when that has ended.
  if (story.extractionState === 'pending' || story.extractionState === 'failed') return null;
  if (contentWarningsFor(story.sensitivityLabels).length > 0) return null;
  return story.title.replace(/\s+/g, ' ').trim() || null;
}

const PAGE_TITLE = /<title>[^<]*<\/title>/;

/** `page` with the headline as its title and as its link preview. */
export function withHeadline(page: string, headline: string, url: string | null): string {
  const text = escapeHtml(headline);
  const head = [
    `<title>${text} · Licio</title>`,
    '<meta property="og:site_name" content="Licio" />',
    '<meta property="og:type" content="article" />',
    `<meta property="og:title" content="${text}" />`,
    ...(url === null ? [] : [`<meta property="og:url" content="${escapeHtml(url)}" />`]),
    '<meta name="twitter:card" content="summary" />',
  ].join('\n    ');
  // A function, because a headline may hold `$&`.
  return page.replace(PAGE_TITLE, () => head);
}
