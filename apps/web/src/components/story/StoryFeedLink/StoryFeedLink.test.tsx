// SPDX-License-Identifier: AGPL-3.0-or-later
//
// StoryFeedLink wraps a StoryCard so the whole card opens the discussion while
// the title's source link stays clickable — WITHOUT nesting <a> inside <a>
// (invalid HTML that React reports as a hydration error). These tests pin that
// structural invariant and the two-distinct-links behaviour.
import 'fake-indexeddb/auto';
import type { FeedItem } from '@licio/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { listSavedStories } from '../../../offline/read-through.js';
import { checkA11y } from '../../../test/axe.js';
import { ToastProvider } from '../../ui/Toast/index.js';
import { StoryFeedLink } from './StoryFeedLink.js';

// Render the router Link as a real anchor whose href reflects `to`, forwarding
// the a11y-relevant props so the assertions exercise the real link structure.
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    className,
    'aria-label': ariaLabel,
  }: {
    children?: ReactNode;
    to?: string;
    className?: string;
    'aria-label'?: string;
  }) => (
    <a href={to ?? '#'} className={className} aria-label={ariaLabel}>
      {children}
    </a>
  ),
}));

function feedItem(over: Partial<FeedItem>): FeedItem {
  return {
    story_id: '5f5e1000-0000-4000-8000-000000000004',
    title: 'River levels stabilize after upstream coordination',
    source: 'Delta Observer',
    reading_minutes: 4,
    sources_count: 0,
    corrections: { active: 0, validated: 0, incorrect: 0 },
    context_chips: [],
    safety_state: 'ok',
    more_on_this_story: [],
    topic_ids: [],
    ...over,
  } as FeedItem;
}

vi.mock('../../../lib/api.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../lib/api.js')>()),
  fetchStory: async () => ({ ...feedItem({}), body_summary: 'Summary.', thread_id: null }),
}));

function renderItem(item: FeedItem, namesRoom = true) {
  // StoryFeedLink renders an <li>; a <ul> parent keeps the markup valid.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <ul className="flex flex-col gap-3">
          <StoryFeedLink item={item} namesRoom={namesRoom} />
        </ul>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('StoryFeedLink', () => {
  it('names the room, except on the room’s own page', () => {
    const item = feedItem({ room_name: 'Riverside' });
    renderItem(item, false);
    expect(screen.queryByText('Riverside')).not.toBeInTheDocument();
    renderItem(item);
    expect(screen.getByText('Riverside')).toBeInTheDocument();
  });

  it('opens the discussion for the whole card without wrapping it (no <a> in <a>)', () => {
    const { container } = renderItem(
      feedItem({ url: 'https://example.org/health/readmissions-q1' }),
    );
    // No anchor may descend from another (the reported hydration defect)...
    expect(container.querySelector('a a')).toBeNull();
    // ...and the discussion link must not WRAP the card content either.
    const link = screen.getByRole('link', { name: /open the discussion for/i });
    expect(link).toHaveAttribute('href', '/stories/$storyId');
    expect(link.querySelector('article')).toBeNull();
  });

  it('routes the title to the discussion too — the card has no separate source link', () => {
    renderItem(feedItem({ url: 'https://example.org/health/readmissions-q1' }));
    // The ONLY link is the discussion overlay; the title is plain heading text.
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(
      screen.queryByRole('link', {
        name: 'River levels stabilize after upstream coordination',
      }),
    ).toBeNull();
    expect(
      screen.getByRole('heading', {
        name: 'River levels stabilize after upstream coordination',
      }),
    ).toBeInTheDocument();
  });

  it('wraps the card in the discussion link regardless of a source URL', () => {
    renderItem(feedItem({})); // no url
    expect(screen.getByRole('link', { name: /open the discussion for/i })).toHaveAttribute(
      'href',
      '/stories/$storyId',
    );
  });

  it('has no accessibility violations', async () => {
    const { container } = renderItem(feedItem({ url: 'https://example.org/x' }));
    expect(await checkA11y(container)).toHaveNoViolations();
  });

  it('mounts the per-topic repeats control for a topic-tagged story (hidden for anon readers)', () => {
    // A topic-tagged item wires in the TopicRepeatsButton (WS-H.2.3c); for an
    // anonymous reader it renders nothing, while the always-on Report
    // affordance stays present. (Its signed-in behaviour is unit-tested in
    // TopicRepeatsButton.test.tsx.)
    renderItem(feedItem({ topic_ids: ['water-quality'] }));
    expect(screen.getByRole('button', { name: /report this story/i })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /adjust how often this topic repeats/i }),
    ).not.toBeInTheDocument();
  });

  it('saves and removes the story with the visible button', async () => {
    const user = userEvent.setup();
    renderItem(feedItem({}));
    const save = screen.getByRole('button', { name: /save this story/i });
    expect(save).toHaveAttribute('aria-pressed', 'false');
    await user.click(save);
    await waitFor(() => expect(save).toHaveAttribute('aria-pressed', 'true'));
    expect(await listSavedStories()).toEqual([
      expect.objectContaining({ storyId: feedItem({}).story_id, source: 'Delta Observer' }),
    ]);
    await user.click(save);
    await waitFor(() => expect(save).toHaveAttribute('aria-pressed', 'false'));
    expect(await listSavedStories()).toEqual([]);
  });

  it('saves on a swipe left, says so, and offers to undo it', async () => {
    const user = userEvent.setup();
    renderItem(feedItem({}));
    const link = screen.getByRole('link', { name: /open the discussion for/i });
    fireEvent.touchStart(link, { touches: [{ clientX: 200, clientY: 50 }] });
    fireEvent.touchEnd(link, { changedTouches: [{ clientX: 80, clientY: 50 }] });
    expect(await screen.findByText('Saved for offline.')).toBeInTheDocument();
    expect(await listSavedStories()).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(async () => expect(await listSavedStories()).toEqual([]));
  });

  it('opens the report form on a hold', async () => {
    renderItem(feedItem({}));
    const link = screen.getByRole('link', { name: /open the discussion for/i });
    fireEvent.touchStart(link, { touches: [{ clientX: 200, clientY: 50 }] });
    expect(await screen.findByRole('dialog', {}, { timeout: 2000 })).toBeInTheDocument();
  });
});
