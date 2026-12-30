// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A proxy between the browser and the app, for what Playwright cannot see from
// inside: the service worker's requests, and those of a page that is already closed.
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { declaredAdult } from './declared-adult.js';

const APP_PORT = 4173;
const APP = `http://localhost:${APP_PORT}`;

export interface AppProxy {
  readonly origin: string;
  close(): Promise<void>;
}

export interface ProxyHooks {
  /** Deal with a request here; answer true to keep it from the app. */
  intercept?(path: string, req: IncomingMessage, res: ServerResponse): boolean;
  /** Called with each answer the app gave. */
  answered?(method: string, path: string, status: number): void;
}

export async function startAppProxy(hooks: ProxyHooks): Promise<AppProxy> {
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    if (hooks.intercept?.(path, req, res)) return;
    // The app accepts writes from its own address only, and the browser is at ours.
    const headers = { ...req.headers };
    if (headers.origin !== undefined) headers.origin = APP;
    if (headers.referer !== undefined) headers.referer = `${APP}/`;
    // The host is given apart from the path, so that no request can choose another host.
    const upstream = httpRequest(
      { host: 'localhost', port: APP_PORT, path: req.url, method: req.method, headers },
      (answer) => {
        const status = answer.statusCode ?? 502;
        hooks.answered?.(req.method ?? 'GET', path, status);
        res.writeHead(status, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on('error', () => res.destroy());
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });
  await new Promise<void>((done) => server.listen(0, 'localhost', done));
  return {
    origin: `http://localhost:${(server.address() as AddressInfo).port}`,
    async close() {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}

/** The proxy's address is known only once it listens, so the reader's 18+
 *  declaration is given to the page rather than to the project's settings. */
export async function declareAdultAt(page: Page, origin: string): Promise<void> {
  const stored = declaredAdult(origin).origins.flatMap((entry) => entry.localStorage);
  await page.addInitScript((items) => {
    for (const { name, value } of items) localStorage.setItem(name, value);
  }, stored);
}
