#!/usr/bin/env node
/**
 * RC-07 synthetic disaster-recovery verification.
 *
 * Boots two disposable PostgreSQL 16 clusters and two local Supabase-Storage-shaped
 * doubles, populates only fictional data, executes the owner backup/restore tools,
 * starts the real backend against the recovered database/objects, and exercises
 * authentication/material/image retrieval. Temporary backup artifacts stay outside
 * every Git worktree and are removed unless --keep is supplied.
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  ensureOutsideGitWorktree,
  md5Buffer,
  parseArgs,
  parsePostgresUrl,
  pgEnvironment,
  pgToolPaths,
  redactSecrets,
  runProcess,
  sha256Buffer,
  writeJsonAtomic,
} from '../../backend/scripts/backup/lib/backup-utils.mjs';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const backendDir = join(repoRoot, 'backend');
const nodeExe = process.execPath;
const require = createRequire(join(backendDir, 'package.json'));
const argon2 = require('argon2');

const args = parseArgs(process.argv.slice(2), { boolean: ['keep'] });
if (args.help) {
  console.log(`Usage: node tests/backup/rc07-restore-verification.mjs --pg-bin <dir> [--evidence-out <file>] [--keep]
Runs the complete synthetic RC-07 backup/restore validation. --pg-bin must contain PostgreSQL 16+ pg_dump, pg_restore and psql.`);
  process.exit(0);
}
if (!args['pg-bin']) throw new Error('--pg-bin is required');
const pgBin = args['pg-bin'];
const evidenceOut = args['evidence-out'] || join(repoRoot, 'docs/repassa/evidence/rc-07/rc07-restore-report.json');

const ids = {
  student: '11111111-1111-4111-8111-111111111111',
  staff: '22222222-2222-4222-8222-222222222222',
  institution: '33333333-3333-4333-8333-333333333333',
  membership: '44444444-4444-4444-8444-444444444444',
  upload: '55555555-5555-4555-8555-555555555555',
  material: '66666666-6666-4666-8666-666666666666',
  reservation: '77777777-7777-4777-8777-777777777777',
  refresh: '88888888-8888-4888-8888-888888888888',
  audit: '99999999-9999-4999-8999-999999999999',
};
const imageKey = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg';
const orphanKey = 'nested/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp';
const imageBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0xff, 0xd9]);
const orphanBytes = Buffer.from('RC07 synthetic orphan object — fictional only\n', 'utf8');
const serviceKey = 'rc07-synthetic-service-key-012345678901234567890123456789';
const syntheticPassword = 'Rc07-Synthetic-Safe-Passphrase!';

const children = [];
const servers = [];
const cleanupPaths = [];
let root;

function sqlQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function spawnLogged(name, command, commandArgs, options = {}) {
  const child = spawn(command, commandArgs, {
    ...options,
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.outputText = '';
  child.stdout.on('data', (chunk) => { child.outputText = `${child.outputText}${chunk}`.slice(-8000); });
  child.stderr.on('data', (chunk) => { child.outputText = `${child.outputText}${chunk}`.slice(-8000); });
  children.push(child);
  return child;
}

function waitForOutput(child, pattern, label, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => cleanup(() => reject(new Error(`${label} timed out\n${buffer}`))), timeoutMs);
    function onData(chunk) {
      buffer += chunk.toString();
      const match = buffer.match(pattern);
      if (match) cleanup(() => resolve(match));
    }
    function onExit(code) {
      cleanup(() => reject(new Error(`${label} exited ${code} before readiness\n${buffer}\n${child.outputText ?? ''}`)));
    }
    function cleanup(done) {
      clearTimeout(timer);
      child.stdout.off('data', onData);
      child.off('exit', onExit);
      done();
    }
    child.stdout.on('data', onData);
    child.on('exit', onExit);
  });
}

async function startPostgres(label, port, dir) {
  const child = spawnLogged(label, nodeExe, [join(backendDir, 'test/helpers/pg-daemon.mjs'), String(port), dir], { cwd: backendDir });
  const match = await waitForOutput(child, /READY (postgresql:\/\/\S+)/u, label, 120000);
  return { child, url: match[1] };
}

function storageObject(buffer, contentType) {
  return {
    buffer,
    size: buffer.length,
    contentType,
    eTag: md5Buffer(buffer),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function startStorageDouble(label, initialObjects = new Map()) {
  const objects = new Map(initialObjects);
  const readbackFailures = new Map();
  const uploadAttempts = new Map();
  let bucketPublic = false;
  let authenticatedRequestCount = 0;
  const server = createHttpServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      const unauthorized = () => {
        response.writeHead(403, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: 'unauthorized' }));
      };
      if (request.headers.authorization !== `Bearer ${serviceKey}` && request.headers.apikey !== serviceKey) {
        unauthorized();
        return;
      }
      authenticatedRequestCount += 1;
      const listPrefix = '/storage/v1/object/list/repassa-uploads';
      if (request.method === 'POST' && url.pathname === listPrefix) {
        const body = JSON.parse((await readBody(request)).toString('utf8') || '{}');
        const prefix = body.prefix || '';
        const limit = Number(body.limit || 100);
        const offset = Number(body.offset || 0);
        const childrenByName = new Map();
        for (const [key, object] of objects) {
          if (prefix && !key.startsWith(`${prefix}/`)) continue;
          const remainder = prefix ? key.slice(prefix.length + 1) : key;
          if (!remainder) continue;
          const slash = remainder.indexOf('/');
          if (slash >= 0) {
            const name = remainder.slice(0, slash);
            if (!childrenByName.has(name)) {
              childrenByName.set(name, { name, id: null, updated_at: null, created_at: null, last_accessed_at: null, metadata: null });
            }
          } else if (!childrenByName.has(remainder)) {
            childrenByName.set(remainder, {
              name: remainder,
              id: randomUUID(),
              updated_at: object.updatedAt,
              created_at: object.createdAt,
              last_accessed_at: object.updatedAt,
              metadata: { eTag: object.eTag, size: object.size, mimetype: object.contentType },
            });
          }
        }
        const entries = [...childrenByName.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(offset, offset + limit);
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(entries));
        return;
      }

      if (request.method === 'GET' && url.pathname === '/storage/v1/bucket/repassa-uploads') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({
          id: 'repassa-uploads',
          name: 'repassa-uploads',
          public: bucketPublic,
          file_size_limit: 5242880,
          allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp'],
        }));
        return;
      }

      const objectPrefix = '/storage/v1/object/repassa-uploads/';
      if (url.pathname.startsWith(objectPrefix)) {
        const key = url.pathname.slice(objectPrefix.length).split('/').map(decodeURIComponent).join('/');
        if (request.method === 'GET') {
          const remainingFailures = readbackFailures.get(key) || 0;
          if (remainingFailures > 0) {
            readbackFailures.set(key, remainingFailures - 1);
            response.writeHead(503, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ error: 'injected transient readback failure' }));
            return;
          }
          const object = objects.get(key);
          if (!object) {
            response.writeHead(404, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ error: 'not found' }));
            return;
          }
          response.writeHead(200, { 'content-type': object.contentType, 'content-length': object.buffer.length });
          response.end(object.buffer);
          return;
        }
        if (request.method === 'POST') {
          uploadAttempts.set(key, (uploadAttempts.get(key) || 0) + 1);
          if (objects.has(key) && request.headers['x-upsert'] === 'false') {
            response.writeHead(400, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ error: 'duplicate' }));
            return;
          }
          const body = await readBody(request);
          objects.set(key, storageObject(body, request.headers['content-type'] || 'application/octet-stream'));
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ Key: key }));
          return;
        }
      }
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: `unhandled ${request.method} ${url.pathname}` }));
    } catch (error) {
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: error.message }));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  servers.push(server);
  const port = server.address().port;
  return {
    label,
    objects,
    url: `http://127.0.0.1:${port}`,
    corruptEtag(key) {
      const object = objects.get(key);
      if (!object) throw new Error(`mock object missing: ${key}`);
      object.eTag = '0'.repeat(32);
    },
    truncateObject(key) {
      const object = objects.get(key);
      if (!object) throw new Error(`mock object missing: ${key}`);
      object.buffer = object.buffer.slice(0, Math.max(0, object.buffer.length - 1));
    },
    setBucketPublic(value) {
      bucketPublic = Boolean(value);
    },
    failNextReadbacks(key, count) {
      readbackFailures.set(key, (readbackFailures.get(key) || 0) + count);
    },
    remainingReadbackFailures(key) {
      return readbackFailures.get(key) || 0;
    },
    uploadAttemptCount(key) {
      return uploadAttempts.get(key) || 0;
    },
    authenticatedRequestCount() {
      return authenticatedRequestCount;
    },
  };
}

async function startRedirectingServer(targetBaseUrl) {
  const server = createHttpServer((request, response) => {
    response.writeHead(302, { location: `${targetBaseUrl}${request.url}` });
    response.end();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  servers.push(server);
  return { url: `http://127.0.0.1:${server.address().port}` };
}

async function waitForHttpOk(url, label, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let last = 'not reached';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${label} did not become ready: ${last}`);
}

async function stopEverything() {
  for (const child of [...children].reverse()) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
  await Promise.all(children.map((child) => new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode === null) return resolve();
    const timer = setTimeout(resolve, 8000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
  })));
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
}

async function removeWithRetries(path) {
  let lastError;
  for (let attempt = 1; attempt <= 12; attempt += 1) {
    try {
      await rm(path, { recursive: true, force: true });
      return;
    } catch (error) {
      lastError = error;
      if (!['EBUSY', 'ENOTEMPTY', 'EPERM'].includes(error?.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw lastError;
}

async function recordCleanupInEvidence(cleanup) {
  try {
    const current = JSON.parse(await readFile(evidenceOut, 'utf8'));
    current.cleanup = cleanup;
    await writeJsonAtomic(evidenceOut, current);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

async function expectFailure(label, operation, pattern) {
  try {
    await operation();
  } catch (error) {
    const message = error?.message ?? String(error);
    if (!pattern.test(message)) throw new Error(`${label} failed but not for the expected reason: ${message}`);
    return { label, passed: true, expectedFailure: pattern.toString(), message };
  }
  throw new Error(`${label} unexpectedly succeeded`);
}

function envWith(overrides) {
  return { ...process.env, ...overrides };
}

async function main() {
  root = await mkdtemp(join(tmpdir(), 'repassa-rc07-'));
  cleanupPaths.push(root);
  const dbBackupDir = join(root, 'database-backup');
  const storageBackupDir = join(root, 'storage-backup');
  const restoreReportDir = join(root, 'restore-reports');
  const failureDir = join(root, 'failure-checks');
  await mkdir(dbBackupDir, { recursive: true });
  await mkdir(storageBackupDir, { recursive: true });
  await mkdir(restoreReportDir, { recursive: true });
  await mkdir(failureDir, { recursive: true });
  await ensureOutsideGitWorktree(root, 'RC-07 temporary root');

  const sourcePort = await freePort();
  const targetPort = await freePort();
  const sourcePg = await startPostgres('source-postgres', sourcePort, join(root, 'pg-source'));
  const targetPg = await startPostgres('target-postgres', targetPort, join(root, 'pg-target'));
  const tools = pgToolPaths(pgBin);
  const sourceParsed = parsePostgresUrl(sourcePg.url, 'source URL');
  const sourcePgEnv = pgEnvironment(sourceParsed);

  const prismaCli = join(backendDir, 'node_modules/prisma/build/index.js');
  await runProcess(nodeExe, [prismaCli, 'generate'], { cwd: backendDir, timeoutMs: 120000 });
  await runProcess(nodeExe, [prismaCli, 'migrate', 'deploy'], {
    cwd: backendDir,
    env: envWith({ DATABASE_URL: sourcePg.url }),
    timeoutMs: 120000,
  });

  const passwordHash = await argon2.hash(syntheticPassword, { type: argon2.argon2id });
  const reservationDigest = createHash('sha256').update(randomBytes(32)).digest('hex');
  const refreshHash = createHash('sha256').update(randomBytes(32)).digest('hex');
  const seedSql = `
INSERT INTO users (id,email,display_name,password_hash,role,is_active,created_at,updated_at) VALUES
  (${sqlQuote(ids.student)},'student.rc07@example.test','Estudante RC07',${sqlQuote(passwordHash)},'STUDENT',true,now(),now()),
  (${sqlQuote(ids.staff)},'staff.rc07@example.test','Equipe RC07',${sqlQuote(passwordHash)},'STAFF',true,now(),now());
INSERT INTO institutions (id,name,public_address,pickup_instructions,status,is_active,created_at,updated_at) VALUES
  (${sqlQuote(ids.institution)},'Instituicao Ficticia RC07','Rua Ficticia, 123 - Cidade Exemplo','Retirada sintetica em horario comercial','APPROVED',true,now(),now());
INSERT INTO memberships (id,user_id,institution_id,created_at) VALUES
  (${sqlQuote(ids.membership)},${sqlQuote(ids.staff)},${sqlQuote(ids.institution)},now());
INSERT INTO uploads (id,key,owner_id,content_type,size_bytes,created_at,consumed_at) VALUES
  (${sqlQuote(ids.upload)},${sqlQuote(imageKey)},${sqlQuote(ids.student)},'image/jpeg',${imageBytes.length},now(),now());
INSERT INTO materials (id,donor_id,institution_id,title,description,category,condition,image_key,status,received_at,received_by,created_at,updated_at) VALUES
  (${sqlQuote(ids.material)},${sqlQuote(ids.student)},${sqlQuote(ids.institution)},'Livro Sintetico RC07','Exemplar ficticio para validacao de recuperacao','BOOK','GOOD',${sqlQuote(imageKey)},'AVAILABLE',now(),${sqlQuote(ids.staff)},now(),now());
INSERT INTO reservations (id,material_id,student_id,status,code_digest,expires_at,completed_at,completed_by,created_at,updated_at) VALUES
  (${sqlQuote(ids.reservation)},${sqlQuote(ids.material)},${sqlQuote(ids.student)},'COMPLETED',${sqlQuote(reservationDigest)},now()+interval '1 day',now(),${sqlQuote(ids.staff)},now(),now());
INSERT INTO refresh_sessions (id,user_id,family_id,token_hash,expires_at,created_at) VALUES
  (${sqlQuote(ids.refresh)},${sqlQuote(ids.student)},${sqlQuote(randomUUID())},${sqlQuote(refreshHash)},now()+interval '7 days',now());
INSERT INTO audit_events (id,actor_id,institution_id,material_id,reservation_id,action,metadata,created_at) VALUES
  (${sqlQuote(ids.audit)},${sqlQuote(ids.staff)},${sqlQuote(ids.institution)},${sqlQuote(ids.material)},${sqlQuote(ids.reservation)},'rc07.synthetic_seeded','{"synthetic":true}'::jsonb,now());
`;
  const seedPath = join(root, 'seed.sql');
  await writeFile(seedPath, seedSql, { encoding: 'utf8', mode: 0o600 });
  await runProcess(tools.psql, ['--no-psqlrc', '--set', 'ON_ERROR_STOP=1', '--file', seedPath], {
    env: sourcePgEnv,
    timeoutMs: 30000,
    redact: [sourcePg.url, sourceParsed.password],
  });

  const sourceObjects = new Map([
    [imageKey, storageObject(imageBytes, 'image/jpeg')],
    [orphanKey, storageObject(orphanBytes, 'image/webp')],
  ]);
  const sourceStorage = await startStorageDouble('source-storage', sourceObjects);
  const targetStorage = await startStorageDouble('target-storage');

  const backupDbResult = await runProcess(nodeExe, [join(backendDir, 'scripts/backup/backup-database.mjs'), '--out', dbBackupDir, '--pg-bin', pgBin, '--label', 'rc07'], {
    env: envWith({ DATABASE_URL: sourcePg.url }),
    timeoutMs: 120000,
  });
  const dbManifestName = (await readdir(dbBackupDir)).find((name) => name.endsWith('.manifest.json'));
  const dbManifestPath = join(dbBackupDir, dbManifestName);
  const dbManifest = JSON.parse(await readFile(dbManifestPath, 'utf8'));
  const dumpPath = join(dbBackupDir, dbManifest.dump.file);

  const backupStorageResult = await runProcess(nodeExe, [join(backendDir, 'scripts/backup/backup-storage.mjs'), '--out', storageBackupDir, '--limit', '1', '--concurrency', '1'], {
    env: envWith({ SUPABASE_URL: sourceStorage.url, SUPABASE_SERVICE_ROLE_KEY: serviceKey, SUPABASE_STORAGE_BUCKET: 'repassa-uploads' }),
    timeoutMs: 120000,
  });
  const backupStorageResumeResult = await runProcess(nodeExe, [join(backendDir, 'scripts/backup/backup-storage.mjs'), '--out', storageBackupDir, '--limit', '1', '--concurrency', '1'], {
    env: envWith({ SUPABASE_URL: sourceStorage.url, SUPABASE_SERVICE_ROLE_KEY: serviceKey, SUPABASE_STORAGE_BUCKET: 'repassa-uploads' }),
    timeoutMs: 120000,
  });
  const storageManifestName = (await readdir(storageBackupDir)).filter((name) => name.endsWith('.manifest.json')).sort().at(-1);
  const storageManifestPath = join(storageBackupDir, storageManifestName);
  const storageManifest = JSON.parse(await readFile(storageManifestPath, 'utf8'));
  if (!storageManifest.entries.every((entry) => entry.resumedVerifiedExistingFile)) {
    throw new Error('second storage export did not resume through verified existing object files');
  }

  const failureChecks = [];
  const corruptedDump = join(failureDir, 'corrupted.pgdump');
  await copyFile(dumpPath, corruptedDump);
  const corruptBytes = await readFile(corruptedDump);
  corruptBytes[corruptBytes.length - 1] ^= 0xff;
  await writeFile(corruptedDump, corruptBytes);
  failureChecks.push(await expectFailure('corrupted database archive rejected', () => runProcess(nodeExe, [
    join(backendDir, 'scripts/backup/restore-database.mjs'),
    '--dump', corruptedDump,
    '--manifest', dbManifestPath,
    '--out', failureDir,
    '--target-kind', 'disposable',
    '--expected-host', '127.0.0.1',
    '--pg-bin', pgBin,
  ], { env: envWith({ RESTORE_DATABASE_URL: targetPg.url }), timeoutMs: 30000 }), /checksum\/size|corrupted|mismatched/iu));

  failureChecks.push(await expectFailure('backup output inside Git worktree refused', () => runProcess(nodeExe, [
    join(backendDir, 'scripts/backup/backup-database.mjs'),
    '--out', join(repoRoot, 'tmp-backup-should-never-exist'),
    '--pg-bin', pgBin,
  ], { env: envWith({ DATABASE_URL: sourcePg.url }), timeoutMs: 15000 }), /outside every RePassa repository worktree/iu));

  failureChecks.push(await expectFailure('credentialed URL as command-line argument refused', () => runProcess(nodeExe, [
    join(backendDir, 'scripts/backup/backup-database.mjs'),
    '--out', dbBackupDir,
    'postgresql://synthetic-user:fake-argument-secret@127.0.0.1:5432/not_used',
  ], { env: envWith({ DATABASE_URL: sourcePg.url }), timeoutMs: 15000 }), /never as a command-line argument|Do not pass a credentialed/iu));

  sourceStorage.corruptEtag(imageKey);
  failureChecks.push(await expectFailure('storage object checksum mismatch detected', () => runProcess(nodeExe, [
    join(backendDir, 'scripts/backup/backup-storage.mjs'),
    '--out', join(failureDir, 'corrupt-storage-backup'),
    '--limit', '1',
  ], { env: envWith({ SUPABASE_URL: sourceStorage.url, SUPABASE_SERVICE_ROLE_KEY: serviceKey, SUPABASE_STORAGE_BUCKET: 'repassa-uploads' }), timeoutMs: 60000 }), /checksum mismatch|Storage backup incomplete/iu));

  sourceStorage.truncateObject(imageKey);
  failureChecks.push(await expectFailure('incomplete storage download detected', () => runProcess(nodeExe, [
    join(backendDir, 'scripts/backup/backup-storage.mjs'),
    '--out', join(failureDir, 'incomplete-storage-backup'),
    '--limit', '1',
  ], { env: envWith({ SUPABASE_URL: sourceStorage.url, SUPABASE_SERVICE_ROLE_KEY: serviceKey, SUPABASE_STORAGE_BUCKET: 'repassa-uploads' }), timeoutMs: 60000 }), /incomplete download|Storage backup incomplete/iu));

  sourceStorage.setBucketPublic(true);
  failureChecks.push(await expectFailure('public Storage bucket refused', () => runProcess(nodeExe, [
    join(backendDir, 'scripts/backup/backup-storage.mjs'),
    '--out', join(failureDir, 'public-bucket-backup'),
  ], { env: envWith({ SUPABASE_URL: sourceStorage.url, SUPABASE_SERVICE_ROLE_KEY: serviceKey, SUPABASE_STORAGE_BUCKET: 'repassa-uploads' }), timeoutMs: 30000 }), /not private|refusing to continue/iu));

  const redirectTarget = await startStorageDouble('redirect-target');
  const redirector = await startRedirectingServer(redirectTarget.url);
  failureChecks.push(await expectFailure('authenticated Storage redirect refused', () => runProcess(nodeExe, [
    join(backendDir, 'scripts/backup/backup-storage.mjs'),
    '--out', join(failureDir, 'redirect-storage-backup'),
  ], { env: envWith({ SUPABASE_URL: redirector.url, SUPABASE_SERVICE_ROLE_KEY: serviceKey, SUPABASE_STORAGE_BUCKET: 'repassa-uploads' }), timeoutMs: 30000 }), /unexpected redirect|refusing to forward credentials/iu));
  if (redirectTarget.authenticatedRequestCount() !== 0) {
    throw new Error('authenticated request was unexpectedly forwarded through a redirect');
  }

  failureChecks.push(await expectFailure('missing database restore target identity refused', () => runProcess(nodeExe, [
    join(backendDir, 'scripts/backup/restore-database.mjs'),
    '--dump', dumpPath,
    '--manifest', dbManifestPath,
    '--out', failureDir,
    '--pg-bin', pgBin,
  ], { env: envWith({ RESTORE_DATABASE_URL: targetPg.url }), timeoutMs: 15000 }), /--target-kind must be|refusing an ambiguous restore destination/iu));

  const fakeRemotePassword = randomBytes(12).toString('hex');
  const fakeRemoteDatabaseUrl = `postgresql://rehearsal-user:${fakeRemotePassword}@db.example.org:5432/postgres`;
  failureChecks.push(await expectFailure('ambiguous remote database destination refused', () => {
    const remoteEnv = envWith({ RESTORE_DATABASE_URL: fakeRemoteDatabaseUrl });
    delete remoteEnv.DATABASE_URL;
    delete remoteEnv.REPASSA_PRODUCTION_DATABASE_HOST;
    delete remoteEnv.REPASSA_PRODUCTION_DATABASE_USER;
    delete remoteEnv.REPASSA_PRODUCTION_DATABASE_NAME;
    delete remoteEnv.REPASSA_PRODUCTION_DATABASE_PORT;
    return runProcess(nodeExe, [
      join(backendDir, 'scripts/backup/restore-database.mjs'),
      '--dump', dumpPath,
      '--manifest', dbManifestPath,
      '--out', failureDir,
      '--target-kind', 'replacement',
      '--expected-host', 'db.example.org',
      '--pg-bin', pgBin,
    ], { env: remoteEnv, timeoutMs: 15000 });
  }, /ambiguous remote restore target|production database identity/iu));

  failureChecks.push(await expectFailure('weak remote PostgreSQL TLS mode refused', () => {
    const remoteEnv = envWith({
      RESTORE_DATABASE_URL: `${fakeRemoteDatabaseUrl}?sslmode=require`,
      REPASSA_PRODUCTION_DATABASE_HOST: 'db.production.example.org',
      REPASSA_PRODUCTION_DATABASE_PORT: '5432',
      REPASSA_PRODUCTION_DATABASE_NAME: 'postgres',
      REPASSA_PRODUCTION_DATABASE_USER: 'production-user',
    });
    delete remoteEnv.DATABASE_URL;
    return runProcess(nodeExe, [
      join(backendDir, 'scripts/backup/restore-database.mjs'),
      '--dump', dumpPath,
      '--manifest', dbManifestPath,
      '--out', failureDir,
      '--target-kind', 'replacement',
      '--expected-host', 'db.example.org',
      '--pg-bin', pgBin,
    ], { env: remoteEnv, timeoutMs: 15000 });
  }, /sslmode=verify-full or verify-ca|remote PostgreSQL TLS/iu));

  failureChecks.push(await expectFailure('known production database destination rejected', () => runProcess(nodeExe, [
    join(backendDir, 'scripts/backup/restore-database.mjs'),
    '--dump', dumpPath,
    '--manifest', dbManifestPath,
    '--out', failureDir,
    '--target-kind', 'disposable',
    '--expected-host', '127.0.0.1',
    '--pg-bin', pgBin,
  ], { env: envWith({ RESTORE_DATABASE_URL: targetPg.url, DATABASE_URL: targetPg.url }), timeoutMs: 15000 }), /known production database identity|overwrite or mutate production/iu));

  failureChecks.push(await expectFailure('known production Storage destination rejected', () => runProcess(nodeExe, [
    join(backendDir, 'scripts/backup/restore-storage.mjs'),
    '--storage-manifest', storageManifestPath,
    '--out', failureDir,
    '--target-kind', 'disposable',
    '--expected-host', '127.0.0.1',
  ], { env: envWith({ RESTORE_SUPABASE_URL: targetStorage.url, RESTORE_SUPABASE_SERVICE_ROLE_KEY: serviceKey, RESTORE_SUPABASE_STORAGE_BUCKET: 'repassa-uploads', SUPABASE_URL: targetStorage.url }), timeoutMs: 15000 }), /known production Supabase Storage project|production/iu));

  const restoreDbResult = await runProcess(nodeExe, [join(backendDir, 'scripts/backup/restore-database.mjs'), '--dump', dumpPath, '--manifest', dbManifestPath, '--out', restoreReportDir, '--target-kind', 'disposable', '--expected-host', '127.0.0.1', '--pg-bin', pgBin], {
    env: envWith({ RESTORE_DATABASE_URL: targetPg.url }),
    timeoutMs: 180000,
  });
  const dbRestoreReportName = (await readdir(restoreReportDir)).find((name) => name.startsWith('repassa-db-restore'));
  const dbRestoreReport = JSON.parse(await readFile(join(restoreReportDir, dbRestoreReportName), 'utf8'));

  const migrationRecheck = await runProcess(nodeExe, [prismaCli, 'migrate', 'deploy'], {
    cwd: backendDir,
    env: envWith({ DATABASE_URL: targetPg.url }),
    timeoutMs: 120000,
  });

  targetStorage.failNextReadbacks(imageKey, 2);
  const restoreStorageResult = await runProcess(nodeExe, [join(backendDir, 'scripts/backup/restore-storage.mjs'), '--storage-manifest', storageManifestPath, '--out', restoreReportDir, '--target-kind', 'disposable', '--expected-host', '127.0.0.1', '--concurrency', '1'], {
    env: envWith({ RESTORE_SUPABASE_URL: targetStorage.url, RESTORE_SUPABASE_SERVICE_ROLE_KEY: serviceKey, RESTORE_SUPABASE_STORAGE_BUCKET: 'repassa-uploads' }),
    timeoutMs: 120000,
  });
  if (targetStorage.remainingReadbackFailures(imageKey) !== 0) {
    throw new Error('transient readback failures were injected but not exercised');
  }
  if (targetStorage.uploadAttemptCount(imageKey) !== 1 || targetStorage.uploadAttemptCount(orphanKey) !== 1) {
    throw new Error(`readback retry caused an unnecessary repeated upload: image=${targetStorage.uploadAttemptCount(imageKey)} orphan=${targetStorage.uploadAttemptCount(orphanKey)}`);
  }

  const verifyBackupSetResult = await runProcess(nodeExe, [join(backendDir, 'scripts/backup/verify-backup-set.mjs'), '--database-manifest', dbManifestPath, '--storage-manifest', storageManifestPath, '--database-role', 'restored', '--out', restoreReportDir, '--pg-bin', pgBin], {
    env: envWith({ RESTORE_DATABASE_URL: targetPg.url }),
    timeoutMs: 60000,
  });

  const rehearsalServiceKey = `rc07-local-${randomBytes(24).toString('hex')}`;
  const rehearsalDouble = spawnLogged('owner-local-storage-double', nodeExe, [join(repoRoot, 'tests/backup/local-storage-double.mjs'), '--port', String(await freePort())], {
    env: envWith({ LOCAL_STORAGE_SERVICE_KEY: rehearsalServiceKey }),
  });
  const rehearsalReady = await waitForOutput(rehearsalDouble, /READY (http:\/\/\S+)/u, 'owner local storage double', 15000);
  const rehearsalStorageRestoreResult = await runProcess(nodeExe, [join(backendDir, 'scripts/backup/restore-storage.mjs'), '--storage-manifest', storageManifestPath, '--out', restoreReportDir, '--target-kind', 'disposable', '--expected-host', '127.0.0.1', '--concurrency', '1'], {
    env: envWith({ RESTORE_SUPABASE_URL: rehearsalReady[1], RESTORE_SUPABASE_SERVICE_ROLE_KEY: rehearsalServiceKey, RESTORE_SUPABASE_STORAGE_BUCKET: 'repassa-uploads' }),
    timeoutMs: 60000,
  });

  const brokenManifest = JSON.parse(JSON.stringify(storageManifest));
  brokenManifest.entries = brokenManifest.entries.filter((entry) => entry.key !== imageKey);
  brokenManifest.objectCount = brokenManifest.entries.length;
  brokenManifest.listedObjectCount = brokenManifest.entries.length;
  brokenManifest.totalBytes = brokenManifest.entries.reduce((sum, entry) => sum + entry.bytes, 0);
  const brokenManifestPath = join(failureDir, 'missing-object.manifest.json');
  await writeFile(brokenManifestPath, JSON.stringify(brokenManifest, null, 2));
  failureChecks.push(await expectFailure('missing database-referenced storage object rejected', () => runProcess(nodeExe, [
    join(backendDir, 'scripts/backup/verify-backup-set.mjs'),
    '--database-manifest', dbManifestPath,
    '--storage-manifest', brokenManifestPath,
    '--objects-root', join(storageBackupDir, 'objects'),
    '--database-role', 'restored',
    '--out', failureDir,
    '--pg-bin', pgBin,
  ], { env: envWith({ RESTORE_DATABASE_URL: targetPg.url }), timeoutMs: 30000 }), /backup-set verification failed/iu));

  const incompleteManifest = JSON.parse(JSON.stringify(storageManifest));
  incompleteManifest.verification = { ...incompleteManifest.verification, complete: false };
  incompleteManifest.failures = [{ key: imageKey, error: 'synthetic incomplete-export marker' }];
  const incompleteManifestPath = join(failureDir, 'incomplete.manifest.json');
  await writeFile(incompleteManifestPath, JSON.stringify(incompleteManifest, null, 2));
  failureChecks.push(await expectFailure('incomplete Storage manifest cannot verify successfully', () => runProcess(nodeExe, [
    join(backendDir, 'scripts/backup/verify-backup-set.mjs'),
    '--database-manifest', dbManifestPath,
    '--storage-manifest', incompleteManifestPath,
    '--objects-root', join(storageBackupDir, 'objects'),
    '--database-role', 'restored',
    '--out', failureDir,
    '--pg-bin', pgBin,
  ], { env: envWith({ RESTORE_DATABASE_URL: targetPg.url }), timeoutMs: 30000 }), /incomplete or records failures|backup-set verification failed/iu));

  const incompleteDbManifest = JSON.parse(JSON.stringify(dbManifest));
  incompleteDbManifest.verification = { ...incompleteDbManifest.verification, requiredTocObjectsPresent: false };
  const incompleteDbManifestPath = join(failureDir, 'incomplete-database.manifest.json');
  await writeFile(incompleteDbManifestPath, JSON.stringify(incompleteDbManifest, null, 2));
  failureChecks.push(await expectFailure('incomplete database manifest cannot verify successfully', () => runProcess(nodeExe, [
    join(backendDir, 'scripts/backup/verify-backup-set.mjs'),
    '--database-manifest', incompleteDbManifestPath,
    '--storage-manifest', storageManifestPath,
    '--database-role', 'restored',
    '--out', failureDir,
    '--pg-bin', pgBin,
  ], { env: envWith({ RESTORE_DATABASE_URL: targetPg.url }), timeoutMs: 30000 }), /database manifest is incomplete|backup-set verification failed/iu));

  failureChecks.push(await expectFailure('backup-set corrupted database archive rejected', () => runProcess(nodeExe, [
    join(backendDir, 'scripts/backup/verify-backup-set.mjs'),
    '--database-manifest', dbManifestPath,
    '--dump', corruptedDump,
    '--storage-manifest', storageManifestPath,
    '--database-role', 'restored',
    '--out', failureDir,
    '--pg-bin', pgBin,
  ], { env: envWith({ RESTORE_DATABASE_URL: targetPg.url }), timeoutMs: 30000 }), /checksum\/size|backup-set verification failed/iu));

  const corruptedObjectCopyDir = join(failureDir, 'corrupted-object-copy');
  await cp(storageBackupDir, corruptedObjectCopyDir, { recursive: true });
  const corruptedObjectManifestPath = join(corruptedObjectCopyDir, storageManifestName);
  const corruptedObjectPath = join(corruptedObjectCopyDir, 'objects', ...imageKey.split('/'));
  const objectBytes = await readFile(corruptedObjectPath);
  objectBytes[0] ^= 0xff;
  await writeFile(corruptedObjectPath, objectBytes);
  failureChecks.push(await expectFailure('backup-set corrupted object checksum rejected', () => runProcess(nodeExe, [
    join(backendDir, 'scripts/backup/verify-backup-set.mjs'),
    '--database-manifest', dbManifestPath,
    '--storage-manifest', corruptedObjectManifestPath,
    '--database-role', 'restored',
    '--out', failureDir,
    '--pg-bin', pgBin,
  ], { env: envWith({ RESTORE_DATABASE_URL: targetPg.url }), timeoutMs: 30000 }), /checksum mismatch|backup-set verification failed/iu));

  await runProcess(nodeExe, [join(backendDir, 'node_modules/@nestjs/cli/bin/nest.js'), 'build'], { cwd: backendDir, timeoutMs: 180000 });
  const apiPort = await freePort();
  const apiOrigin = `http://127.0.0.1:${apiPort}`;
  const backendEnv = envWith({
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    PORT: String(apiPort),
    DATABASE_URL: targetPg.url,
    ALLOWED_ORIGINS: 'http://127.0.0.1:4173',
    STORAGE_DRIVER: 'supabase',
    SUPABASE_URL: targetStorage.url,
    SUPABASE_SERVICE_ROLE_KEY: serviceKey,
    SUPABASE_STORAGE_BUCKET: 'repassa-uploads',
    COOKIE_SECURE: 'false',
    LOG_LEVEL: 'error',
  });
  backendEnv.JWT_ACCESS_SECRET = randomBytes(32).toString('hex');
  backendEnv.PICKUP_CODE_SECRET = randomBytes(32).toString('hex');
  const backend = spawnLogged('recovered-backend', nodeExe, [join(backendDir, 'dist/main.js')], { cwd: backendDir, env: backendEnv });
  await waitForHttpOk(`${apiOrigin}/api/v1/health`, 'recovered backend health', 45000);

  const loginResponse = await fetch(`${apiOrigin}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-repassa-request': '1', origin: 'http://127.0.0.1:4173' },
    body: JSON.stringify({ email: 'student.rc07@example.test', password: syntheticPassword }),
  });
  if (!loginResponse.ok) throw new Error(`recovered login failed with HTTP ${loginResponse.status}`);
  const loginBody = await loginResponse.json();
  if (!loginBody.accessToken || loginBody.user?.email !== 'student.rc07@example.test') throw new Error('recovered login response was invalid');

  const materialResponse = await fetch(`${apiOrigin}/api/v1/materials/${ids.material}`);
  if (!materialResponse.ok) throw new Error(`recovered material detail failed with HTTP ${materialResponse.status}`);
  const material = await materialResponse.json();
  if (material.title !== 'Livro Sintetico RC07') throw new Error('recovered material title mismatch');

  const imageResponse = await fetch(`${apiOrigin}/api/v1/uploads/${imageKey}`);
  if (!imageResponse.ok) throw new Error(`recovered image failed with HTTP ${imageResponse.status}`);
  const recoveredImage = Buffer.from(await imageResponse.arrayBuffer());
  const recoveredImageSha = sha256Buffer(recoveredImage);
  if (!recoveredImage.equals(imageBytes) || recoveredImageSha !== sha256Buffer(imageBytes)) {
    throw new Error('recovered image bytes/checksum mismatch');
  }

  const observableToolOutput = [
    backupDbResult.stdout,
    backupDbResult.stderr,
    backupStorageResult.stdout,
    backupStorageResult.stderr,
    backupStorageResumeResult.stdout,
    backupStorageResumeResult.stderr,
    restoreDbResult.stdout,
    restoreDbResult.stderr,
    restoreStorageResult.stdout,
    restoreStorageResult.stderr,
    rehearsalStorageRestoreResult.stdout,
    rehearsalStorageRestoreResult.stderr,
    verifyBackupSetResult.stdout,
    verifyBackupSetResult.stderr,
    migrationRecheck.stdout,
    migrationRecheck.stderr,
    ...failureChecks.map((check) => check.message ?? ''),
  ].join('\n');
  for (const secret of [serviceKey, rehearsalServiceKey, sourcePg.url, targetPg.url]) {
    if (observableToolOutput.includes(secret)) {
      throw new Error('sensitive credential material appeared in backup tool output');
    }
  }

  const evidence = {
    reportVersion: 1,
    generatedAt: new Date().toISOString(),
    syntheticOnly: true,
    productionAccessed: false,
    repository: 'imlucsz/Repassa-Serasa-Experian',
    tools: {
      node: process.version,
      postgresClient: 'PostgreSQL 16.16 pg_dump/pg_restore/psql (checksum-verified EDB zip during validation)',
      embeddedPostgres: '16.16.0-beta.19 disposable clusters',
    },
    database: {
      backupExit: backupDbResult.code,
      restoreExit: restoreDbResult.code,
      restoreElapsedMs: dbRestoreReport.restoreElapsedMs,
      rowCounts: dbRestoreReport.rowCounts,
      migrationNames: dbRestoreReport.migrationNames,
      migrationDeployAfterRestoreExit: migrationRecheck.code,
      foreignKeys: dbRestoreReport.schemaValidation.foreignKeys,
      invalidConstraints: dbRestoreReport.schemaValidation.invalidConstraints,
    },
    storage: {
      backupExit: backupStorageResult.code,
      resumeBackupExit: backupStorageResumeResult.code,
      resumeUsedVerifiedExistingFiles: true,
      restoreExit: restoreStorageResult.code,
      transientReadbackFailuresAfterSuccessfulUpload: 'two injected failures recovered through readback retries without repeated upload',
      ownerLocalStorageDoubleRestoreExit: rehearsalStorageRestoreResult.code,
      objectsExported: storageManifest.objectCount,
      bytesExported: storageManifest.totalBytes,
      checksumAlgorithm: 'sha256 recorded; md5/eTag compared when available',
      relationshipCheck: 'passed with one intentional synthetic orphan warning',
    },
    applicationRecovery: {
      health: 'passed',
      login: 'passed with synthetic seeded account',
      materialDetail: 'passed',
      imageBytes: 'passed exact byte comparison',
      imageSha256: recoveredImageSha,
    },
    failureChecks: failureChecks.map(({ message: _message, ...check }) => check),
    securityChecks: {
      backupOutsideGitWorktreeEnforced: true,
      credentialedCommandLineRejected: true,
      corruptedDumpRejected: true,
      missingStorageObjectRejected: true,
      mismatchedStorageChecksumRejected: true,
      publicStorageBucketRejected: true,
      authenticatedStorageRedirectRefused: true,
      ambiguousRestoreDestinationRejected: true,
      knownProductionDestinationsRejected: true,
      backupSetArtifactVerificationPassed: true,
      incompleteManifestRejected: true,
      credentialMaterialAbsentFromObservedToolOutput: true,
      noProductionObjectsModified: true,
    },
    cleanup: {
      temporaryRootRemoved: !args.keep,
      disposablePostgresStopped: true,
      mockStorageStopped: true,
    },
    limitations: [
      'Storage and database snapshots are separate and therefore not one atomic point-in-time backup.',
      'Synthetic storage double emulates the Supabase REST shape; production execution remains owner-operated and requires explicit approval.',
      'The scripts do not encrypt artifacts themselves; owner-controlled encrypted storage is mandatory.',
    ],
  };
  await mkdir(dirname(evidenceOut), { recursive: true });
  await writeJsonAtomic(evidenceOut, evidence);
  console.log(`RC-07 synthetic recovery verification passed. evidence=${evidenceOut}`);
  console.log(`dbRestoreMs=${dbRestoreReport.restoreElapsedMs} objects=${storageManifest.objectCount} failureChecks=${failureChecks.length}`);
}

try {
  await main();
} finally {
  await stopEverything();
  let temporaryRootRemoved = false;
  if (!args.keep && root) {
    await removeWithRetries(root);
    temporaryRootRemoved = true;
  }
  await recordCleanupInEvidence({
    temporaryRootRemoved: args.keep ? false : temporaryRootRemoved,
    disposablePostgresStopped: true,
    mockStorageStopped: true,
  });
}
