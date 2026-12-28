// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Writes the security headers of the static site as a Caddy snippet, from the
// list the API sends (`packages/shared/src/security/response-headers.ts`).
// The web image runs this while it builds, so no copy is kept in the tree.
//
//   tsx scripts/generate-edge-headers.ts <output file>
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HSTS_HEADER, SECURITY_HEADERS } from '../packages/shared/src/security/response-headers.js';

/** A `header` block.  Backquotes are Caddy's raw strings, so a value may hold `"`. */
export function edgeHeadersSnippet(): string {
  const headers = { ...SECURITY_HEADERS, 'Strict-Transport-Security': HSTS_HEADER };
  const lines = Object.entries(headers).map(([name, value]) => {
    if (/[`\n{}]/.test(value)) throw new Error(`${name} cannot be written as a Caddy raw string`);
    return `\t${name} \`${value}\``;
  });
  return `header {\n${lines.join('\n')}\n}\n`;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2];
  if (target === undefined) throw new Error('usage: generate-edge-headers.ts <output file>');
  writeFileSync(target, edgeHeadersSnippet());
}
