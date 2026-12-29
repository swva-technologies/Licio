// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The replies page (WS-T.6.3): every reply to the member's comments, newest first.
// It works with push alerts off, and it is what an alert about several replies
// opens.  A reply is marked read when it is opened, or all of them with one button.
import type { ReplyInboxItem } from '@licio/shared';
import { Link, useNavigate } from '@tanstack/react-router';
import { Button } from '../../components/ui/Button/index.js';
import { EmptyState } from '../../components/ui/EmptyState/index.js';
import { ErrorState } from '../../components/ui/ErrorState/index.js';
import { LoadingState } from '../../components/ui/LoadingState/index.js';
import { PageHeader } from '../../components/ui/PageHeader/index.js';
import { RelativeTime } from '../../components/ui/RelativeTime/index.js';
import { useGoBack } from '../../hooks/useGoBack.js';
import { useT } from '../../i18n/index.js';
import { cn } from '../../lib/cn.js';
import { useMarkAllRepliesRead, useRepliesQuery } from '../../lib/replies.js';
import { raisedInteractive, raisedSurface } from '../../lib/surfaces.js';
import { usePageFocus } from './usePageFocus.js';

function ReplyRow({ reply }: { reply: ReplyInboxItem }): React.ReactElement {
  const t = useT();
  const unread = reply.read_at === null;
  return (
    <li>
      <Link
        to="/stories/$storyId/comments"
        params={{ storyId: reply.story_id }}
        search={{ root: reply.comment_id }}
        className={cn('flex items-start gap-3 p-4', raisedSurface, raisedInteractive)}
      >
        <span className="min-w-0 flex-1">
          <span className={cn('block text-ink', unread && 'font-semibold')}>
            {t('replies.item', '@{handle} replied to you', { handle: reply.actor_handle })}
          </span>
          <span className="block truncate text-sm text-ink-muted">{reply.story_title}</span>
          <RelativeTime iso={reply.created_at} ago className="text-xs text-ink-muted" />
        </span>
        {unread ? (
          <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary-on-soft">
            {t('replies.new', 'New')}
          </span>
        ) : null}
      </Link>
    </li>
  );
}

export function RepliesPage(): React.ReactElement {
  const t = useT();
  const title = t('profile.replies', 'Replies');
  usePageFocus(title);
  const navigate = useNavigate();
  const goBack = useGoBack(() => void navigate({ to: '/profile', replace: true }));
  const replies = useRepliesQuery();
  const markAll = useMarkAllRepliesRead();
  const list = replies.data?.notifications ?? [];
  const newest = list[0];
  return (
    <>
      <PageHeader title={title} onBack={goBack} />
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-4">
        {replies.isError ? (
          <ErrorState
            title={t('replies.error.title', 'Your replies could not be loaded')}
            onRetry={() => void replies.refetch()}
          />
        ) : replies.data === undefined ? (
          <LoadingState />
        ) : newest === undefined ? (
          <EmptyState
            title={t('replies.empty.title', 'No replies yet')}
            description={t(
              'replies.empty.description',
              'When somebody replies to one of your comments, it appears here.',
            )}
          />
        ) : (
          <>
            {replies.data.unread_count > 0 ? (
              <Button
                variant="secondary"
                className="self-end"
                loading={markAll.isPending}
                onClick={() => markAll.mutate(newest.created_at)}
              >
                {t('replies.markAllRead', 'Mark all as read')}
              </Button>
            ) : null}
            <ul className="flex flex-col gap-3">
              {list.map((reply) => (
                <ReplyRow key={reply.notification_id} reply={reply} />
              ))}
            </ul>
          </>
        )}
      </div>
    </>
  );
}
