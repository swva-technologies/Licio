// SPDX-License-Identifier: AGPL-3.0-or-later
import type { ContentWarning, StoryDetail } from '@licio/shared';
import { useUIStore } from '../../../stores/ui.js';

/**
 * The warnings that still stand between the reader and a story: empty when it has none,
 * when the reader has passed them since the page was loaded, or when they wrote it.
 */
export function useContentWarning(story: StoryDetail | undefined): readonly ContentWarning[] {
  const revealed = useUIStore((state) =>
    story === undefined ? false : state.revealedStories.has(story.story_id),
  );
  if (story?.content_warnings === undefined || revealed || story.is_owner === true) return [];
  return story.content_warnings;
}
