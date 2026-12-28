// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Gesture state machine for SwipeableStoryCard (WS-B.2.2). Touch only: a mouse and a
// keyboard use the card's buttons.
//
//   swipe left → onSave (drag the card toward the left edge)
//   hold       → onHold (~500ms without moving)
//
// The direction is physical (clientX deltas), so "left" means left for every reader.
import {
  type MouseEvent as ReactMouseEvent,
  type TouchEvent as ReactTouchEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

/** Physical horizontal travel (px) required before a swipe counts. */
const DEFAULT_SWIPE_THRESHOLD = 64;
/** Hold duration (ms) before a stationary press becomes a long-press. */
const DEFAULT_LONG_PRESS_MS = 500;
/** Movement (px) that cancels an in-flight long-press (it became a drag). */
const LONG_PRESS_MOVE_TOLERANCE = 10;

export interface StoryCardSwipeOptions {
  /** Fired by a leftward swipe. */
  onSave: () => void;
  /** Fired by a hold. */
  onHold: () => void;
  /** Physical px a horizontal swipe must travel to activate (default 64). */
  swipeThreshold?: number;
  /** ms a stationary press is held before firing `onHold` (default 500). */
  longPressMs?: number;
}

export interface StoryCardSwipeState {
  /** Handlers to spread onto the swipe surface. */
  handlers: {
    onTouchStart: (event: ReactTouchEvent<HTMLElement>) => void;
    onTouchMove: (event: ReactTouchEvent<HTMLElement>) => void;
    onTouchEnd: (event: ReactTouchEvent<HTMLElement>) => void;
    onTouchCancel: (event: ReactTouchEvent<HTMLElement>) => void;
    onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
  };
  /**
   * Transient horizontal follow-the-finger offset in px (negative =
   * dragging left; there is no rightward gesture), or 0 when idle / reduced-motion.
   */
  offset: number;
  /** True while a touch drag is in progress (for styling the surface). */
  dragging: boolean;
}

/** Read the user's reduced-motion preference (SSR-safe). */
function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Whether a touch began on the card itself. A sheet opened from the card is drawn
 *  elsewhere in the page, but React delivers its touches here all the same. */
function onSurface(event: ReactTouchEvent<HTMLElement>): boolean {
  return event.target instanceof Node && event.currentTarget.contains(event.target);
}

/**
 * Touch gesture handlers + a transient drag offset for a story card. Activation
 * requires a *predominantly horizontal* move (|dx| > threshold AND |dx| > |dy|)
 * so a vertical scroll never saves. Under reduced motion the follow-the-finger
 * transform is suppressed (offset stays 0) but the action still fires on release.
 */
export function useStoryCardSwipe({
  onSave,
  onHold,
  swipeThreshold = DEFAULT_SWIPE_THRESHOLD,
  longPressMs = DEFAULT_LONG_PRESS_MS,
}: StoryCardSwipeOptions): StoryCardSwipeState {
  const start = useRef<{ x: number; y: number } | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The current touch has already acted, so its remaining events do nothing. */
  const acted = useRef(false);
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);

  const clearHold = useCallback((): void => {
    if (holdTimer.current !== null) {
      clearTimeout(holdTimer.current);
      holdTimer.current = null;
    }
  }, []);

  const reset = useCallback((): void => {
    start.current = null;
    clearHold();
    setOffset(0);
    setDragging(false);
  }, [clearHold]);

  // Clean up a pending hold timer if the component unmounts mid-gesture.
  useEffect(() => clearHold, [clearHold]);

  const hold = useCallback((): void => {
    clearHold();
    if (acted.current) return;
    acted.current = true;
    setOffset(0);
    onHold();
  }, [clearHold, onHold]);

  const onTouchStart = useCallback(
    (event: ReactTouchEvent<HTMLElement>): void => {
      acted.current = false;
      const touch = event.touches[0];
      // A second finger is a zoom, not a swipe or a hold.
      if (!touch || event.touches.length > 1 || !onSurface(event)) {
        reset();
        return;
      }
      start.current = { x: touch.clientX, y: touch.clientY };
      setDragging(true);
      clearHold();
      holdTimer.current = setTimeout(hold, longPressMs);
    },
    [hold, longPressMs, clearHold, reset],
  );

  const onTouchMove = useCallback(
    (event: ReactTouchEvent<HTMLElement>): void => {
      const touch = event.touches[0];
      if (!touch || start.current === null || acted.current) return;
      const dx = touch.clientX - start.current.x;
      const dy = touch.clientY - start.current.y;
      // Any meaningful movement means this is not a hold.
      if (Math.abs(dx) > LONG_PRESS_MOVE_TOLERANCE || Math.abs(dy) > LONG_PRESS_MOVE_TOLERANCE) {
        clearHold();
      }
      // Only mirror a leftward, predominantly horizontal drag; let scrolling pass.
      setOffset(dx < 0 && Math.abs(dx) > Math.abs(dy) && !prefersReducedMotion() ? dx : 0);
    },
    [clearHold],
  );

  const onTouchEnd = useCallback(
    (event: ReactTouchEvent<HTMLElement>): void => {
      const from = start.current;
      const end = event.changedTouches[0];
      if (!acted.current && from !== null && end) {
        const dx = end.clientX - from.x;
        const dy = end.clientY - from.y;
        if (-dx > swipeThreshold && -dx > Math.abs(dy)) {
          acted.current = true;
          onSave();
        }
      }
      // No click may follow a gesture that has acted, or saving a story would also
      // open it, and lifting the finger would press the report form that just opened.
      if (acted.current && event.cancelable) event.preventDefault();
      reset();
    },
    [onSave, swipeThreshold, reset],
  );

  // Android announces a hold on a link as a context menu, at about the moment the
  // timer would fire. While a finger is down it is the same gesture.
  const onContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>): void => {
      if (start.current === null) return;
      event.preventDefault();
      // Already moving: a swipe is under way and this is not a hold.
      if (holdTimer.current !== null) hold();
    },
    [hold],
  );

  return {
    handlers: {
      onTouchStart,
      onTouchMove,
      onTouchEnd,
      onTouchCancel: reset,
      onContextMenu,
    },
    offset,
    dragging,
  };
}
