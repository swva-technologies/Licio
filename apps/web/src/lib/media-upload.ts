// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Uploading an image, video or caption file (WS-G.3.7b, WS-Q.5.2).  Apart from
// `api.ts` so that only a page with a composer loads it.

import {
  apiErrorSchema,
  CSRF_TOKEN_HEADER,
  type UploadPublic,
  uploadPublicSchema,
} from '@licio/shared';
import { API_BASE, ApiClientError, withToken } from './api.js';

/**
 * Upload media bytes (image/video/captions) through the scan-gated upload path.
 * EXIF/GPS is stripped server-side before storage; video containers are sniffed.
 * Uses `XMLHttpRequest` (not `fetch`) so real byte progress is reported via
 * `onProgress` (0–1); a single-use CSRF token is attached and credentials
 * ride the cookie, matching the mutation contract.
 */
export async function uploadMedia(
  file: File,
  altText?: string,
  onProgress?: (fraction: number) => void,
): Promise<UploadPublic> {
  const form = new FormData();
  form.set('file', file);
  if (altText !== undefined && altText.length > 0) form.set('alt_text', altText);
  // Not in the queue of other writes, which would wait for the whole file.
  const { xhr: raw, body } = await withToken(
    (token) =>
      new Promise<{ xhr: XMLHttpRequest; body: unknown }>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `${API_BASE}/v1/uploads`);
        xhr.withCredentials = true;
        if (token) xhr.setRequestHeader(CSRF_TOKEN_HEADER, token);
        if (onProgress) {
          xhr.upload.onprogress = (e) => {
            if (e.lengthComputable) onProgress(e.loaded / e.total);
          };
        }
        xhr.onload = () => {
          let parsed: unknown;
          try {
            parsed = JSON.parse(xhr.responseText);
          } catch {
            parsed = null;
          }
          resolve({ xhr, body: parsed });
        };
        xhr.onerror = () => reject(new ApiClientError('network_error', 'Upload failed'));
        xhr.send(form);
      }),
    (answer, name) => answer.xhr.getResponseHeader(name),
  );
  if (raw.status < 200 || raw.status >= 300) {
    const parsed = apiErrorSchema.safeParse(body);
    throw parsed.success
      ? new ApiClientError(parsed.data.error.code, parsed.data.error.message, raw.status)
      : new ApiClientError(`http_${raw.status}`, 'Upload failed', raw.status);
  }
  const parsed = uploadPublicSchema.safeParse(body);
  if (!parsed.success) throw new ApiClientError('invalid_response', 'Malformed upload response');
  return parsed.data;
}
