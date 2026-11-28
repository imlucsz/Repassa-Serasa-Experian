#!/usr/bin/env node
/**
 * Restore a verified RePassa Storage export into an EMPTY replacement private bucket.
 * The script never deletes or overwrites objects; x-upsert=false makes existing-key
 * collisions fail instead of silently replacing production data.
 */
import { readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import {
  assertNoSecretArguments,
  assertPrivateBucket,
  assertSafeObjectKey,
  assertSafeSupabaseTarget,
  assertStorageRestoreDestination,
  encodeStorageKey,
  ensureOutsideGitWorktree,
  fail,
  fetchNoRedirect,
  isLoopbackHost,
  parseArgs,
  redactSecrets,
  retryAsync,
  safeObjectFilePath,
  sha256Buffer,
  sha256File,
  utcStamp,
  writeJsonAtomic,
} from './lib/backup-utils.mjs';

const USAGE = `Usage:
  node backend/scripts/backup/restore-storage.mjs --storage-manifest <manifest.json> --out <report-dir> [options]

Options:
  --objects-root DIR           Exported object root (default: objects/ beside the manifest)
  --supabase-url-env NAME      Environment variable containing the replacement project URL (default RESTORE_SUPABASE_URL)
  --service-role-key-env NAME  Environment variable containing the replacement service key (default RESTORE_SUPABASE_SERVICE_ROLE_KEY)
  --bucket-env NAME            Environment variable containing the bucket (default RESTORE_SUPABASE_STORAGE_BUCKET)
  --bucket NAME                Bucket override only if env is unset (default repassa-uploads)
  --target-kind KIND           disposable or replacement (required)
  --expected-host HOST         Non-secret target hostname expected by the operator (required)
  --concurrency N              Parallel uploads, 1-4 (default 2)
  --help                       Show this help

The target bucket must be empty and private. Remote targets require typing a target-specific
RESTAURAR phrase interactively. This script uploads restored bytes but never deletes or
overwrites existing objects. Authenticated requests fail closed on unexpected redirects.`;

function requiredEnv(name, description) {
  const value = process.env[name];
  if (!value) fail(`${name} is required in the environment (${description}); never pass it as a command-line argument`);
  return value;
}

function positiveInt(value, fallback, min, max, name) {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(number) || number < min || number > max) fail(`${name} must be an integer ${min}-${max}`);
  return number;
}

function prompt(query) {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  return new Promise((resolvePromise) => rl.question(query, (answer) => {
    rl.close();
    resolvePromise(answer);
  }));
}

async function confirmRemoteTarget(supabaseUrl, bucket, destination) {
  let url;
  try {
    url = new URL(supabaseUrl);
  } catch {
    fail('replacement Supabase URL is invalid');
  }
  if (isLoopbackHost(url.hostname)) return;
  if (!process.stdin.isTTY) fail('Remote storage restore requires an interactive terminal; refusing non-interactive remote restore');
  const confirmation = `RESTAURAR ${url.host}/${bucket}`;
  console.log(`Remote replacement Storage target: host=${url.host} bucket=${bucket} kind=${destination.kind}`);
  console.log('Credentials are never printed. Compare the non-secret host and bucket with the intended replacement project before confirming.');
  const answer = await prompt(`Type ${confirmation} to confirm this EMPTY replacement bucket: `);
  if (answer !== confirmation) fail('remote storage restore target identity was not confirmed exactly; aborted before any upload');
}

async function main() {
  assertNoSecretArguments(process.argv.slice(2));
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }
  if (!args['storage-manifest']) fail('--storage-manifest is required');
  const manifestPath = await ensureOutsideGitWorktree(args['storage-manifest'], 'storage manifest path');
  const out = await ensureOutsideGitWorktree(args.out, 'storage restore report output directory');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (manifest.artifactType !== 'repassa-storage-object-backup') fail('input is not a RePassa storage backup manifest');
  if (!manifest.verification?.complete || (manifest.failures || []).length !== 0) {
    fail('storage manifest is incomplete or records failures; restore only a complete verified export');
  }
  const objectsRoot = args['objects-root']
    ? await ensureOutsideGitWorktree(args['objects-root'], 'storage objects root')
    : join(dirname(manifestPath), 'objects');

  const urlEnv = args['supabase-url-env'] || 'RESTORE_SUPABASE_URL';
  const keyEnv = args['service-role-key-env'] || 'RESTORE_SUPABASE_SERVICE_ROLE_KEY';
  const bucketEnv = args['bucket-env'] || 'RESTORE_SUPABASE_STORAGE_BUCKET';
  const supabaseUrl = requiredEnv(urlEnv, 'replacement project URL').replace(/\/+$/u, '');
  const serviceRoleKey = requiredEnv(keyEnv, 'replacement service-role key');
  if (serviceRoleKey.length < 32) fail(`${keyEnv} must be at least 32 characters`);
  const bucket = process.env[bucketEnv] || args.bucket || manifest.bucket || 'repassa-uploads';
  assertSafeSupabaseTarget(supabaseUrl, bucket);
  const destination = assertStorageRestoreDestination(supabaseUrl, bucket, {
    targetKind: args['target-kind'],
    expectedHost: args['expected-host'],
  });
  const concurrency = positiveInt(args.concurrency, 2, 1, 4, '--concurrency');
  const secrets = [serviceRoleKey];
  await confirmRemoteTarget(supabaseUrl, bucket, destination);

  const headers = { authorization: `Bearer ${serviceRoleKey}`, apikey: serviceRoleKey };
  const bucketInfo = await assertPrivateBucket(supabaseUrl, bucket, headers);
  async function listTargetObjects() {
    const response = await fetchNoRedirect(`${supabaseUrl}/storage/v1/object/list/${encodeURIComponent(bucket)}`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ prefix: '', limit: 1000, offset: 0, sortBy: { column: 'name', order: 'asc' } }),
    }, 'authenticated Storage target preflight');
    if (!response.ok) throw new Error(`target bucket preflight list failed with HTTP ${response.status}`);
    const body = await response.json();
    return Array.isArray(body) ? body : [];
  }
  const existing = await listTargetObjects();
  if (existing.length !== 0) {
    fail(`target bucket is not empty (${existing.length} top-level entries). Create a fresh replacement bucket; this script never overwrites existing objects.`);
  }

  async function restoreOne(entry) {
    const key = assertSafeObjectKey(entry.key);
    const localPath = await safeObjectFilePath(objectsRoot, key);
    const info = await stat(localPath);
    if (!info.isFile() || info.size !== Number(entry.bytes)) {
      throw new Error(`local object missing or size mismatch before upload: expected ${entry.bytes}, got ${info.size}`);
    }
    const localSha = await sha256File(localPath);
    if (localSha !== entry.sha256) throw new Error('local object checksum mismatch before upload');
    const body = await readFile(localPath);
    const objectUrl = `${supabaseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeStorageKey(key)}`;

    async function verifyExistingObject() {
      // Readback has its own retry budget. A transient read failure after a
      // successful upload must not cause a second blind upload attempt, because
      // x-upsert=false can turn that into a misleading duplicate conflict.
      return retryAsync(`readback ${key}`, 4, async () => {
        const readback = await fetchNoRedirect(objectUrl, {
          method: 'GET',
          headers,
        }, 'authenticated Storage restore readback');
        if (!readback.ok) {
          const error = new Error(`readback HTTP ${readback.status}`);
          error.permanent = [400, 401, 403].includes(readback.status);
          throw error;
        }
        const restoredBytes = Buffer.from(await readback.arrayBuffer());
        if (restoredBytes.length !== Number(entry.bytes)) {
          throw new Error(`readback size mismatch: expected ${entry.bytes}, got ${restoredBytes.length}`);
        }
        if (sha256Buffer(restoredBytes) !== entry.sha256) throw new Error('readback sha256 mismatch after restore');
        return true;
      });
    }

    async function uploadOnce() {
      const upload = await fetchNoRedirect(objectUrl, {
        method: 'POST',
        headers: {
          ...headers,
          'content-type': entry.contentType || 'application/octet-stream',
          'x-upsert': 'false',
        },
        body,
      }, 'authenticated Storage restore upload');
      if (upload.ok) return 'uploaded';
      if ([400, 409].includes(upload.status)) return 'existing';
      const error = new Error(`upload HTTP ${upload.status}`);
      error.permanent = [401, 403].includes(upload.status);
      throw error;
    }

    let uploadOutcome;
    let uploadError;
    try {
      uploadOutcome = await retryAsync(`upload ${key}`, 4, uploadOnce);
    } catch (error) {
      uploadError = error;
    }

    if (uploadError) {
      // Network failure after the server accepted the bytes is ambiguous. Do
      // not overwrite; instead prove that the now-existing object is exactly
      // the backup object before treating the restore step as recoverable.
      try {
        await verifyExistingObject();
      } catch (readbackError) {
        throw new Error(`${uploadError.message}; ambiguous upload outcome could not be verified without overwrite: ${readbackError.message}`);
      }
      return {
        key,
        bytes: entry.bytes,
        sha256: entry.sha256,
        contentType: entry.contentType,
        verified: true,
        uploadOutcome: 'existing-verified-after-ambiguous-upload',
      };
    }

    await verifyExistingObject();
    return {
      key,
      bytes: entry.bytes,
      sha256: entry.sha256,
      contentType: entry.contentType,
      verified: true,
      uploadOutcome: uploadOutcome === 'existing' ? 'existing-object-verified-no-overwrite' : 'uploaded-and-readback-verified',
    };
  }

  const entries = manifest.entries || [];
  const restored = [];
  const failures = [];
  let cursor = 0;
  async function worker() {
    while (cursor < entries.length) {
      const index = cursor;
      cursor += 1;
      try {
        restored[index] = await restoreOne(entries[index]);
      } catch (error) {
        failures.push({ key: entries[index]?.key, error: redactSecrets(error?.message ?? String(error), secrets) });
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const report = {
    reportVersion: 2,
    artifactType: 'repassa-storage-restore-verification',
    restoredAt: new Date().toISOString(),
    bucket,
    objectCount: restored.filter(Boolean).length,
    expectedObjectCount: entries.length,
    totalBytes: restored.filter(Boolean).reduce((sum, entry) => sum + entry.bytes, 0),
    entries: restored.filter(Boolean),
    failures,
    verification: {
      targetWasEmptyBeforeRestore: true,
      targetBucketPrivateVerified: bucketInfo.public === false,
      targetKind: destination.kind,
      targetHostIdentifiedWithoutSecret: destination.targetIdentity,
      noOverwriteMode: 'x-upsert=false',
      uploadAndReadbackRetriedIndependently: true,
      ambiguousUploadOutcomesVerifiedWithoutOverwrite: true,
      authenticatedRedirectsRefused: true,
      readbackSha256Verified: failures.length === 0,
    },
    security: {
      privateBucketRequired: true,
      noStoragePolicyChanges: true,
      credentialsIncluded: false,
    },
  };
  const reportPath = join(out, `repassa-storage-restore-verification-${utcStamp()}.json`);
  await writeJsonAtomic(reportPath, report);
  console.log(`report=${reportPath}`);
  console.log(`objects=${report.objectCount}/${report.expectedObjectCount} bytes=${report.totalBytes}`);
  if (failures.length) fail('storage restore verification failed; inspect the report before using the recovered bucket');
  console.log('Storage restore verification completed.');
}

main().catch((error) => {
  console.error(redactSecrets(error?.message ?? String(error)));
  process.exitCode = 1;
});
