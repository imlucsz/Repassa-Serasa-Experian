#!/usr/bin/env node
/**
 * Cross-check a restored RePassa database against a private Storage backup manifest.
 * Fails when any database-referenced object is missing, has mismatched size/MIME,
 * or when material image keys lose their upload-record relationship.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  assertNoSecretArguments,
  ensureOutsideGitWorktree,
  fail,
  parseArgs,
  parsePostgresUrl,
  pgEnvironment,
  psqlJson,
  redactSecrets,
  utcStamp,
  verifyPostgresTools,
  writeJsonAtomic,
} from './lib/backup-utils.mjs';

const USAGE = `Usage:
  node backend/scripts/backup/verify-backup-set.mjs --storage-manifest <manifest.json> --out <report-dir> [options]

Options:
  --database-url-env NAME   Environment variable containing the recovered database URL (default RESTORE_DATABASE_URL)
  --pg-bin DIR              Directory containing psql when not on PATH
  --help                    Show this help

This check is read-only. Orphaned storage objects are reported as warnings; missing or mismatched
referenced objects are fatal because a material image could not be served after recovery.`;

const UPLOADS_SQL = `SELECT coalesce(jsonb_agg(jsonb_build_object(
  'key', key,
  'contentType', content_type,
  'sizeBytes', size_bytes,
  'consumed', consumed_at IS NOT NULL
) ORDER BY key), '[]'::jsonb)::text FROM public.uploads`;

const MATERIAL_KEYS_SQL = `SELECT coalesce(jsonb_agg(image_key ORDER BY image_key), '[]'::jsonb)::text
FROM (SELECT DISTINCT image_key FROM public.materials WHERE image_key IS NOT NULL) material_keys`;

async function main() {
  assertNoSecretArguments(process.argv.slice(2));
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }
  if (!args['storage-manifest']) fail('--storage-manifest is required');
  const manifestPath = await ensureOutsideGitWorktree(args['storage-manifest'], 'storage manifest path');
  const out = await ensureOutsideGitWorktree(args.out, 'backup-set verification output directory');
  const envName = args['database-url-env'] || 'RESTORE_DATABASE_URL';
  const parsed = parsePostgresUrl(process.env[envName], envName);
  const secrets = [parsed.raw, parsed.password];
  const { tools } = await verifyPostgresTools(args['pg-bin']);
  const env = pgEnvironment(parsed);
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (manifest.artifactType !== 'repassa-storage-object-backup') fail('input is not a RePassa storage backup manifest');

  const uploads = await psqlJson(tools.psql, env, UPLOADS_SQL, secrets);
  const materialImageKeys = await psqlJson(tools.psql, env, MATERIAL_KEYS_SQL, secrets);
  const objects = new Map((manifest.entries || []).map((entry) => [entry.key, entry]));
  const uploadKeys = new Set(uploads.map((upload) => upload.key));
  const missingObjects = [];
  const sizeMismatches = [];
  const mimeMismatches = [];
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
  const materialKeysMissingUploadRows = materialImageKeys.filter((key) => !uploadKeys.has(key));
  for (const key of materialKeysMissingUploadRows) {
    if (!objects.has(key) && !missingObjects.includes(key)) missingObjects.push(key);
  }
  const referencedKeys = new Set([...uploadKeys, ...materialImageKeys]);
  const orphanObjects = [...objects.keys()].filter((key) => !referencedKeys.has(key)).sort();
  const ok = missingObjects.length === 0 && sizeMismatches.length === 0 && mimeMismatches.length === 0 && materialKeysMissingUploadRows.length === 0;

  const report = {
    reportVersion: 1,
    artifactType: 'repassa-backup-set-verification',
    verifiedAt: new Date().toISOString(),
    ok,
    counts: {
      databaseUploadRows: uploads.length,
      databaseMaterialImageKeys: materialImageKeys.length,
      storageObjects: objects.size,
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
    },
  };
  const reportPath = join(out, `repassa-backup-set-verification-${utcStamp()}.json`);
  await writeJsonAtomic(reportPath, report);

  console.log(`report=${reportPath}`);
  console.log(`uploadRows=${uploads.length} materialImageKeys=${materialImageKeys.length} storageObjects=${objects.size} orphans=${orphanObjects.length}`);
  if (!ok) {
    fail('database-to-storage relationship verification failed; inspect the report before recovery');
  }
  console.log('Database-to-storage relationship verification passed.');
}

main().catch((error) => {
  console.error(redactSecrets(error?.message ?? String(error)));
  process.exitCode = 1;
});
