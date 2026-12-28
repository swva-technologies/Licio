// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The member's replies (WS-T.6.3).  The app shell asks for them on every page, to
// mark the Profile tab when something is unseen, so this file is part of the first
// load: keep it small.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { selectIsAuthenticated, useAuthStore } from '../stores/auth.js';
import { fetchReplies, markAllRepliesRead, markReplyRead } from './api.js';
import { queryKeys } from './query-keys.js';

/** How often an open, visible page looks for new replies. */
const REPLIES_REFRESH_MS = 2 * 60_000;

export function useRepliesQuery() {
  const signedIn = useAuthStore(selectIsAuthenticated);
  return useQuery({
    queryKey: queryKeys.replies(),
    queryFn: fetchReplies,
    enabled: signedIn,
    staleTime: 30_000,
    refetchInterval: REPLIES_REFRESH_MS,
  });
}

/** Mark the reply with this comment id read, now that it is on screen. */
export function useReplySeen(commentId: string | null): void {
  const queryClient = useQueryClient();
  const unread = useRepliesQuery().data?.notifications.find(
    (reply) => reply.comment_id === commentId && reply.read_at === null,
  )?.notification_id;
  useEffect(() => {
    if (unread === undefined) return;
    markReplyRead(unread).then(
      () => queryClient.invalidateQueries({ queryKey: queryKeys.replies() }),
      // It stays unread, and is tried again the next time it is opened.
      () => undefined,
    );
  }, [unread, queryClient]);
}

export function useMarkAllRepliesRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: markAllRepliesRead,
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.replies() }),
  });
}
