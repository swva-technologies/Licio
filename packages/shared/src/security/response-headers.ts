// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The security headers that are the same on every response Licio serves.
//
// Three servers send them: the API, `vite preview` and the web server of the
// production stack (`deploy/Caddyfile`, through `scripts/generate-edge-headers.ts`).
// They all read this list, so the document and the API cannot drift apart.
// Like `csp.ts`, this module has no dependencies, because Vite's config loads it.

import { contentSecurityPolicyHeader } from './csp.js';

/** Where the browser sends a policy violation; the CSP names this group. */
export const CSP_REPORT_PATH = '/api/security/csp-report';

/** Every fixed header, except HSTS, which only an HTTPS origin may promise. */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': contentSecurityPolicyHeader(),
  'Reporting-Endpoints': `csp-endpoint="${CSP_REPORT_PATH}"`,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy':
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), bluetooth=(), accelerometer=(), gyroscope=(), magnetometer=(), serial=(), midi=()',
};

/** `Strict-Transport-Security`, for the API and the TLS-terminating edge. */
export const HSTS_HEADER = 'max-age=63072000; includeSubDomains; preload';
