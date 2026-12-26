// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The wire field for a story's content warnings, one projection for the feed and the
// story page.  Left out when there is no warning, so an ordinary story's payload is
// what it was.
import { contentWarningsFor, type FeedItem } from '@licio/shared';
import type { StoryRecord } from '../ingestion/stores.js';

export function contentWarningsField(
  story: Pick<StoryRecord, 'sensitivityLabels'>,
): Pick<FeedItem, 'content_warnings'> {
  const warnings = contentWarningsFor(story.sensitivityLabels);
  return warnings.length > 0 ? { content_warnings: warnings } : {};
}
