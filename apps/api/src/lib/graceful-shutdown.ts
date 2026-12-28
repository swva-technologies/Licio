// SPDX-License-Identifier: AGPL-3.0-or-later

/** The parts of `node:http`'s server a shutdown uses. */
interface ClosableServer {
  close(callback: (error?: Error) => void): unknown;
}

export interface ShutdownOptions {
  /** How long open requests get before the process stops anyway. */
  readonly graceMs: number;
  readonly exit: (code: number) => void;
  readonly log: (event: string, meta: Record<string, unknown>) => void;
}

/**
 * A signal handler that stops taking connections, lets open requests finish and
 * then exits.  In a container the server is process 1, where Linux ignores a
 * signal nobody handles: without this, each deploy waited out the supervisor's
 * grace period and then cut every open request.
 */
export function createShutdownHandler(
  server: ClosableServer,
  { graceMs, exit, log }: ShutdownOptions,
): (signal: string) => void {
  let stopping = false;
  return (signal) => {
    if (stopping) return;
    stopping = true;
    log('server.stopping', { signal });
    const deadline = setTimeout(() => {
      log('server.stopped', { drained: false });
      exit(0);
    }, graceMs);
    server.close(() => {
      clearTimeout(deadline);
      log('server.stopped', { drained: true });
      exit(0);
    });
  };
}
