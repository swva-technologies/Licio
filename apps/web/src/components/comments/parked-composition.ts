// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A comment, reply or correction set aside while its author signs in.
//
// A signed-out reader may write, but only a member may post.  Going to the
// sign-in page and back unmounts the composer, so what was written waits here,
// in memory, and the composer that opens on the same target picks it up.  The
// encrypted draft (`offline/drafts.ts`) is still the copy that survives a
// reload; this is the copy that needs no "Resume or discard?" question, and the
// only one that can carry an image, which is never written to the draft store.
import type { DraftContributionRecord } from '../../offline/index.js';
import type { CommentImage } from './CommentImageField.js';
import type { CommentViewMode } from './CommentViewSelector.js';

/** What a composer writes to: the thread, and the comment it answers or
 *  corrects (`null` for a top-level comment or a correction of the story). */
export interface CompositionTarget {
  threadId: string;
  contributionType: DraftContributionRecord['contributionType'];
  targetId: string | null;
}

export interface ParkedComposition extends CompositionTarget {
  /** Kept, so the draft already saved for this text is the one that is deleted
   *  once it posts. */
  draftId: string;
  body: string;
  image: CommentImage | null;
}

let parked: ParkedComposition | null = null;

/** How the conversation on screen was last sorted and filtered. */
let shown: { threadId: string; view: CommentViewMode } | null = null;

/** Set a composition aside.  There is one place: a reader signs in from one
 *  composer at a time, and any other text is still in its own draft. */
export function parkComposition(composition: ParkedComposition): void {
  parked = composition;
}

/** The composition waiting for this target, left in place: a render may run
 *  twice, so reading must not consume. */
export function peekParked(target: CompositionTarget): ParkedComposition | null {
  return parked !== null &&
    parked.threadId === target.threadId &&
    parked.contributionType === target.contributionType &&
    parked.targetId === target.targetId
    ? parked
    : null;
}

/** Forget the composition once the composer that picked it up is on screen. */
export function releaseParked(composition: ParkedComposition): void {
  if (parked === composition) parked = null;
}

/** Note how a thread is being read, in case its reader leaves to sign in. */
export function noteCommentView(threadId: string, view: CommentViewMode): void {
  shown = { threadId, view };
}

/** The view to come back to while something written in this thread is waiting.
 *  A comment can be on the first page of one order and pages away in another, and
 *  its reply box is only there to pick the text up when the comment is. */
export function parkedCommentView(threadId: string): CommentViewMode | null {
  return parked?.threadId === threadId && shown?.threadId === threadId ? shown.view : null;
}
