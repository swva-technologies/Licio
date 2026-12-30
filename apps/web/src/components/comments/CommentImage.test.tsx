// SPDX-License-Identifier: AGPL-3.0-or-later
//
// SPEC §6.6 — a comment contains text and/or an uploaded image or GIF.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../../lib/api.js';
import { checkA11y } from '../../test/axe.js';
import { signInMember } from '../../test/session.js';

const mocks = vi.hoisted(() => ({
  uploadMedia: vi.fn(),
  mutate: vi.fn(),
  enqueue: vi.fn(),
}));

vi.mock('../../lib/media-upload.js', () => ({ uploadMedia: mocks.uploadMedia }));
vi.mock('../../lib/api.js', async (original) => ({
  ...(await original<typeof import('../../lib/api.js')>()),
}));
vi.mock('../../lib/queries.js', () => ({
  useCreateCommentMutation: () => ({ mutate: mocks.mutate, isPending: false, isError: false }),
}));
vi.mock('../../offline/index.js', () => ({
  saveDraft: vi.fn(() => Promise.resolve()),
  deleteDraft: vi.fn(() => Promise.resolve()),
  listDraftsForThread: vi.fn(() => Promise.resolve([])),
  queue: { enqueue: mocks.enqueue },
}));

import { CommentComposer } from './CommentParts.js';

const UPLOAD_ID = '44444444-4444-4444-8444-444444444444';
const PARENT_ID = '33333333-3333-4333-8333-333333333333';
const png = (size = 4): File =>
  new File([new Uint8Array(size)], 'gauge.png', { type: 'image/png' });

const renderComposer = () =>
  render(
    <CommentComposer
      storyId="11111111-1111-4111-8111-111111111111"
      threadId="22222222-2222-4222-8222-222222222222"
      parentContributionId={PARENT_ID}
    />,
  );

async function attach(file: File, altText?: string): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Add an image' }));
  await user.upload(screen.getByLabelText('Image or GIF'), file);
  if (altText !== undefined) await user.type(screen.getByLabelText(/describe the image/i), altText);
  return user;
}

const postButton = () => screen.getByRole('button', { name: 'Reply' });

beforeEach(() => {
  signInMember();
  vi.clearAllMocks();
  mocks.uploadMedia.mockResolvedValue({ upload_id: UPLOAD_ID });
  mocks.enqueue.mockResolvedValue('op-id');
});

describe('an image in a comment (SPEC §6.6)', () => {
  it('uploads the image with its description, then posts the comment with it', async () => {
    renderComposer();
    const file = png();
    const user = await attach(file, 'A river gauge');
    await user.type(screen.getByLabelText('Write a reply'), 'The gauge today');
    await user.click(postButton());

    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledTimes(1));
    expect(mocks.uploadMedia).toHaveBeenCalledWith(file, 'A river gauge');
    expect(mocks.mutate.mock.calls[0]?.[0]).toMatchObject({
      type: 'comment',
      body: 'The gauge today',
      attachment_ids: [UPLOAD_ID],
      parent_contribution_id: PARENT_ID,
    });
  });

  it('posts an image with no text, and starts over once it is sent', async () => {
    mocks.mutate.mockImplementation((_payload, options: { onSuccess: () => void }) =>
      options.onSuccess(),
    );
    renderComposer();
    const user = await attach(png(), 'A river gauge');
    await user.click(postButton());

    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledTimes(1));
    expect(mocks.mutate.mock.calls[0]?.[0]).toMatchObject({
      body: '',
      attachment_ids: [UPLOAD_ID],
    });
    expect(await screen.findByRole('button', { name: 'Add an image' })).toBeInTheDocument();
    expect(postButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it.each([
    ['no description', () => png(), undefined, /describe the image before/i],
    ['a file over the limit', () => png(5 * 1024 * 1024 + 1), 'A gauge', /limit is 5 MB/i],
  ])('sends nothing for %s', async (_label, file, altText, message) => {
    renderComposer();
    const user = await attach(file(), altText);
    await user.click(postButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(mocks.uploadMedia).not.toHaveBeenCalled();
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it('keeps the comment when the upload fails', async () => {
    mocks.uploadMedia.mockRejectedValue(new ApiClientError('network_error', 'Upload failed'));
    renderComposer();
    const user = await attach(png(), 'A gauge');
    await user.type(screen.getByLabelText('Write a reply'), 'Still here');
    await user.click(postButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be uploaded/i);
    expect(screen.getByLabelText('Write a reply')).toHaveValue('Still here');
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it('does not upload the same image twice when the post itself is retried', async () => {
    mocks.mutate.mockImplementation((_payload, options: { onError: (e: unknown) => void }) =>
      options.onError(new ApiClientError('attachment_not_cleared', 'Not cleared', 400)),
    );
    renderComposer();
    const user = await attach(png(), 'A gauge');
    await user.click(postButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(/still being checked/i);
    await waitFor(() => expect(postButton()).toBeEnabled());
    await user.click(postButton());
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledTimes(2));
    expect(mocks.uploadMedia).toHaveBeenCalledTimes(1);
  });

  it('posts nothing when the reply is cancelled during the upload', async () => {
    let finish: (upload: { upload_id: string }) => void = () => undefined;
    mocks.uploadMedia.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const { unmount } = renderComposer();
    const user = await attach(png(), 'A gauge');
    await user.click(postButton());
    unmount();
    finish({ upload_id: UPLOAD_ID });
    await Promise.resolve();
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it('keeps the image as it is while the comment is being sent', async () => {
    mocks.uploadMedia.mockReturnValue(new Promise(() => undefined));
    renderComposer();
    const user = await attach(png(), 'A gauge');
    await user.click(postButton());
    expect(screen.getByLabelText('Image or GIF')).toBeDisabled();
    expect(screen.getByLabelText(/describe the image/i)).toBeDisabled();
    expect(screen.getByRole('button', { name: /remove/i })).toBeDisabled();
  });

  it('has no axe violations with an image chosen', async () => {
    const { container } = renderComposer();
    await attach(png(), 'A gauge');
    expect(await checkA11y(container)).toHaveNoViolations();
  });
});
