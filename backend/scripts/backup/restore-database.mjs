#!/usr/bin/env node
/**
 * RePassa logical database restore into an empty replacement database.
 *
 * Safety posture: this script intentionally refuses targets that already contain
 * application tables. Disaster recovery should create a fresh disposable or
 * replacement database; it must never overwrite production in place.
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import {
  APPLICATION_TABLES,
  applicationCountSql,
  assertNoSecretArguments,
  assertPgRestoreDestination,
  ensureOutsideGitWorktree,
  fail,
  isLoopbackHost,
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
  node backend/scripts/backup/restore-database.mjs --dump <backup.pgdump> --out <report-dir> [options]

Options:
  --manifest FILE           Matching backup manifest (default: dump basename with .manifest.json)
  --target-url-env NAME     Environment variable containing the EMPTY target URL (default RESTORE_DATABASE_URL)
  --target-kind KIND        disposable or replacement (required)
  --expected-host HOST      Non-secret target hostname expected by the operator (required)
  --ssl-root-cert FILE      PostgreSQL root CA certificate for remote verify-full TLS (recommended)
  --pg-bin DIR              Directory containing pg_restore and psql when not on PATH
  --help                    Show this help

The target must be empty of RePassa application tables. Remote targets require typing a
target-specific RESTAURAR phrase in an interactive terminal. Credentials are read only from
the named environment variable.`;

function prompt(query) {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  return new Promise((resolvePromise) => rl.question(query, (answer) => {
    rl.close();
    resolvePromise(answer);
  }));
}

function defaultManifestPath(dumpPath) {
  return dumpPath.endsWith('.pgdump') ? `${dumpPath.slice(0, -'.pgdump'.length)}.manifest.json` : `${dumpPath}.manifest.json`;
}

async function confirmRemoteTarget(parsed, destination) {
  if (isLoopbackHost(parsed.host)) return;
  if (!process.stdin.isTTY) {
    fail('Remote restore requires an interactive terminal; refusing non-interactive remote restore');
  }
  const confirmation = `RESTAURAR ${parsed.database}@${parsed.host}:${parsed.port}`;
  console.log(`Remote empty replacement database target: host=${parsed.host} port=${parsed.port} database=${parsed.database} user=${parsed.user} kind=${destination.kind}`);
  console.log('Credentials are never printed. Compare the non-secret identity with the intended replacement database before confirming.');
  const answer = await prompt(`Type ${confirmation} to confirm this empty replacement target: `);
  if (answer !== confirmation) fail('remote restore target identity was not confirmed exactly; aborted before any restore operation');
}

async function assertEmptyTarget(psql, env, secrets) {
  const tableChecks = APPLICATION_TABLES.map((table) => `'${table}', to_regclass('public.${table}') IS NOT NULL`);
  const typeChecks = [
    ['type_role', 'public.role'],
    ['type_category', 'public.category'],
    ['type_condition', 'public.condition'],
    ['type_material_status', 'public.material_status'],
    ['type_reservation_status', 'public.reservation_status'],
    ['type_InstitutionStatus', 'public."InstitutionStatus"'],
  ].map(([name, type]) => `'${name}', to_regtype('${type}') IS NOT NULL`);
  const sql = `SELECT jsonb_build_object(${[...tableChecks, ...typeChecks].join(', ')})::text`;
  const existing = await psqlJson(psql, env, sql, secrets);
  const present = Object.entries(existing).filter(([, value]) => value).map(([key]) => key);
  if (present.length) {
    fail(`target is not empty; existing application objects: ${present.join(', ')}. Create a fresh replacement database instead of overwriting.`);
  }
}

function requiredSchemaValidation() {
  return `SELECT jsonb_build_object(
    'indexes', (SELECT coalesce(jsonb_agg(indexname ORDER BY indexname), '[]'::jsonb) FROM pg_indexes WHERE schemaname='public'),
    'constraints', (SELECT coalesce(jsonb_agg(conname ORDER BY conname), '[]'::jsonb) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public'),
    'invalidConstraints', (SELECT count(*)::int FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public' AND NOT c.convalidated),
    'foreignKeys', (SELECT count(*)::int FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public' AND c.contype='f')
  )::text`;
}

function assertRequiredSchema(schemaInfo) {
  const requiredIndexes = ['reservation_one_active_per_material', 'uploads_key_key', 'users_email_key'];
  const requiredConstraints = [
    'reservations_expires_after_created',
    'materials_donor_id_fkey',
    'reservations_material_id_fkey',
    'uploads_owner_id_fkey',
  ];
  const missingIndexes = requiredIndexes.filter((name) => !schemaInfo.indexes.includes(name));
  const missingConstraints = requiredConstraints.filter((name) => !schemaInfo.constraints.includes(name));
  if (missingIndexes.length || missingConstraints.length || schemaInfo.invalidConstraints !== 0 || schemaInfo.foreignKeys < 10) {
    fail(`restored schema validation failed; missingIndexes=${missingIndexes.join(',') || 'none'} missingConstraints=${missingConstraints.join(',') || 'none'} invalid=${schemaInfo.invalidConstraints} foreignKeys=${schemaInfo.foreignKeys}`);
  }
}

function assertCountAndMigrationMatch(expectedCounts, actualCounts, expectedMigrations, actualMigrations) {
  for (const table of APPLICATION_TABLES) {
    const expected = Number(expectedCounts?.[table]);
    const actual = Number(actualCounts?.[table]);
    if (!Number.isFinite(expected) || !Number.isFinite(actual) || expected !== actual) {
      fail(`restored row-count mismatch for ${table}: expected ${expectedCounts?.[table]} got ${actualCounts?.[table]}`);
    }
  }
  if (JSON.stringify(expectedMigrations) !== JSON.stringify(actualMigrations)) {
    fail('restored Prisma migration history does not match the backup manifest');
  }
}

async function main() {
  assertNoSecretArguments(process.argv.slice(2));
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }
  if (!args.dump) fail('--dump is required');
  const dumpPath = await ensureOutsideGitWorktree(args.dump, 'database dump path');
  const out = await ensureOutsideGitWorktree(args.out, 'restore report output directory');
  const envName = args['target-url-env'] || 'RESTORE_DATABASE_URL';
  const parsed = parsePostgresUrl(process.env[envName], envName);
  if (!parsed.password) fail(`${envName} does not contain a database password`);
  const destination = assertPgRestoreDestination(parsed, {
    targetKind: args['target-kind'],
    expectedHost: args['expected-host'],
  });
  const sslRootCert = await requireExistingFile(args['ssl-root-cert'], '--ssl-root-cert');
  const secrets = [parsed.raw, parsed.password];
  const { tools } = await verifyPostgresTools(args['pg-bin']);
  const env = pgEnvironment(parsed, {}, { sslRootCert });

  const manifestPath = args.manifest ? await ensureOutsideGitWorktree(args.manifest, 'backup manifest path') : defaultManifestPath(dumpPath);
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (manifest.artifactType !== 'repassa-postgres-logical-backup') fail('manifest is not a RePassa PostgreSQL backup manifest');
  const dumpInfo = await stat(dumpPath);
  const actualSha = await sha256File(dumpPath);
  if (manifest.dump?.sha256 !== actualSha || Number(manifest.dump?.bytes) !== Number(dumpInfo.size)) {
    fail('backup archive checksum/size does not match the manifest; refusing to restore a corrupted or mismatched file');
  }
  const toc = await runProcess(tools.pgRestore, ['--list', dumpPath], { timeoutMs: 30000, redact: secrets });
  // PostgreSQL databases already contain public. pg_dump records CREATE SCHEMA
  // public when that schema is dumped, so a fresh replacement database would
  // otherwise fail before restoring any application object. Filter only that
  // pre-existing schema/COMMENT entry through pg_restore's documented use-list
  // mechanism; all application tables, types, constraints, indexes and data stay selected.
  const filteredToc = toc.stdout.split(/\r?\n/u).filter((line) => !(
    /^\s*\d+;.*\bSCHEMA\s+-\s+"?public"?\b/u.test(line)
    || /^\s*\d+;.*\bCOMMENT\s+-\s+SCHEMA\s+"?public"?\b/u.test(line)
  ));
  if (!filteredToc.some((line) => /\bTABLE\s+DATA\s+public\b/u.test(line))) {
    fail('backup archive table-of-contents did not contain restorable public schema table data');
  }
  await mkdir(out, { recursive: true, mode: 0o700 });
  const tocPath = join(out, 'repassa-restore-filtered-toc.list');
  await writeFile(tocPath, `${filteredToc.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });

  await confirmRemoteTarget(parsed, destination);
  await assertEmptyTarget(tools.psql, env, secrets);

  const started = process.hrtime.bigint();
  await runProcess(tools.pgRestore, [
    '--exit-on-error',
    '--single-transaction',
    '--no-owner',
    '--no-privileges',
    '--use-list', tocPath,
    `--dbname=${parsed.database}`,
    dumpPath,
  ], { env, timeoutMs: 20 * 60 * 1000, redact: secrets });
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;

  const actualCounts = await psqlJson(tools.psql, env, applicationCountSql(), secrets);
  const actualMigrations = await psqlJson(tools.psql, env, MIGRATION_NAMES_SQL, secrets);
  assertCountAndMigrationMatch(manifest.contents?.rowCounts, actualCounts, manifest.contents?.migrationNames, actualMigrations);
  const schemaInfo = await psqlJson(tools.psql, env, requiredSchemaValidation(), secrets);
  assertRequiredSchema(schemaInfo);
  const serverVersion = await psqlScalar(tools.psql, env, SERVER_VERSION_SQL, secrets);

  const report = {
    reportVersion: 1,
    artifactType: 'repassa-postgres-restore-verification',
    restoredAt: new Date().toISOString(),
    dumpFile: basename(dumpPath),
    dumpSha256: actualSha,
    postgres: { serverVersion },
    restoreElapsedMs: Math.round(elapsedMs),
    rowCounts: actualCounts,
    migrationNames: actualMigrations,
    schemaValidation: {
      requiredIndexesPresent: true,
      requiredConstraintsPresent: true,
      invalidConstraints: schemaInfo.invalidConstraints,
      foreignKeys: schemaInfo.foreignKeys,
    },
    targetWasEmptyBeforeRestore: true,
    destination: {
      kind: destination.kind,
      hostIdentifiedWithoutSecret: destination.host,
      port: parsed.port,
      database: parsed.database,
      expectedHostMatched: true,
      knownProductionDestinationRejected: true,
    },
    sessionHandling: 'Refresh-session rows were restored. Review BACKUP-RECOVERY.md before deciding whether to revoke sessions or rotate application secrets for a real incident.',
  };
  const reportPath = join(out, `repassa-db-restore-verification-${utcStamp()}.json`);
  await writeJsonAtomic(reportPath, report);

  console.log('Database restore verification completed.');
  console.log(`report=${reportPath}`);
  console.log(`restoreMs=${Math.round(elapsedMs)} migrations=${actualMigrations.length} foreignKeys=${schemaInfo.foreignKeys}`);
  console.log('Do not point production traffic at the recovered database until storage recovery and application smoke verification also pass.');
}

main().catch((error) => {
  console.error(redactSecrets(error?.message ?? String(error)));
  process.exitCode = 1;
});
