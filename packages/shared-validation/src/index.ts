import { z } from 'zod';
import type { BusinessEdition } from '@pos/shared-types';

/**
 * Runtime configuration, validated once at start-up by the Electron main process and the local API.
 * Error messages name the setting but never repeat its value, so a mistyped secret is never printed.
 */

export const editionSettingSchema = z.enum(['drug_store', 'agro_chemicals']);

/** BUSINESS_EDITION as written in .env, to the id the code uses. */
export function editionFromSetting(setting: z.infer<typeof editionSettingSchema>): BusinessEdition {
  return setting === 'drug_store' ? 'drug-store' : 'agro-chemicals';
}

export const emptyQuerySchema = z.object({}).strict();

const blankToUndefined = (value: unknown) => (typeof value === 'string' && value.trim() === '' ? undefined : value);

const databaseUrlSchema = z.preprocess(
  blankToUndefined,
  z
    .string()
    .url()
    .refine((value) => value.startsWith('mysql://'), { message: 'DATABASE_URL must use the mysql:// protocol' })
    .refine((value) => {
      try {
        return new URL(value).pathname.length > 1;
      } catch {
        return false;
      }
    }, { message: 'DATABASE_URL must name a database, for example /drug_store_db' })
    .optional(),
);

export const runtimeEnvironmentSchema = z.object({
  BUSINESS_EDITION: editionSettingSchema,
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  API_PORT: z.coerce.number().int().min(1024).max(65535).default(4317),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: databaseUrlSchema,
  /**
   * Shared secret the Electron main process gives the API at launch; every request except the health
   * check must carry it. Set it in .env only to call the API by hand during development.
   */
  API_CLIENT_SECRET: z.preprocess(blankToUndefined, z.string().min(32, 'API_CLIENT_SECRET must be at least 32 characters').optional()),
  /** Sign the owner out after this many minutes without activity. */
  SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).max(24 * 60).default(120),
  /** Sign the owner out after this many hours whatever the activity. */
  SESSION_MAX_HOURS: z.coerce.number().int().min(1).max(72).default(12),
  /** Where backups are kept. Default: %APPDATA%MedStock-AgroStockackups (outside the app, its data and MySQL's data). */
  BACKUP_ROOT: z.preprocess(blankToUndefined, z.string().min(3).max(260).optional()),
  /** Folder holding mysqldump.exe and mysql.exe. Default: found on PATH or under C:Program FilesMySQL. */
  MYSQL_BIN_DIR: z.preprocess(blankToUndefined, z.string().min(3).max(260).optional()),
  /** Folder of the Prisma migrations shipped with the app (used to bring a restored older backup up to date). */
  MIGRATIONS_DIR: z.preprocess(blankToUndefined, z.string().min(3).max(260).optional()),
  /**
   * Apply the shipped database migrations at start-up (the packaged app, with its own MySQL). Off by default:
   * during development migrations are run by hand with `npm run db:migrate:deploy`.
   */
  AUTO_MIGRATE: z.preprocess(blankToUndefined, z.enum(['0', '1', 'false', 'true']).default('0').transform((value) => value === '1' || value === 'true')),
  /** Recorded in each backup's manifest. */
  APP_VERSION: z.preprocess(blankToUndefined, z.string().max(40).default('0.1.0')),
  /** Google OAuth client for the Drive backup (a "Desktop app" client from the owner's Google Cloud project). */
  GOOGLE_OAUTH_CLIENT_ID: z.preprocess(blankToUndefined, z.string().regex(/^[\w.-]+\.apps\.googleusercontent\.com$/, 'GOOGLE_OAUTH_CLIENT_ID must be an OAuth client id ending in .apps.googleusercontent.com').optional()),
  /** Google issues a secret even for Desktop clients; Google treats it as non-confidential, but keep it out of source control. */
  GOOGLE_OAUTH_CLIENT_SECRET: z.preprocess(blankToUndefined, z.string().min(10).max(200).optional()),
  /** Test only: point the Drive client at a local fake server. Must be https, or http on 127.0.0.1. */
  GOOGLE_API_BASE_URL: z.preprocess(blankToUndefined, z.string().url().refine((value) => value.startsWith('https://') || value.startsWith('http://127.0.0.1'), 'GOOGLE_API_BASE_URL must be https (or http://127.0.0.1 for tests)').optional()),
});

export type RuntimeEnvironmentInput = z.infer<typeof runtimeEnvironmentSchema>;
export type RuntimeEnvironment = RuntimeEnvironmentInput & { edition: BusinessEdition };

export function parseRuntimeEnvironment(environment: NodeJS.ProcessEnv): RuntimeEnvironment {
  const result = runtimeEnvironmentSchema.safeParse(environment);
  if (!result.success) {
    const messages = result.error.issues.map((issue) => `${issue.path.join('.') || 'environment'}: ${issue.message}`);
    throw new Error(`Invalid runtime configuration: ${messages.join('; ')}`);
  }
  return { ...result.data, edition: editionFromSetting(result.data.BUSINESS_EDITION) };
}
