// SPDX-License-Identifier: AGPL-3.0-or-later

export interface ShutdownOptions {
  /** How long the work in progress gets before the process stops anyway. */
  readonly graceMs: number;
  readonly exit: (code: number) => void;
  readonly log: (event: string, meta: Record<string, unknown>) => void;
}

/**
 * A signal handler that lets the work in progress finish and then exits.  In a
 * container this process is number 1, where Linux ignores a signal nobody
 * handles: without this, each deploy waited out the supervisor's grace period
 * and then cut every open request.
 *
 * `drain` starts nothing new and resolves when nothing is left: closing the HTTP
 * server, stopping the background jobs, or both.
 */
export function createShutdownHandler(
  drain: () => Promise<unknown>,
  { graceMs, exit, log }: ShutdownOptions,
): (signal: string) => void {
  let stopping = false;
  return (signal) => {
    if (stopping) return;
    stopping = true;
    log('server.stopping', { signal });
    const stopped = (drained: boolean): void => {
      clearTimeout(deadline);
      log('server.stopped', { drained });
      exit(0);
    };
    const deadline = setTimeout(() => stopped(false), graceMs);
    drain().then(
      () => stopped(true),
      () => stopped(false),
    );
  };
}
