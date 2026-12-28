// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The HTTP half of a process: the app, the development traffic simulator in
// front of it, and the listening socket.  A worker never loads it.

import { existsSync, readFileSync } from 'node:fs';
import { createServer as createHttpsServer } from 'node:https';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import type { Logger } from 'pino';
import { createApp } from './app.js';
import { describeListenFailure, systemErrorCode } from './lib/listen-diagnostics.js';
import { notFoundHandler } from './middleware/error-handler.js';
import type { ReadinessProbe } from './routes/health.js';
import type { SimulatorServiceGraph } from './simulator/runtime.js';

const currentDir = resolve(fileURLToPath(import.meta.url), '..');

function getHttpsOptions(): { key: Buffer; cert: Buffer } | undefined {
  if (process.env['DEV_HTTPS'] !== 'true') return undefined;
  const keyPath = resolve(currentDir, '../../../localhost-key.pem');
  const certPath = resolve(currentDir, '../../../localhost.pem');
  if (!existsSync(keyPath) || !existsSync(certPath)) return undefined;
  return { key: readFileSync(keyPath), cert: readFileSync(certPath) };
}

/** Grace for pino's worker-thread transport to write the fatal line before the
 *  process exits (see the listen-error handler below). */
const FATAL_FLUSH_MS = 100;

export interface ServeApiOptions {
  readonly port: number;
  /** Development only: the services the traffic simulator drives, else null. */
  readonly simulatorGraph: SimulatorServiceGraph | null;
  readonly readinessProbes: readonly ReadinessProbe[];
  readonly logger: Logger;
}

/** Starts listening.  The result stops: open requests finish, new ones are refused. */
export async function serveApi({
  port,
  simulatorGraph: graph,
  readinessProbes,
  logger,
}: ServeApiOptions): Promise<() => Promise<void>> {
  const httpsOptions = getHttpsOptions();
  const baseApp = createApp({ readinessProbes });
  // `serve` needs only the fetch handler; capturing it (rather than the app
  // object) sidesteps typing the two differently-shaped Hono instances.
  let appFetch: typeof baseApp.fetch = baseApp.fetch;
  // DEV ONLY: the continuous traffic simulator. It drives the REAL pipelines with
  // deterministic, persona-shaped synthetic activity so a local tester can watch
  // the feed react to new posts, live discussion, and reading signals. NEVER
  // constructed in production (guarded by NODE_ENV) — the control routes are
  // mounted IN FRONT of the CSRF-protected app, exactly like the E2E test-auth
  // route, and are never part of the production AppType. Set LICIO_SIM=off (or 0)
  // to boot dev without it; LICIO_SIM=<scenario> selects the opening scenario
  // (default 'steady'); LICIO_SIM=idle boots it stopped for manual control.
  if (graph !== null && process.env['LICIO_SIM'] !== 'off' && process.env['LICIO_SIM'] !== '0') {
    try {
      const { DevTrafficSimulator } = await import('./simulator/runtime.js');
      const { createSimulatorRoutes } = await import('./simulator/routes.js');
      const { SIMULATOR_SCENARIO_IDS } = await import('@licio/shared');
      const { Hono } = await import('hono');
      const requested = process.env['LICIO_SIM'];
      const scenario =
        requested !== undefined && (SIMULATOR_SCENARIO_IDS as readonly string[]).includes(requested)
          ? (requested as (typeof SIMULATOR_SCENARIO_IDS)[number])
          : 'steady';
      const simulator = new DevTrafficSimulator({
        graph,
        scenario,
        seed: process.env['LICIO_SIM_SEED'] ?? 'licio-sim',
        log: (event, meta) => logger.info(meta, event),
      });
      // Mount the control routes ahead of the CSRF-protected app (sessionless),
      // the same placement the E2E test-auth route uses.
      // `notFound` on the WRAPPER too: `route()` copies the child's routes up, so a
      // path matching neither reaches THIS instance's handler, and Hono's default is
      // plain text — off the `apiErrorSchema` contract every client parses.
      appFetch = new Hono()
        .notFound(notFoundHandler)
        .route('/v1/dev/simulator', createSimulatorRoutes(simulator))
        .route('/', baseApp).fetch;
      if (requested !== 'idle') {
        // Autostart best-effort so `pnpm dev` shows live traffic immediately.
        void simulator
          .start({ scenario })
          .catch((err) => logger.warn({ err }, 'dev traffic simulator failed to start'));
      }
      logger.warn(
        { scenario, autostart: requested !== 'idle' },
        'DEV traffic simulator mounted at /v1/dev/simulator (development only; never in production).',
      );
    } catch (err) {
      logger.warn({ err }, 'dev traffic simulator wiring skipped (non-fatal)');
    }
  }

  const server = serve(
    {
      fetch: appFetch,
      port,
      ...(httpsOptions !== undefined
        ? { createServer: createHttpsServer, serverOptions: httpsOptions }
        : {}),
    },
    (info) => {
      logger.info({ port: info.port, https: httpsOptions !== undefined }, 'Server started');
    },
  );

  /**
   * Listen failures are DIAGNOSED, not thrown raw.
   *
   * Without this handler the server emits an unhandled `'error'` event, which Node
   * turns into an uncaught exception: the operator gets a `node:net` stack ending
   * in `EADDRINUSE` / `address: '::'`, which states what the kernel refused but
   * nothing about what to do — and `pnpm dev` interleaves it with the web server's
   * output, so it reads as a crash of unknown origin. `describeListenFailure`
   * turns each known cause into one actionable sentence.
   *
   * Every path exits NON-ZERO: a server that cannot listen must never linger as a
   * half-booted process that a supervisor, a health check, or CI reads as healthy.
   */
  server.on('error', (error: Error) => {
    const code = systemErrorCode(error);
    logger.fatal({ err: error, port, code }, describeListenFailure(code, port));
    // pino's development transport (`pino-pretty`) writes on a worker thread, so
    // an immediate exit can truncate the very message this handler exists to
    // deliver. Flush, then exit on the next macrotask — and do NOT `unref` the
    // timer: with the listen failed the event loop may otherwise drain and exit 0,
    // reporting success for a server that never started.
    logger.flush();
    setTimeout(() => process.exit(1), FATAL_FLUSH_MS);
  });

  return () =>
    new Promise((done) => {
      server.close(() => done());
    });
}
