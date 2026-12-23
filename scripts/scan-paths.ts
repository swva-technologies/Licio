// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Where the source-scanning gates look, and what they never walk into.

/** The web client's source root, relative to the repository. */
export const WEB_SRC = 'apps/web/src';

/** Installed dependencies and generated native or build output. */
export const SKIP_DIRS: ReadonlySet<string> = new Set(['node_modules', 'build', '.gradle', 'dist']);
