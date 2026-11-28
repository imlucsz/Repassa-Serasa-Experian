#!/usr/bin/env node
/**
 * Owner-operated RePassa logical database backup.
 *
 * Reads the target exclusively through pg_dump/SELECT verification queries.
 * Credentials must arrive through the environment variable named by
 * --database-url-env (default DATABASE_URL), never as command-line arguments.
 */
import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  APPLICATION_TABLES,
  applicationCountSql,
  assertNoSecretArguments,
  ensureOutsideGitWorktree,
  ensurePrivateOutputDir,
  fail,
  MIGRATION_NAMES_SQL,
  parseArgs,
  parsePostgresUrl,
  pgEnvironment,
  psqlJson,
  psqlScalar,
  redactSecrets,
  requireExistingFile,
  runProcess,
  SERVER_VERSION_SQL,
  sha256File,
  utcStamp,
  verifyPostgresTools,
  writeJsonAtomic,
} from './lib/backup-utils.mjs';

const USAGE = `Usage:
  node backend/scripts/backup/backup-database.mjs --out <outside-repo-dir> [options]

Options:
  --database-url-env NAME   Environment variable containing the PostgreSQL URL (default DATABASE_URL)
  --pg-bin DIR              Directory containing pg_dump, pg_restore and psql when not on PATH
  --ssl-root-cert FILE      PostgreSQL root CA certificate for remote verify-full TLS (recommended)
  --label TEXT              Safe lowercase label added to artifact names (optional)
  --help                    Show this help

Required environment: the URL variable must be set by the owner shell. Do not paste it into Git,
tickets, logs or command-line arguments. Remote targets default to PGSSLMODE=verify-full and reject weaker TLS modes.`;

function sanitizeLabel(value) {
  if (!value) return '';
  const label = String(value).toLowerCase().replace(/[^a-z0-9-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 32);
  return label ? `${label}-` : '';
}

function tocHasRequiredObjects(listText) {
  const missing = [];
  for (const table of APPLICATION_TABLES) {
    const escaped = table.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    const tableRe = new RegExp(`\\bTABLE\\s+public\\s+(?:"${escaped}"|${escaped})\\b`, 'u');
    const dataRe = new RegExp(`\\bTABLE\\s+DATA\\s+public\\s+(?:"${escaped}"|${escaped})\\b`, 'u');
    if (!tableRe.test(listText) || !dataRe.test(listText)) missing.push(table);
  }
  const requiredSchemaObjects = [
    'reservation_one_active_per_material',
    'materials_donor_id_fkey',
    'uploads_key_key',
  ];
  for (const objectName of requiredSchemaObjects) {
    if (!listText.includes(objectName)) missing.push(objectName);
  }
  return missing;
}

async function main() {
  assertNoSecretArguments(process.argv.slice(2));
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }
  const envName = args['database-url-env'] || 'DATABASE_URL';
  const out = await ensurePrivateOutputDir(await ensureOutsideGitWorktree(args.out, 'database backup output directory'));
  const parsed = parsePostgresUrl(process.env[envName], envName);
  if (!parsed.password) {
    fail(`${envName} does not contain a database password. Provide it only inside the owner-controlled environment variable.`);
  }
  const { tools, versions } = await verifyPostgresTools(args['pg-bin']);
  const sslRootCert = await requireExistingFile(args['ssl-root-cert'], '--ssl-root-cert');
  const env = pgEnvironment(parsed, {}, { sslRootCert });
  const secrets = [parsed.raw, parsed.password];

  const stamp = utcStamp();
  const label = sanitizeLabel(args.label);
  const dumpName = `repassa-db-${label}${stamp}.pgdump`;
  const dumpPath = join(out, dumpName);

  const rowCountsBefore = await psqlJson(tools.psql, env, applicationCountSql(), secrets);
  const dumpArgs = [
    '--format=custom',
    '--schema=public',
    '--no-owner',
    '--no-privileges',
    '--quote-all-identifiers',
    '--compress=6',
    `--file=${dumpPath}`,
    `--dbname=${parsed.database}`,
  ];
  await runProcess(tools.pgDump, dumpArgs, { env, timeoutMs: 15 * 60 * 1000, redact: secrets });
  const rowCountsAfter = await psqlJson(tools.psql, env, applicationCountSql(), secrets);
  if (JSON.stringify(rowCountsBefore) !== JSON.stringify(rowCountsAfter)) {
    fail('write activity was detected while pg_dump ran; stop application writes and rerun the backup so manifest counts represent one consistent snapshot');
  }

  const dumpInfo = await stat(dumpPath);
  if (!dumpInfo.isFile() || dumpInfo.size === 0) fail('pg_dump created an empty or missing archive');
  const sha256 = await sha256File(dumpPath);

  const list = await runProcess(tools.pgRestore, ['--list', dumpPath], { timeoutMs: 30000, redact: secrets });
  const missingTocObjects = tocHasRequiredObjects(list.stdout);
  if (missingTocObjects.length) {
    fail(`archive table-of-contents verification failed; missing: ${missingTocObjects.join(', ')}`);
  }

  const rowCounts = rowCountsAfter;
  const migrationNames = await psqlJson(tools.psql, env, MIGRATION_NAMES_SQL, secrets);
  const serverVersion = await psqlScalar(tools.psql, env, SERVER_VERSION_SQL, secrets);

  const manifest = {
    manifestVersion: 1,
    artifactType: 'repassa-postgres-logical-backup',
    createdAt: new Date().toISOString(),
    application: 'RePassa',
    schemaScope: 'public',
    managedSchemasExcluded: ['auth', 'storage', 'extensions', 'graphql', 'graphql_public', 'realtime', 'supabase_functions', 'supabase_migrations', 'vault'],
    dump: {
      file: dumpName,
      format: 'pg_dump custom archive (-Fc)',
      bytes: dumpInfo.size,
      sha256,
    },
    postgres: {
      serverVersion,
      pgDumpVersion: versions.pgDump,
      pgRestoreVersion: versions.pgRestore,
      psqlVersion: versions.psql,
    },
    contents: {
      applicationTables: APPLICATION_TABLES,
      rowCounts,
      migrationNames,
      includesPasswordHashesAndRefreshSessionHashes: true,
    },
    verification: {
      archiveReadableByPgRestore: true,
      requiredTocObjectsPresent: true,
      rowCountsStableBeforeAndAfterDump: true,
      tlsMode: env.PGSSLMODE,
      inheritedPgEnvironmentScrubbed: true,
      tocCheckedObjects: APPLICATION_TABLES.length + 3,
    },
    security: {
      containsPersonalDataAndCredentialHashes: true,
      encryptionRequiredAtRest: true,
      repositoryStorageForbidden: true,
      credentialMaterialIncluded: 'database rows only; no environment secrets or raw refresh tokens',
    },
  };
  const manifestPath = join(out, `repassa-db-${label}${stamp}.manifest.json`);
  await writeJsonAtomic(manifestPath, manifest);
  await writeFile(join(out, 'SHA256SUMS.txt'), `${sha256}  ${dumpName}\n`, { encoding: 'utf8', mode: 0o600 });

  console.log('Database backup completed.');
  console.log(`dump=${dumpPath}`);
  console.log(`manifest=${manifestPath}`);
  console.log(`sha256=${sha256}`);
  console.log(`bytes=${dumpInfo.size} tables=${APPLICATION_TABLES.length} migrations=${migrationNames.length}`);
  console.log('Store both files encrypted outside every Git worktree. The dump contains personal data, password hashes and refresh-session hashes.');
}

main().catch((error) => {
  console.error(redactSecrets(error?.message ?? String(error)));
  process.exitCode = 1;
});
