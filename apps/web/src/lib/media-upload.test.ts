// SPDX-License-Identifier: AGPL-3.0-or-later
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resetApiClientState } from './api.js';
import { uploadMedia } from './media-upload.js';

const UPLOAD = {
  upload_id: '44444444-4444-4444-8444-444444444444',
  content_type: 'image/png',
  byte_size: 3,
  alt_text: 'A map',
  metadata_stripped: true,
  scan_state: 'clear',
  created_at: '2026-06-09T13:00:00.000Z',
  url: '/v1/uploads/44444444-4444-4444-8444-444444444444',
};

interface Answer {
  status: number;
  body: string;
  headers?: Record<string, string>;
}

let answers: (Answer | 'offline')[] = [];
let tokensSent: (string | undefined)[] = [];

class FakeXhr {
  status = 0;
  responseText = '';
  withCredentials = false;
  upload: {
    onprogress?: (e: { lengthComputable: boolean; loaded: number; total: number }) => void;
  } = {};
  onload: () => void = () => undefined;
  onerror: () => void = () => undefined;
  #sent: Record<string, string> = {};
  #answer: Record<string, string> = {};
  open(): void {}
  setRequestHeader(name: string, value: string): void {
    this.#sent[name] = value;
  }
  getResponseHeader(name: string): string | null {
    return this.#answer[name] ?? null;
  }
  send(): void {
    expect(this.withCredentials).toBe(true);
    tokensSent.push(this.#sent['x-csrf-token']);
    this.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 4 });
    const next = answers.shift();
    if (next === undefined || next === 'offline') {
      this.onerror();
      return;
    }
    this.status = next.status;
    this.responseText = next.body;
    this.#answer = next.headers ?? {};
    this.onload();
  }
}

let issued = 0;
beforeEach(() => {
  resetApiClientState();
  answers = [];
  tokensSent = [];
  issued = 0;
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      issued += 1;
      return Response.json({ token: `issued-${issued}` });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const file = new File([new Uint8Array([1, 2, 3])], 'map.png', { type: 'image/png' });
const ok = (headers?: Record<string, string>): Answer => ({
  status: 201,
  body: JSON.stringify(UPLOAD),
  ...(headers ? { headers } : {}),
});

it('uploads with a token, reports progress, and uses the token each answer brings', async () => {
  answers = [ok({ 'x-csrf-token': 'next' }), ok()];
  const progress = vi.fn();
  await expect(uploadMedia(file, 'A map', progress)).resolves.toMatchObject({ byte_size: 3 });
  await uploadMedia(file);
  expect(progress).toHaveBeenCalledWith(0.25);
  expect(tokensSent).toEqual(['issued-1', 'next']);
});

it('sends the file again when the kept token was refused', async () => {
  answers = [
    ok({ 'x-csrf-token': 'stale' }),
    { status: 403, body: '{"error":"CSRF token invalid"}', headers: { 'x-csrf-refused': '1' } },
    ok(),
  ];
  await uploadMedia(file);
  await expect(uploadMedia(file)).resolves.toBeDefined();
  expect(tokensSent).toEqual(['issued-1', 'stale', 'issued-2']);
});

it.each([
  ['offline' as const, 'network_error'],
  [{ status: 415, body: '{"error":{"code":"invalid_file","message":"no"}}' }, 'invalid_file'],
  [{ status: 502, body: 'gateway' }, 'http_502'],
  [{ status: 201, body: '{}' }, 'invalid_response'],
])('turns %j into a typed error', async (answer, code) => {
  answers = [answer];
  await expect(uploadMedia(file)).rejects.toMatchObject({ code });
});
