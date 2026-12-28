// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A signed-out reader may write a comment, a reply or a correction, but only a
// member may post one.  The composer says so before anything is sent, and what
// was written is still there when the reader comes back signed in.
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '../../stores/index.js';
import { checkA11y } from '../../test/axe.js';
import { signInMember, signOutMember } from '../../test/session.js';

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  mutate: vi.fn(),
  saveDraft: vi.fn(),
  listDraftsForThread: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => mocks.navigate }));
vi.mock('../../lib/queries.js', () => ({
  useCreateCommentMutation: () => ({ mutate: mocks.mutate, isPending: false, isError: false }),
  useChallengeStandingQuery: () => ({ data: undefined, refetch: vi.fn() }),
}));
vi.mock('../../offline/index.js', () => ({
  saveDraft: mocks.saveDraft,
  deleteDraft: vi.fn(() => Promise.resolve()),
  listDraftsForThread: mocks.listDraftsForThread,
  queue: { enqueue: vi.fn() },
}));

import { CommentComposer, CorrectionComposer } from './CommentParts.js';

const STORY_ID = '11111111-1111-4111-8111-111111111111';
const THREAD_ID = '22222222-2222-4222-8222-222222222222';
const PARENT_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_ID = '44444444-4444-4444-8444-444444444444';

const composer = (parent?: string): React.ReactElement => (
  <CommentComposer
    storyId={STORY_ID}
    threadId={THREAD_ID}
    {...(parent !== undefined ? { parentContributionId: parent } : {})}
  />
);

const replyBox = (): HTMLElement => screen.getByLabelText('Write a reply');

beforeEach(() => {
  vi.clearAllMocks();
  mocks.saveDraft.mockResolvedValue(undefined);
  mocks.listDraftsForThread.mockResolvedValue([]);
  signOutMember();
  window.history.replaceState(null, '', `/stories/${STORY_ID}/comments?root=${PARENT_ID}`);
});

describe('writing while signed out', () => {
  it('asks for a sign-in instead of offering to post', async () => {
    const { container } = render(composer());
    expect(screen.queryByRole('button', { name: 'Comment' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in to comment' })).toBeEnabled();
    await checkA11y(container);
  });

  it('comes back to the same page, and keeps the reply for the box it was written in', async () => {
    const user = userEvent.setup();
    const first = render(composer(PARENT_ID));
    await user.type(replyBox(), 'The gauge was moved in 2019.');
    expect(screen.getByRole('status')).toHaveTextContent('kept while you sign in');
    await user.click(screen.getByRole('button', { name: 'Sign in to reply' }));
    expect(mocks.mutate).not.toHaveBeenCalled();
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/login',
      search: { redirect: `/stories/${STORY_ID}/comments?root=${PARENT_ID}` },
    });
    first.unmount();
    act(signInMember);

    // Another comment's reply box, and the top-level box, are not where it goes.
    const other = render(composer(OTHER_ID));
    expect(replyBox()).toHaveValue('');
    other.unmount();

    render(composer(PARENT_ID));
    expect(replyBox()).toHaveValue('The gauge was moved in 2019.');
    await waitFor(() => expect(replyBox()).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Reply' }));
    const [payload] = mocks.mutate.mock.calls[0] as [{ body: string; client_draft_id: string }];
    expect(payload.body).toBe('The gauge was moved in 2019.');
    // One draft from first keystroke to post, so the saved copy is the one deleted.
    const [draft] = mocks.saveDraft.mock.calls[0] as [{ draftId: string }];
    expect(payload.client_draft_id).toBe(draft.draftId);
  });

  it('keeps the image and its description', async () => {
    const user = userEvent.setup();
    const first = render(composer(PARENT_ID));
    await user.click(screen.getByRole('button', { name: 'Add an image' }));
    await user.upload(
      screen.getByLabelText('Image or GIF'),
      new File([new Uint8Array(4)], 'gauge.png', { type: 'image/png' }),
    );
    await user.type(screen.getByLabelText(/describe the image/i), 'A river gauge');
    await user.click(screen.getByRole('button', { name: 'Sign in to reply' }));
    first.unmount();
    act(signInMember);
    render(composer(PARENT_ID));
    expect(screen.getByLabelText(/describe the image/i)).toHaveValue('A river gauge');
  });

  it('gives the text back once, not each time the box opens', async () => {
    const user = userEvent.setup();
    const first = render(composer(PARENT_ID));
    await user.type(replyBox(), 'Only once.');
    await user.click(screen.getByRole('button', { name: 'Sign in to reply' }));
    first.unmount();
    render(composer(PARENT_ID)).unmount();
    render(composer(PARENT_ID));
    expect(replyBox()).toHaveValue('');
  });

  it('keeps a correction too', async () => {
    const user = userEvent.setup();
    const correction = (
      <CorrectionComposer
        storyId={STORY_ID}
        threadId={THREAD_ID}
        target={{ commentId: PARENT_ID }}
        onOpened={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const first = render(correction);
    await user.type(screen.getByLabelText('Your correction'), 'The date is wrong.');
    await user.click(screen.getByRole('button', { name: 'Sign in to open a debate' }));
    first.unmount();
    act(signInMember);
    render(correction);
    expect(screen.getByLabelText('Your correction')).toHaveValue('The date is wrong.');
    expect(screen.getByRole('button', { name: 'Open debate' })).toBeInTheDocument();
  });

  it('switches to the sign-in when the session runs out under the reader', async () => {
    signInMember();
    const user = userEvent.setup();
    render(composer(PARENT_ID));
    await user.type(replyBox(), 'Written before the session ended.');
    act(() => useAuthStore.getState().expireSession());
    expect(screen.getByRole('button', { name: 'Sign in to reply' })).toBeInTheDocument();
    expect(replyBox()).toHaveValue('Written before the session ended.');
  });
});

describe('a draft is offered back where it was written', () => {
  const saved = (draftId: string, values: Record<string, string>) => ({
    draftId,
    threadId: THREAD_ID,
    contributionType: 'comment',
    values,
  });

  it('offers a saved reply in its own reply box, never as a top-level comment', async () => {
    signInMember();
    mocks.listDraftsForThread.mockResolvedValue([
      saved('reply-draft', { body: 'A lost reply.', target_id: PARENT_ID }),
    ]);
    const top = render(composer());
    await act(async () => undefined);
    expect(screen.queryByText(/unsent/)).not.toBeInTheDocument();
    top.unmount();

    const user = userEvent.setup();
    render(composer(PARENT_ID));
    expect(await screen.findByText(/unsent reply draft/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Resume' }));
    expect(replyBox()).toHaveValue('A lost reply.');
  });
});
