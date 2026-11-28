#!/usr/bin/env node
/**
 * Owner-operated private Supabase Storage export for RePassa.
 *
 * Uses the service-role key only through environment variables, keeps the bucket
 * private, downloads objects read-only, verifies sizes/checksums and writes a
 * non-secret manifest. Designed for the small, bounded RePassa image bucket.
 */
import { mkdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  assertNoSecretArguments,
  assertPrivateBucket,
  assertSafeObjectKey,
  assertSafeSupabaseTarget,
  contentTypeFromMetadata,
  encodeStorageKey,
  ensureOutsideGitWorktree,
  ensurePrivateOutputDir,
  fail,
  fetchNoRedirect,
  md5Buffer,
  md5File,
  normalizeEtag,
  safeObjectFilePath,
  parseArgs,
  redactSecrets,
  retryAsync,
  sha256Buffer,
  sha256File,
  sizeFromMetadata,
  utcStamp,
  writeBufferAtomic,
  writeJsonAtomic,
} from './lib/backup-utils.mjs';

const USAGE = `Usage:
  node backend/scripts/backup/backup-storage.mjs --out <outside-repo-dir> [options]

Options:
  --supabase-url-env NAME        Environment variable containing SUPABASE_URL (default SUPABASE_URL)
  --service-role-key-env NAME    Environment variable containing the service key (default SUPABASE_SERVICE_ROLE_KEY)
  --bucket-env NAME              Environment variable containing the bucket (default SUPABASE_STORAGE_BUCKET)
  --bucket NAME                  Bucket name override only if the env var is unset (default repassa-uploads)
  --limit N                      List page size, 1-1000 (default 100)
  --concurrency N                Parallel downloads, 1-4 (default 2)
  --help                         Show this help

Never pass the service-role key as an argument. The export directory must be outside every Git worktree.`;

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

async function main() {
  assertNoSecretArguments(process.argv.slice(2));
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }
  const out = await ensurePrivateOutputDir(await ensureOutsideGitWorktree(args.out, 'storage backup output directory'));
  const urlEnv = args['supabase-url-env'] || 'SUPABASE_URL';
  const keyEnv = args['service-role-key-env'] || 'SUPABASE_SERVICE_ROLE_KEY';
  const bucketEnv = args['bucket-env'] || 'SUPABASE_STORAGE_BUCKET';
  const supabaseUrl = requiredEnv(urlEnv, 'project URL').replace(/\/+$/u, '');
  const serviceRoleKey = requiredEnv(keyEnv, 'server-only service-role key');
  if (serviceRoleKey.length < 32) fail(`${keyEnv} must be at least 32 characters`);
  const bucket = process.env[bucketEnv] || args.bucket || 'repassa-uploads';
  assertSafeSupabaseTarget(supabaseUrl, bucket);
  const limit = positiveInt(args.limit, 100, 1, 1000, '--limit');
  const concurrency = positiveInt(args.concurrency, 2, 1, 4, '--concurrency');
  const secrets = [serviceRoleKey];

  const headers = {
    authorization: `Bearer ${serviceRoleKey}`,
    apikey: serviceRoleKey,
    'content-type': 'application/json',
  };
  await assertPrivateBucket(supabaseUrl, bucket, headers);

  async function listPage(prefix, offset) {
    const response = await retryAsync('storage list', 4, async () => {
      const res = await fetchNoRedirect(`${supabaseUrl}/storage/v1/object/list/${encodeURIComponent(bucket)}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          prefix,
          limit,
          offset,
          sortBy: { column: 'name', order: 'asc' },
        }),
      }, 'authenticated Storage list');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res;
    });
    const body = await response.json();
    if (!Array.isArray(body)) throw new Error('storage list response was not an array');
    return body;
  }

  async function listRecursive(prefix = '') {
    const files = [];
    const folders = [];
    for (let offset = 0; ; offset += limit) {
      const page = await listPage(prefix, offset);
      for (const item of page) {
        const name = String(item?.name ?? '');
        if (!name) continue;
        const fullKey = prefix ? `${prefix}/${name}` : name;
        if (item.id == null && item.metadata == null) {
          folders.push(fullKey);
        } else if (item.id != null && item.metadata != null) {
          files.push({ key: fullKey, item });
        } else {
          throw new Error(`incomplete storage inventory entry for ${JSON.stringify(fullKey)}`);
        }
      }
      if (page.length < limit) break;
    }
    for (const folder of folders) {
      files.push(...await listRecursive(folder));
    }
    return files;
  }

  const rawFiles = await listRecursive('');
  const byKey = new Map();
  for (const file of rawFiles) {
    assertSafeObjectKey(file.key);
    byKey.set(file.key, file);
  }
  const files = [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));

  async function existingValidCopy(file, path, metadataSize, etag) {
    try {
      const info = await stat(path);
      if (!info.isFile() || (metadataSize !== undefined && info.size !== metadataSize)) return false;
      if (!etag || !/^[0-9a-f]{32}$/iu.test(etag)) return false;
      const md5 = await md5File(path);
      return md5 === etag.toLowerCase();
    } catch {
      return false;
    }
  }

  async function downloadOne(file) {
    const key = file.key;
    const metadata = file.item.metadata || {};
    const metadataSize = sizeFromMetadata(metadata);
    const etag = normalizeEtag(metadata.eTag)?.toLowerCase();
    const objectPath = await safeObjectFilePath(join(out, 'objects'), key);
    await mkdir(dirname(objectPath), { recursive: true, mode: 0o700 });

    if (await existingValidCopy(file, objectPath, metadataSize, etag)) {
      return {
        key,
        bytes: metadataSize ?? (await stat(objectPath)).size,
        sha256: await sha256File(objectPath),
        md5: etag,
        eTag: etag,
        etagMatchesMd5: true,
        contentType: contentTypeFromMetadata(metadata),
        resumedVerifiedExistingFile: true,
        updatedAt: file.item.updated_at ?? null,
        createdAt: file.item.created_at ?? null,
      };
    }

    return retryAsync(`download ${key}`, 4, async () => {
      const response = await fetchNoRedirect(`${supabaseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeStorageKey(key)}`, {
        method: 'GET',
        headers: { authorization: `Bearer ${serviceRoleKey}`, apikey: serviceRoleKey },
      }, 'authenticated Storage download');
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status}`);
        error.permanent = response.status === 400 || response.status === 404;
        throw error;
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      if (metadataSize !== undefined && buffer.length !== metadataSize) {
        throw new Error(`incomplete download: expected ${metadataSize} bytes, received ${buffer.length}`);
      }
      const md5 = md5Buffer(buffer);
      const sha256 = sha256Buffer(buffer);
      let etagMatchesMd5 = null;
      if (etag && /^[0-9a-f]{32}$/iu.test(etag)) {
        etagMatchesMd5 = md5 === etag;
        if (!etagMatchesMd5) throw new Error(`checksum mismatch: object eTag ${etag} did not match downloaded md5`);
      }
      await writeBufferAtomic(objectPath, buffer);
      const readbackSha = await sha256File(objectPath);
      if (readbackSha !== sha256) throw new Error('checksum mismatch after writing object to disk');
      const responseType = response.headers.get('content-type') || undefined;
      return {
        key,
        bytes: buffer.length,
        sha256,
        md5,
        eTag: etag,
        etagMatchesMd5,
        contentType: contentTypeFromMetadata(metadata, responseType),
        responseContentType: responseType,
        resumedVerifiedExistingFile: false,
        updatedAt: file.item.updated_at ?? null,
        createdAt: file.item.created_at ?? null,
      };
    });
  }

  const entries = [];
  const failures = [];
  let cursor = 0;
  async function worker() {
    while (cursor < files.length) {
      const index = cursor;
      cursor += 1;
      const file = files[index];
      try {
        entries[index] = await downloadOne(file);
      } catch (error) {
        failures.push({ key: file.key, error: redactSecrets(error?.message ?? String(error), secrets) });
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const successful = entries.filter(Boolean);
  const complete = failures.length === 0;
  const stamp = utcStamp();
  const manifest = {
    manifestVersion: 1,
    artifactType: 'repassa-storage-object-backup',
    createdAt: new Date().toISOString(),
    bucket,
    objectCount: successful.length,
    listedObjectCount: files.length,
    totalBytes: successful.reduce((sum, entry) => sum + entry.bytes, 0),
    objectsRoot: 'objects/',
    entries: successful,
    failures,
    verification: {
      complete,
      pagination: `recursive list pages of at most ${limit}`,
      retries: 'up to 4 attempts per list/download with atomic object writes',
      checksumAlgorithm: 'sha256 recorded; md5 compared with simple hexadecimal Supabase eTag when available',
      incompleteOrMismatchedObjects: failures.length,
    },
    security: {
      privateBucketPreserved: true,
      noStoragePolicyChanges: true,
      mayContainProductionImages: true,
      encryptionRequiredAtRest: true,
      repositoryStorageForbidden: true,
      credentialsIncluded: false,
    },
    consistency: {
      databaseAtomicity: 'not atomic with PostgreSQL backup; see BACKUP-RECOVERY.md consistency procedure',
    },
  };
  const manifestPath = join(out, `repassa-storage-${stamp}.manifest.json`);
  await writeJsonAtomic(manifestPath, manifest);
  await writeJsonAtomic(join(out, 'storage-inventory.json'), { generatedAt: manifest.createdAt, entries: successful });

  if (!complete) {
    console.error(`Storage backup incomplete: ${failures.length}/${files.length} objects failed. Manifest records failures; rerun safely after correcting the cause.`);
    process.exitCode = 1;
  } else {
    console.log('Storage backup completed.');
    console.log(`manifest=${manifestPath}`);
    console.log(`objects=${successful.length} bytes=${manifest.totalBytes}`);
    console.log('Encrypt this export outside every Git worktree. It may contain production images.');
  }
}

main().catch((error) => {
  console.error(redactSecrets(error?.message ?? String(error)));
  process.exitCode = 1;
});
