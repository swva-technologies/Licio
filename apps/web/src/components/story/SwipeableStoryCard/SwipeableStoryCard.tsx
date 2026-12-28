// SPDX-License-Identifier: AGPL-3.0-or-later
//
// SwipeableStoryCard (WS-B.2.2). The touch surface around one feed card: swipe left
// to save the story, hold to report it. Both have a visible button on the same card,
// so a gesture is a shortcut and never the only way to act (WCAG 2.1.1, 2.5.1).
//
// The VISUAL follow-the-finger transform is driven by a `--swipe-x` CSS custom
// property set imperatively on the surface (no JSX inline `style`, per the
// design-system rule) and consumed by a `translate-x-[var(--swipe-x)]` utility.
// Under prefers-reduced-motion the hook keeps `offset` at 0, so only the motion is
// removed; the action still fires.
//
// The card is covered by a link, and a touch device has its own meaning for a hold
// on a link. The surface turns off the browser's link preview for touch, and a gesture
// that has acted produces no click, so saving never also opens the story.
import { type ReactElement, type ReactNode, useEffect, useRef } from 'react';
import { cn } from '../../../lib/cn.js';
import { type StoryCardSwipeOptions, useStoryCardSwipe } from './useStoryCardSwipe.js';

export interface SwipeableStoryCardProps extends StoryCardSwipeOptions {
  children: ReactNode;
}

export function SwipeableStoryCard({
  children,
  ...options
}: SwipeableStoryCardProps): ReactElement {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const { handlers, offset, dragging } = useStoryCardSwipe(options);

  useEffect(() => {
    surfaceRef.current?.style.setProperty('--swipe-x', `${offset}px`);
  }, [offset]);

  return (
    // The surface exposes no role and no tabindex, so AT and keyboard users go
    // straight to the card's link and buttons.
    <div
      ref={surfaceRef}
      {...handlers}
      className={cn(
        'relative touch-pan-y [-webkit-touch-callout:none] pointer-coarse:select-none',
        offset !== 0 && 'translate-x-[var(--swipe-x)]',
        dragging ? 'transition-none' : 'transition-transform duration-fast ease-out',
      )}
    >
      {children}
    </div>
  );
}
