import 'dotenv/config';
import { defineConfig } from 'prisma/config';

import { prismaCliDatasource } from './src/config/database-tls';

/**
 * Prisma CLI configuration (RM M4.1).
 *
 * The CLI runs outside the Nest application, so it cannot use
 * `ConfigService`. `dotenv/config` here mirrors what `src/config/env.ts`
 * does for the running service — same `.env`, same precedence, so a
 * migration and the application can never disagree about which database
 * they are pointed at.
 *
 * `shadowDatabaseUrl` is where `migrate dev` replays the migration
 * history to detect drift. Prisma creates one automatically when the
 * user may `CREATEDB`; naming it explicitly means CI works with a role
 * that may not, and keeps the shadow off the development database.
 *
 * #342: migrations follow the application's TLS policy. With
 * DATABASE_SSL_MODE=verify-full the URLs are rewritten to the Prisma engine's
 * verifying form (CA from DATABASE_SSL_CA_FILE, hostname checked), and any TLS
 * parameter in the URL is removed so it cannot weaken that; production and
 * staging refuse to run a CLI command otherwise (`prismaCliDatasource`). With
 * the default `disable` the URLs are used as before (local development, CI).
 */
const { url, shadowDatabaseUrl } = prismaCliDatasource(process.env);

export default defineConfig({
  schema: 'prisma/schema',
  migrations: {
    path: 'prisma/migrations',
  },
  // Keys are omitted rather than set to `undefined`: with
  // `exactOptionalPropertyTypes` those are different things, and an
  // explicit `undefined` would also stop Prisma falling back to its own
  // resolution when a variable is genuinely unset.
  datasource: {
    ...(url === undefined ? {} : { url }),
    ...(shadowDatabaseUrl === undefined ? {} : { shadowDatabaseUrl }),
  },
});
