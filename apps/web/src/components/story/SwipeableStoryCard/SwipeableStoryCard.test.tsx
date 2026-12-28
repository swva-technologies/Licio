// SPDX-License-Identifier: AGPL-3.0-or-later
import { createEvent, fireEvent, render, screen } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SwipeableStoryCard } from './SwipeableStoryCard.js';

function setup() {
  const onSave = vi.fn();
  const onHold = vi.fn();
  render(
    <SwipeableStoryCard onSave={onSave} onHold={onHold}>
      <a href="#story">Story</a>
      {createPortal(<p>Sheet</p>, document.body)}
    </SwipeableStoryCard>,
  );
  const link = screen.getByRole('link', { name: 'Story' });
  return { onSave, onHold, link, surface: link.parentElement as HTMLElement };
}

type Point = { x: number; y: number };
const at = ({ x, y }: Point) => ({ clientX: x, clientY: y });

/** One finger from `from` to `to`; true when the browser may still make a click. */
function swipe(el: Element, from: Point, to: Point): boolean {
  fireEvent.touchStart(el, { touches: [at(from)] });
  fireEvent.touchMove(el, { touches: [at(to)] });
  return fireEvent.touchEnd(el, { changedTouches: [at(to)] });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('swipe left to save (WS-B.2.2)', () => {
  it('saves, and lets no click follow to open the story', () => {
    const { onSave, link } = setup();
    expect(swipe(link, { x: 200, y: 100 }, { x: 100, y: 104 })).toBe(false);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a swipe right', { x: 100, y: 100 }, { x: 200, y: 96 }],
    ['a scroll that drifts left', { x: 170, y: 60 }, { x: 90, y: 180 }],
    ['a short drag', { x: 140, y: 100 }, { x: 100, y: 102 }],
  ])('does nothing on %s', (_name, from, to) => {
    const { onSave, link } = setup();
    expect(swipe(link, from, to)).toBe(true);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('ignores a second finger and a touch in a sheet drawn elsewhere', () => {
    const { onSave, link } = setup();
    fireEvent.touchStart(link, { touches: [at({ x: 200, y: 0 }), at({ x: 300, y: 0 })] });
    fireEvent.touchEnd(link, { changedTouches: [at({ x: 50, y: 0 })] });
    swipe(screen.getByText('Sheet'), { x: 200, y: 0 }, { x: 50, y: 0 });
    expect(onSave).not.toHaveBeenCalled();
  });

  it('follows the finger, but only leftward', () => {
    const { link, surface } = setup();
    fireEvent.touchStart(link, { touches: [at({ x: 200, y: 0 })] });
    fireEvent.touchMove(link, { touches: [at({ x: 150, y: 0 })] });
    expect(surface.style.getPropertyValue('--swipe-x')).toBe('-50px');
    fireEvent.touchMove(link, { touches: [at({ x: 260, y: 0 })] });
    expect(surface.style.getPropertyValue('--swipe-x')).toBe('0px');
  });

  it('under prefers-reduced-motion saves without moving the card', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }));
    const { onSave, link, surface } = setup();
    fireEvent.touchStart(link, { touches: [at({ x: 200, y: 0 })] });
    fireEvent.touchMove(link, { touches: [at({ x: 100, y: 0 })] });
    expect(surface.className).not.toContain('translate-x-');
    fireEvent.touchEnd(link, { changedTouches: [at({ x: 100, y: 0 })] });
    expect(onSave).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});

describe('hold to report (WS-B.2.2)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('acts after about half a second, once, and lets no click follow', () => {
    const { onHold, onSave, link } = setup();
    fireEvent.touchStart(link, { touches: [at({ x: 200, y: 100 })] });
    vi.advanceTimersByTime(499);
    expect(onHold).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onHold).toHaveBeenCalledTimes(1);
    // Sliding away afterwards is still the same touch: it must not also save.
    fireEvent.touchMove(link, { touches: [at({ x: 50, y: 100 })] });
    expect(fireEvent.touchEnd(link, { changedTouches: [at({ x: 50, y: 100 })] })).toBe(false);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('a moving finger is not a hold', () => {
    const { onHold, onSave, link } = setup();
    fireEvent.touchStart(link, { touches: [at({ x: 200, y: 100 })] });
    fireEvent.touchMove(link, { touches: [at({ x: 120, y: 102 })] });
    vi.advanceTimersByTime(600);
    expect(onHold).not.toHaveBeenCalled();
    fireEvent.touchEnd(link, { changedTouches: [at({ x: 100, y: 102 })] });
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("takes over the browser's own menu for a hold, but not for a mouse", () => {
    const { onHold, link } = setup();
    const mouse = createEvent.contextMenu(link);
    fireEvent(link, mouse);
    expect(mouse.defaultPrevented).toBe(false);
    fireEvent.touchStart(link, { touches: [at({ x: 200, y: 100 })] });
    const touch = createEvent.contextMenu(link);
    fireEvent(link, touch);
    expect(touch.defaultPrevented).toBe(true);
    vi.advanceTimersByTime(600);
    expect(onHold).toHaveBeenCalledTimes(1);
  });

  it('never drops a later mouse or keyboard click', () => {
    const { link } = setup();
    fireEvent.touchStart(link, { touches: [at({ x: 200, y: 100 })] });
    vi.advanceTimersByTime(500);
    fireEvent.touchCancel(link);
    expect(fireEvent.click(link)).toBe(true);
  });
});
