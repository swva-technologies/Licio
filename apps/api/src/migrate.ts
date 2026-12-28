// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Applies every pending migration, then exits.  The production image has no
// drizzle-kit, so its `migrate` service runs this before the API starts.  It
// keeps the same journal table as `pnpm db:migrate`; a second run does nothing.
import { createDbClient, migrationsFolder } from '@licio/db';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { createLogger } from './lib/logger.js';

const logger = createLogger(process.env['LOG_LEVEL'] ?? 'info');
const url = process.env['DATABASE_URL'];
if (url === undefined || url === '') throw new Error('DATABASE_URL is required to migrate');

const db = createDbClient(url, {
  onNotice: (notice) => logger.debug({ pgNotice: notice }, 'postgres notice'),
});
try {
  await migrate(db, { migrationsFolder: migrationsFolder() });
  logger.info('database migrations are up to date');
} finally {
  await db.$client.end();
}
