#!/usr/bin/env node
/**
 * Verify that a RePassa database backup and private Storage export form one
 * recoverable backup set.
 *
 * Artifact checks validate both manifests, the archive checksum/size and every
 * exported object file checksum. Relationship checks are read-only and should
 * preferably run against a restored snapshot, not changing production rows.
 */
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import {
  APPLICATION_TABLES,
  applicationCountSql,
  assertNoSecretArguments,
  assertSafeObjectKey,
  ensureOutsideGitWorktree,
  fail,
  MIGRATION_NAMES_SQL,
  parseArgs,
  parsePostgresUrl,
  pgEnvironment,
  psqlJson,
  redactSecrets,
  requireExistingFile,
  runProcess,
  safeObjectFilePath,
  sha256File,
  utcStamp,
  verifyPostgresTools,
  writeJsonAtomic,
} from './lib/backup-utils.mjs';

const USAGE = `Usage:
  node backend/scripts/backup/verify-backup-set.mjs --database-manifest <db.manifest.json> --storage-manifest <storage.manifest.json> --database-role <restored|source> --out <report-dir> [options]

Options:
  --dump FILE               Database archive override (default: file named by the database manifest beside it)
  --objects-root DIR        Exported object root (default: objects/ beside the Storage manifest)
  --database-url-env NAME   Environment variable containing the verification database URL
                            (default RESTORE_DATABASE_URL for restored, DATABASE_URL for source)
  --ssl-root-cert FILE      PostgreSQL root CA certificate for remote verify-full TLS (recommended)
  --pg-bin DIR              Directory containing PostgreSQL client tools when not on PATH
  --help                    Show this help

This check is read-only. database-role=restored is the preferred evidence because a restored
snapshot is fixed. database-role=source is permitted only as weaker immediate evidence during a
write freeze; later production writes can make the comparison fail. Orphaned storage objects are
reported as warnings; missing or mismatched referenced objects are fatal.`;

const UPLOADS_SQL = `SELECT coalesce(jsonb_agg(jsonb_build_object(
  'key', key,
  'contentType', content_type,
  'sizeBytes', size_bytes,
  'consumed', consumed_at IS NOT NULL
) ORDER BY key), '[]'::jsonb)::text FROM public.uploads`;

const MATERIAL_KEYS_SQL = `SELECT coalesce(jsonb_agg(image_key ORDER BY image_key), '[]'::jsonb)::text
FROM (SELECT DISTINCT image_key FROM public.materials WHERE image_key IS NOT NULL) material_keys`;

function assertSafeArtifactFileName(fileName, label) {
  if (!fileName || fileName !== basename(fileName) || fileName.includes('/') || fileName.includes('\\')) {
    fail(`${label} must be a local file name, not a path`);
  }
  return fileName;
}

async function verifyDatabaseArtifact(databaseManifestPath, dumpOverride, pgRestore, secrets) {
  const manifest = JSON.parse(await readFile(databaseManifestPath, 'utf8'));
  if (manifest.artifactType !== 'repassa-postgres-logical-backup') fail('input is not a RePassa PostgreSQL backup manifest');
  if (manifest.verification?.archiveReadableByPgRestore !== true
    || manifest.verification?.requiredTocObjectsPresent !== true
    || manifest.verification?.rowCountsStableBeforeAndAfterDump !== true) {
    fail('database manifest is incomplete or lacks required backup verification markers');
  }
  if (!manifest.contents?.rowCounts || !Array.isArray(manifest.contents?.migrationNames)) {
    fail('database manifest lacks row counts or migration history required for backup-set verification');
  }

  const fileName = assertSafeArtifactFileName(manifest.dump?.file, 'database dump file in manifest');
  const dumpPath = dumpOverride || join(dirname(databaseManifestPath), fileName);
  const dumpInfo = await stat(dumpPath);
  if (!dumpInfo.isFile()) fail('database dump path is not a file');
  const actualSha = await sha256File(dumpPath);
  if (manifest.dump?.sha256 !== actualSha || Number(manifest.dump?.bytes) !== Number(dumpInfo.size)) {
    fail('database archive checksum/size does not match its manifest');
  }
  const toc = await runProcess(pgRestore, ['--list', dumpPath], { timeoutMs: 30000, redact: secrets });
  if (!/\bTABLE\s+DATA\s+public\b/u.test(toc.stdout)) {
    fail('database archive table-of-contents does not contain restorable public table data');
  }
  return { manifest, dumpPath, dumpSha256: actualSha, dumpBytes: dumpInfo.size };
}

async function verifyStorageArtifact(storageManifestPath, objectsRoot) {
  const manifest = JSON.parse(await readFile(storageManifestPath, 'utf8'));
  if (manifest.artifactType !== 'repassa-storage-object-backup') fail('input is not a RePassa storage backup manifest');
  if (manifest.verification?.complete !== true || (manifest.failures || []).length !== 0) {
    fail('storage manifest is incomplete or records failures; it cannot receive a successful backup-set verification');
  }
  const entries = manifest.entries;
  if (!Array.isArray(entries)) fail('storage manifest entries are missing or invalid');
  if (Number(manifest.objectCount) !== entries.length || Number(manifest.listedObjectCount) !== entries.length) {
    fail(`storage manifest count mismatch: objectCount=${manifest.objectCount} listed=${manifest.listedObjectCount} entries=${entries.length}`);
  }
  const seen = new Set();
  let totalBytes = 0;
  for (const entry of entries) {
    const key = assertSafeObjectKey(entry.key);
    if (seen.has(key)) fail(`storage manifest contains duplicate object key: ${key}`);
    seen.add(key);
    if (!entry.sha256 || !Number.isFinite(Number(entry.bytes))) {
      fail(`storage manifest entry lacks checksum or byte count: ${key}`);
    }
    const objectPath = await safeObjectFilePath(objectsRoot, key);
    const info = await stat(objectPath);
    if (!info.isFile()) fail(`storage backup object is not a file: ${key}`);
    if (info.size !== Number(entry.bytes)) {
      fail(`storage object size mismatch for ${key}: manifest ${entry.bytes}, file ${info.size}`);
    }
    const actualSha = await sha256File(objectPath);
    if (actualSha !== entry.sha256) {
      fail(`storage object checksum mismatch for ${key}; refusing to mark the backup set complete`);
    }
    totalBytes += info.size;
  }
  if (Number(manifest.totalBytes) !== totalBytes) {
    fail(`storage manifest totalBytes mismatch: manifest ${manifest.totalBytes}, verified ${totalBytes}`);
  }
  return { manifest, entries, totalBytes };
}

function countMismatches(expectedCounts, actualCounts) {
  const mismatches = [];
  for (const table of APPLICATION_TABLES) {
    const expected = Number(expectedCounts?.[table]);
    const actual = Number(actualCounts?.[table]);
    if (!Number.isFinite(expected) || !Number.isFinite(actual) || expected !== actual) {
      mismatches.push({ table, expected: expectedCounts?.[table], actual: actualCounts?.[table] });
    }
  }
  return mismatches;
}

async function main() {
  assertNoSecretArguments(process.argv.slice(2));
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }
  if (!args['database-manifest']) fail('--database-manifest is required');
  if (!args['storage-manifest']) fail('--storage-manifest is required');
  const databaseRole = args['database-role'];
  if (!['restored', 'source'].includes(databaseRole)) {
    fail('--database-role must be restored or source; use restored whenever possible so verification does not depend on changing production rows');
  }

  const databaseManifestPath = await ensureOutsideGitWorktree(args['database-manifest'], 'database manifest path');
  const storageManifestPath = await ensureOutsideGitWorktree(args['storage-manifest'], 'storage manifest path');
  const out = await ensureOutsideGitWorktree(args.out, 'backup-set verification output directory');
  const envName = args['database-url-env'] || (databaseRole === 'restored' ? 'RESTORE_DATABASE_URL' : 'DATABASE_URL');
  const parsed = parsePostgresUrl(process.env[envName], envName);
  const secrets = [parsed.raw, parsed.password];
  const { tools } = await verifyPostgresTools(args['pg-bin']);
  const sslRootCert = await requireExistingFile(args['ssl-root-cert'], '--ssl-root-cert');
  const env = pgEnvironment(parsed, {}, { sslRootCert });

  const dumpOverride = args.dump ? await ensureOutsideGitWorktree(args.dump, 'database dump path') : undefined;
  const objectsRoot = args['objects-root']
    ? await ensureOutsideGitWorktree(args['objects-root'], 'storage objects root')
    : join(dirname(storageManifestPath), 'objects');

  const artifactErrors = [];
  let databaseArtifact;
  let storageArtifact;
  try {
    databaseArtifact = await verifyDatabaseArtifact(databaseManifestPath, dumpOverride, tools.pgRestore, secrets);
  } catch (error) {
    artifactErrors.push({ artifact: 'database', error: redactSecrets(error?.message ?? String(error), secrets) });
  }
  try {
    storageArtifact = await verifyStorageArtifact(storageManifestPath, objectsRoot);
  } catch (error) {
    artifactErrors.push({ artifact: 'storage', error: redactSecrets(error?.message ?? String(error), secrets) });
  }

  let actualCounts;
  let actualMigrations;
  let snapshotCountMismatches = [];
  let migrationHistoryMatches = false;
  let uploads = [];
  let materialImageKeys = [];
  let missingObjects = [];
  let sizeMismatches = [];
  let mimeMismatches = [];
  let materialKeysMissingUploadRows = [];
  let orphanObjects = [];

  if (artifactErrors.length === 0) {
    actualCounts = await psqlJson(tools.psql, env, applicationCountSql(), secrets);
    actualMigrations = await psqlJson(tools.psql, env, MIGRATION_NAMES_SQL, secrets);
    snapshotCountMismatches = countMismatches(databaseArtifact.manifest.contents.rowCounts, actualCounts);
    migrationHistoryMatches = JSON.stringify(databaseArtifact.manifest.contents.migrationNames) === JSON.stringify(actualMigrations);

    uploads = await psqlJson(tools.psql, env, UPLOADS_SQL, secrets);
    materialImageKeys = await psqlJson(tools.psql, env, MATERIAL_KEYS_SQL, secrets);
    const objects = new Map(storageArtifact.entries.map((entry) => [entry.key, entry]));
    const uploadKeys = new Set(uploads.map((upload) => upload.key));
    for (const upload of uploads) {
      const object = objects.get(upload.key);
      if (!object) {
        missingObjects.push(upload.key);
        continue;
      }
      if (Number(object.bytes) !== Number(upload.sizeBytes)) {
        sizeMismatches.push({ key: upload.key, databaseBytes: upload.sizeBytes, objectBytes: object.bytes });
      }
      if (String(object.contentType).toLowerCase() !== String(upload.contentType).toLowerCase()) {
        mimeMismatches.push({ key: upload.key, databaseContentType: upload.contentType, objectContentType: object.contentType });
      }
    }
    materialKeysMissingUploadRows = materialImageKeys.filter((key) => !uploadKeys.has(key));
    for (const key of materialKeysMissingUploadRows) {
      if (!objects.has(key) && !missingObjects.includes(key)) missingObjects.push(key);
    }
    const referencedKeys = new Set([...uploadKeys, ...materialImageKeys]);
    orphanObjects = [...objects.keys()].filter((key) => !referencedKeys.has(key)).sort();
  }

  const relationshipsOk = artifactErrors.length === 0
    && missingObjects.length === 0
    && sizeMismatches.length === 0
    && mimeMismatches.length === 0
    && materialKeysMissingUploadRows.length === 0;
  const snapshotOk = artifactErrors.length === 0 && snapshotCountMismatches.length === 0 && migrationHistoryMatches;
  const ok = artifactErrors.length === 0 && snapshotOk && relationshipsOk;

  const report = {
    reportVersion: 2,
    artifactType: 'repassa-backup-set-verification',
    verifiedAt: new Date().toISOString(),
    ok,
    databaseRole,
    artifactValidation: {
      databaseManifestComplete: artifactErrors.every((error) => error.artifact !== 'database'),
      databaseArchiveChecksumVerified: Boolean(databaseArtifact),
      databaseArchiveReadableByPgRestore: Boolean(databaseArtifact),
      storageManifestComplete: artifactErrors.every((error) => error.artifact !== 'storage'),
      storageObjectChecksumsVerified: Boolean(storageArtifact),
      errors: artifactErrors,
    },
    snapshotComparison: {
      role: databaseRole,
      preferredRole: 'restored',
      rowCountsMatchDatabaseManifest: snapshotCountMismatches.length === 0 && artifactErrors.length === 0,
      migrationHistoryMatchesDatabaseManifest: migrationHistoryMatches,
      countMismatches: snapshotCountMismatches,
      migrationNames: actualMigrations,
      warning: databaseRole === 'source'
        ? 'source database verification is weaker evidence; prefer a restored snapshot because production rows can change after backup'
        : 'restored snapshot verification preferred and used',
    },
    counts: {
      databaseUploadRows: uploads.length,
      databaseMaterialImageKeys: materialImageKeys.length,
      storageObjects: storageArtifact?.entries.length ?? 0,
      orphanObjects: orphanObjects.length,
    },
    missingObjects,
    materialKeysMissingUploadRows,
    sizeMismatches,
    mimeMismatches,
    orphanObjects,
    interpretation: {
      orphanObjects: 'warnings only: objects may have been created after the database snapshot or be incomplete upload residue',
      missingObjects: 'fatal: database rows reference objects that cannot be recovered',
      nonAtomicExports: 'database and storage exports remain separate snapshots; write-freeze discipline is still required',
    },
    security: {
      readOnlyDatabaseQueries: true,
      credentialsIncluded: false,
      inheritedPgEnvironmentScrubbed: true,
      tlsMode: env.PGSSLMODE,
    },
  };
  const reportPath = join(out, `repassa-backup-set-verification-${utcStamp()}.json`);
  await writeJsonAtomic(reportPath, report);

  console.log(`report=${reportPath}`);
  console.log(`databaseRole=${databaseRole} uploadRows=${uploads.length} materialImageKeys=${materialImageKeys.length} storageObjects=${report.counts.storageObjects} orphans=${orphanObjects.length}`);
  if (!ok) {
    const diagnostic = artifactErrors[0]?.error
      || (snapshotCountMismatches.length ? 'database snapshot row counts do not match the backup manifest' : '')
      || (!migrationHistoryMatches ? 'database migration history does not match the backup manifest' : '')
      || (missingObjects.length ? 'missing database-referenced storage object' : '')
      || (sizeMismatches.length ? 'storage object size mismatch' : '')
      || (mimeMismatches.length ? 'storage object MIME mismatch' : '')
      || (materialKeysMissingUploadRows.length ? 'material image key missing upload row' : '')
      || 'see report';
    fail(`backup-set verification failed: ${diagnostic}; inspect the report. The backup set must not be declared complete.`);
  }
  console.log('Backup-set verification passed. Store the verified database and Storage artifacts together in encrypted owner-controlled storage.');
}

main().catch((error) => {
  console.error(redactSecrets(error?.message ?? String(error)));
  process.exitCode = 1;
});
