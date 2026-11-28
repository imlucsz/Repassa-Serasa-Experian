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
  encodeStorageKey,
  ensureOutsideGitWorktree,
  fail,
  isLoopbackHost,
  parseArgs,
  redactSecrets,
  retryAsync,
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
  --concurrency N              Parallel uploads, 1-4 (default 2)
  --help                       Show this help

The target bucket must be empty and private. Remote targets require typing RESTAURAR interactively.
This script uploads restored bytes but never deletes or overwrites existing objects.`;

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

async function confirmRemoteTarget(supabaseUrl) {
  let hostname;
  try {
    hostname = new URL(supabaseUrl).hostname;
  } catch {
    fail('replacement Supabase URL is invalid');
  }
  if (isLoopbackHost(hostname)) return;
  if (!process.stdin.isTTY) fail('Remote storage restore requires an interactive terminal; refusing non-interactive remote restore');
  console.log('Remote replacement Storage target detected. No project hostname or credential will be printed.');
  const answer = await prompt('Type RESTAURAR to confirm this EMPTY replacement bucket: ');
  if (answer !== 'RESTAURAR') fail('remote storage restore was not confirmed; aborted before any upload');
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
  const concurrency = positiveInt(args.concurrency, 2, 1, 4, '--concurrency');
  const secrets = [serviceRoleKey];
  await confirmRemoteTarget(supabaseUrl);

  const headers = { authorization: `Bearer ${serviceRoleKey}`, apikey: serviceRoleKey };
  const bucketInfo = await assertPrivateBucket(supabaseUrl, bucket, headers);
  async function listTargetObjects() {
    const response = await fetch(`${supabaseUrl}/storage/v1/object/list/${encodeURIComponent(bucket)}`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ prefix: '', limit: 1000, offset: 0, sortBy: { column: 'name', order: 'asc' } }),
    });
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
    const localPath = join(objectsRoot, ...key.split('/'));
    const info = await stat(localPath);
    if (!info.isFile() || info.size !== Number(entry.bytes)) {
      throw new Error(`local object missing or size mismatch before upload: expected ${entry.bytes}, got ${info.size}`);
    }
    const localSha = await sha256File(localPath);
    if (localSha !== entry.sha256) throw new Error('local object checksum mismatch before upload');
    const body = await readFile(localPath);
    await retryAsync(`restore ${key}`, 4, async () => {
      const upload = await fetch(`${supabaseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeStorageKey(key)}`, {
        method: 'POST',
        headers: {
          ...headers,
          'content-type': entry.contentType || 'application/octet-stream',
          'x-upsert': 'false',
        },
        body,
      });
      if (!upload.ok) throw new Error(`upload HTTP ${upload.status}`);
      const readback = await fetch(`${supabaseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeStorageKey(key)}`, {
        method: 'GET',
        headers,
      });
      if (!readback.ok) throw new Error(`readback HTTP ${readback.status}`);
      const restored = Buffer.from(await readback.arrayBuffer());
      if (restored.length !== Number(entry.bytes)) {
        throw new Error(`readback size mismatch: expected ${entry.bytes}, got ${restored.length}`);
      }
      const { createHash } = await import('node:crypto');
      const restoredSha = createHash('sha256').update(restored).digest('hex');
      if (restoredSha !== entry.sha256) throw new Error('readback sha256 mismatch after restore');
    });
    return { key, bytes: entry.bytes, sha256: entry.sha256, contentType: entry.contentType, verified: true };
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
    reportVersion: 1,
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
      noOverwriteMode: 'x-upsert=false',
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
