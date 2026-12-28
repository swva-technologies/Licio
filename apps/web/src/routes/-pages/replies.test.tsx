// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WS-T.6.3: the replies page, and marking a reply read by opening it.
import type { NotificationsResponse } from '@licio/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useReplySeen } from '../../lib/replies.js';
import { checkA11y } from '../../test/axe.js';
import { signInMember, signOutMember } from '../../test/session.js';

const fetchReplies = vi.hoisted(() => vi.fn());
const markReplyRead = vi.hoisted(() => vi.fn());
const markAllRepliesRead = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api.js', async (original) => ({
  ...(await original<typeof import('../../lib/api.js')>()),
  fetchReplies,
  markReplyRead,
  markAllRepliesRead,
}));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useCanGoBack: () => false,
  useRouter: () => ({ history: { back: vi.fn() } }),
  useRouterState: (opts: { select: (s: unknown) => unknown }) =>
    opts.select({ location: { pathname: '/profile/replies' } }),
  Link: ({
    children,
    params,
    search,
  }: {
    children?: ReactNode;
    params: { storyId: string };
    search: { root: string };
  }) => <a href={`/stories/${params.storyId}/comments?root=${search.root}`}>{children}</a>,
}));

const { RepliesPage } = await import('./replies.js');

const id = (n: number): string => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;

const inbox = (reads: Array<string | null>): NotificationsResponse => ({
  notifications: reads.map((read_at, n) => ({
    notification_id: id(n),
    kind: 'reply',
    story_id: id(100 + n),
    thread_id: id(200 + n),
    comment_id: id(300 + n),
    parent_comment_id: id(400 + n),
    actor_handle: `reader${n}`,
    created_at: `2026-12-28T1${9 - n}:00:00.000Z`,
    read_at,
    story_title: `Story ${n}`,
  })),
  unread_count: reads.filter((read) => read === null).length,
});

function show(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  signInMember();
  fetchReplies.mockReset().mockResolvedValue(inbox([null, '2026-12-28T19:30:00.000Z']));
  markReplyRead.mockReset().mockResolvedValue(undefined);
  markAllRepliesRead.mockReset().mockResolvedValue(undefined);
});

describe('RepliesPage', () => {
  it('lists replies, says which are new, and links each to itself', async () => {
    const { container } = show(<RepliesPage />);
    const first = await screen.findByRole('link', { name: /@reader0 replied to you.*Story 0/ });
    expect(first).toHaveAttribute('href', `/stories/${id(100)}/comments?root=${id(300)}`);
    expect(first).toHaveTextContent('New');
    expect(screen.getByRole('link', { name: /@reader1/ })).not.toHaveTextContent('New');
    await checkA11y(container);
  });

  it('marks all read up to the newest reply on screen', async () => {
    show(<RepliesPage />);
    fetchReplies.mockResolvedValue(inbox(['2026-12-28T19:31:00.000Z']));
    await userEvent.click(await screen.findByRole('button', { name: 'Mark all as read' }));
    expect(markAllRepliesRead.mock.calls[0]?.[0]).toBe('2026-12-28T19:00:00.000Z');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Mark all as read' })).not.toBeInTheDocument(),
    );
  });

  it('says so when there are none, and when they could not be loaded', async () => {
    fetchReplies.mockResolvedValue(inbox([]));
    const empty = show(<RepliesPage />);
    expect(await screen.findByText('No replies yet')).toBeInTheDocument();
    empty.unmount();
    fetchReplies.mockRejectedValue(new Error('offline'));
    show(<RepliesPage />);
    expect(await screen.findByText('Your replies could not be loaded')).toBeInTheDocument();
  });
});

describe('useReplySeen', () => {
  function Reading({ commentId }: { commentId: string | null }): null {
    useReplySeen(commentId);
    return null;
  }

  it('marks the reply on screen read, once', async () => {
    show(<Reading commentId={id(300)} />);
    await waitFor(() => expect(markReplyRead).toHaveBeenCalledWith(id(0)));
    await waitFor(() => expect(fetchReplies).toHaveBeenCalledTimes(2));
    expect(markReplyRead).toHaveBeenCalledTimes(1);
  });

  it('leaves alone a read reply, another comment, and no comment', async () => {
    for (const commentId of [id(301), id(999), null]) {
      fetchReplies.mockClear();
      const page = show(<Reading commentId={commentId} />);
      await waitFor(() => expect(fetchReplies).toHaveBeenCalled());
      page.unmount();
    }
    expect(markReplyRead).not.toHaveBeenCalled();
  });

  it('asks nothing for a signed-out reader', async () => {
    signOutMember();
    show(<Reading commentId={id(300)} />);
    await Promise.resolve();
    expect(fetchReplies).not.toHaveBeenCalled();
  });
});
