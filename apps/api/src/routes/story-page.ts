// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The document at a story's address: the built page, with the story's headline in it
// when the story may show one.  The web server sends only these addresses here, and
// serves the plain page itself if this fails (deploy/Caddyfile).
//
// The answer is the same for every reader.  Nothing here looks at who is asking, and a
// story that may not be shown gets the page an unknown address gets.
import { uuidSchema } from '@licio/shared';
import { type Context, Hono } from 'hono';
import { getForumServices } from '../forum/services.js';
import { getIngestionServices } from '../ingestion/services.js';
import { previewHeadline, readBuiltPage, withHeadline } from '../lib/story-preview.js';
import { getCanonicalAppOrigin } from '../middleware/cors.js';

async function headlineOf(storyId: string): Promise<string | null> {
  const story = await getIngestionServices().stories.getById(storyId);
  if (story === null) return null;
  return previewHeadline(story, await getForumServices().rooms.getById(story.roomId));
}

export function createStoryPageRoutes(readPage: () => Promise<string> = readBuiltPage) {
  const serve = (suffix: '' | '/comments') => async (c: Context) => {
    const page = await readPage();
    const id = uuidSchema.safeParse(c.req.param('storyId'));
    const headline = id.success ? await headlineOf(id.data) : null;
    c.header('Cache-Control', 'no-cache');
    if (!id.success || headline === null) return c.html(page);
    const origin = getCanonicalAppOrigin();
    const url = origin === null ? null : `${origin}/stories/${id.data}${suffix}`;
    return c.html(withHeadline(page, headline, url));
  };
  return new Hono().get('/:storyId', serve('')).get('/:storyId/comments', serve('/comments'));
}
