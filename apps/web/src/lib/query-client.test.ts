// SPDX-License-Identifier: AGPL-3.0-or-later
import { QueryObserver } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { createAppQueryClient, purgeQueries } from './query-client.js';

describe('what a purge leaves', () => {
  it('asks again for what is on screen when another account takes over', async () => {
    const client = createAppQueryClient();
    client.setQueryData(['private'], 'the first account’s');
    let account = 'first';
    const answers: Array<() => void> = [];
    const observer = new QueryObserver(client, {
      queryKey: ['feed'],
      queryFn: () => {
        const asked = account;
        return new Promise<string>((resolve) => answers.push(() => resolve(asked)));
      },
    });
    const stop = observer.subscribe(() => undefined);
    expect(answers).toHaveLength(1);

    account = 'second';
    purgeQueries(client, 'other-account');
    expect(client.getQueryData(['private'])).toBeUndefined();
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    // The first account's answer arrives late, and is not taken.
    answers[0]?.();
    answers[1]?.();
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe('second'));
    stop();
  });

  it('asks for nothing after a sign-out', () => {
    const client = createAppQueryClient();
    const queryFn = vi.fn(() => new Promise<string>(() => undefined));
    const stop = new QueryObserver(client, { queryKey: ['feed'], queryFn }).subscribe(
      () => undefined,
    );
    purgeQueries(client, 'signed-out');
    expect(client.getQueryCache().getAll()).toHaveLength(0);
    expect(queryFn).toHaveBeenCalledTimes(1);
    stop();
  });
});
