// SPDX-License-Identifier: AGPL-3.0-or-later
//
// How the treasury's routes refuse: the flags they stand behind, and the errors
// of their services on the wire.

import type { Context } from 'hono';
import { getKnomosisServices } from '../knomosis/services.js';
import type { AuthEnv } from '../middleware/auth.js';
import type { TreasuryGovernanceError } from '../treasury/profile.js';

export const deny = (code: string, message: string) => ({ error: { code, message } });
export const notFound = { error: { code: 'not_found', message: 'Resource not found' } };

/**
 * Answer a `TreasuryGovernanceError` on the wire.
 *
 * `c` is a real Hono `Context` and the status is passed through unchanged.  It
 * used to be typed `{ json: (body: unknown, status: never) => Response }` with
 * `error.status as never`, which type-checked by making the status parameter
 * uninhabited — so for the ~21 error branches that route through here, the RPC
 * client learned nothing about the body OR the status, and `deny`'s shape was
 * unchecked at every one.  `TreasuryGovernanceError['status']` is already the
 * narrow union `400 | 403 | 404 | 409 | 422 | 503`; every member is a
 * `ContentfulStatusCode`, so nothing needed asserting.
 */
export function tgError(c: Context<AuthEnv>, error: TreasuryGovernanceError) {
  return c.json(deny(error.code, error.message), error.status);
}

/** Governance surfaces need the governance flag; fund movement needs crypto. */
export function flagGate(kind: 'governance' | 'crypto'): { code: string; message: string } | null {
  const config = getKnomosisServices().config();
  if (!config.governanceEnabled) {
    return { code: 'governance_disabled', message: 'Governance is not enabled.' };
  }
  if (kind === 'crypto' && !config.cryptoEnabled) {
    return { code: 'crypto_disabled', message: 'Crypto features are disabled.' };
  }
  return null;
}
