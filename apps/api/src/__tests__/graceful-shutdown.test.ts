// SPDX-License-Identifier: AGPL-3.0-or-later
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createShutdownHandler } from '../lib/graceful-shutdown.js';

describe('graceful shutdown', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('lets an open request finish, refuses new ones, then exits', async () => {
    let answer: ServerResponse | undefined;
    const server = createServer((_request, response) => {
      answer = response;
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const open = fetch(url, { headers: { connection: 'close' } });
    await vi.waitFor(() => expect(answer).toBeDefined());

    const exit = vi.fn();
    const close = () => new Promise((done) => server.close(done));
    const stop = createShutdownHandler(close, { graceMs: 5_000, exit, log: () => {} });
    stop('SIGTERM');
    await expect(fetch(url)).rejects.toThrow();
    expect(exit).not.toHaveBeenCalled();

    answer?.end('done');
    expect(await (await open).text()).toBe('done');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
  });

  it('stops anyway when the work never ends, and only once', () => {
    vi.useFakeTimers();
    const drain = vi.fn(() => new Promise(() => {}));
    const exit = vi.fn();
    const stop = createShutdownHandler(drain, { graceMs: 1_000, exit, log: () => {} });
    stop('SIGTERM');
    stop('SIGINT');
    expect(drain).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(999);
    expect(exit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(exit).toHaveBeenCalledTimes(1);
  });
});
