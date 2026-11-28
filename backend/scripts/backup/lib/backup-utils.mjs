import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const APPLICATION_TABLES = [
  'users',
  'institutions',
  'memberships',
  'materials',
  'reservations',
  'refresh_sessions',
  'audit_events',
  'uploads',
  '_prisma_migrations',
];

export function fail(message) {
  throw new Error(message);
}

export function parseArgs(argv, options = {}) {
  const result = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      result.help = true;
      continue;
    }
    if (!arg.startsWith('--')) {
      result._.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const key = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    let value = eq === -1 ? argv[i + 1] : arg.slice(eq + 1);
    if (options.boolean?.includes(key)) {
      result[key] = true;
      if (eq !== -1) fail(`--${key} does not accept a value`);
      continue;
    }
    if (!value || value.startsWith('--')) fail(`--${key} requires a value`);
    if (eq === -1) i += 1;
    result[key] = value;
  }
  return result;
}

export function assertNoSecretArguments(argv) {
  const joined = argv.join(' ');
  if (/postgres(?:ql)?:\/\/[^\s]+:[^\s]+@/iu.test(joined)) {
    fail('Do not pass a credentialed PostgreSQL URL as a command-line argument; use the documented environment variable');
  }
  if (/service_role|eyJ[A-Za-z0-9_-]{10,}\./u.test(joined)) {
    fail('Do not pass Supabase service credentials as command-line arguments; use the documented environment variables');
  }
}

export function redactSecrets(text, secrets = []) {
  let safe = String(text ?? '');
  for (const secret of secrets) {
    if (secret) safe = safe.split(secret).join('[redacted]');
  }
  return safe
    .replace(/(postgres(?:ql)?:\/\/)([^\s/@]+)(?::[^\s/@]*)?@/giu, '$1[redacted]@')
    .replace(/(password=)[^\s&]+/giu, '$1[redacted]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/giu, '$1[redacted]');
}

export function runProcess(file, args, { env = process.env, cwd, timeoutMs = 120000, redact = [] } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(file, args, { env, cwd, shell: false, windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${basenameForError(file)} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(new Error(redactSecrets(`${basenameForError(file)} could not start: ${error.message}`, redact)));
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      const result = { code, signal, stdout, stderr };
      if (code === 0) {
        resolvePromise(result);
      } else {
        const detail = redactSecrets((stderr || stdout || `exit ${code}`).trim(), redact);
        const error = new Error(`${basenameForError(file)} failed (${code ?? signal}): ${detail.slice(-1200)}`);
        error.result = result;
        reject(error);
      }
    });
  });
}

function basenameForError(file) {
  return String(file).split(/[\\/]/u).pop() || String(file);
}

export async function sha256File(path) {
  return hashFile(path, 'sha256');
}

export async function md5File(path) {
  return hashFile(path, 'md5');
}

export async function hashFile(path, algorithm) {
  const { createReadStream } = await import('node:fs');
  const hash = createHash(algorithm);
  await new Promise((resolvePromise, reject) => {
    const stream = createReadStream(path);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', resolvePromise);
  });
  return hash.digest('hex');
}

export function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export function md5Buffer(buffer) {
  return createHash('md5').update(buffer).digest('hex');
}

export async function writeJsonAtomic(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    await rename(tmp, path);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

export async function writeBufferAtomic(path, buffer) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${randomBytes(4).toString('hex')}.part`;
  try {
    await writeFile(tmp, buffer, { mode: 0o600 });
    await rename(tmp, path);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

async function gitContextForPath(path) {
  let current = resolve(path);
  const root = parse(current).root;
  while (true) {
    const gitPath = join(current, '.git');
    try {
      const info = await lstat(gitPath);
      let gitDir;
      if (info.isDirectory()) {
        gitDir = gitPath;
      } else {
        const content = await readFile(gitPath, 'utf8');
        const match = content.match(/^gitdir:\s*(.+)$/mu);
        if (!match) return undefined;
        gitDir = resolve(current, match[1].trim());
      }
      let commonDir = gitDir;
      try {
        const common = (await readFile(join(gitDir, 'commondir'), 'utf8')).trim();
        commonDir = resolve(gitDir, common);
      } catch {
        // A normal repository .git directory is its own common dir.
      }
      return {
        worktreeRoot: current,
        commonDir: await realpath(commonDir),
      };
    } catch {
      // keep walking upward
    }
    if (current === root) return undefined;
    current = dirname(current);
  }
}

async function thisRepositoryContext() {
  return gitContextForPath(dirname(fileURLToPath(import.meta.url)));
}

/**
 * True only when `path` belongs to this RePassa repository or one of its
 * linked worktrees. The host user profile may itself be an unrelated dotfiles
 * repository; that must not make the Windows temp directory unusable.
 */
function normalizeFsIdentity(path) {
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

export async function isInsideGitWorktree(path) {
  const targetContext = await gitContextForPath(path);
  const repositoryContext = await thisRepositoryContext();
  if (!targetContext || !repositoryContext) return false;
  return normalizeFsIdentity(targetContext.commonDir) === normalizeFsIdentity(repositoryContext.commonDir);
}

export async function ensureOutsideGitWorktree(path, label = 'backup output directory') {
  if (!path) fail(`${label} is required`);
  const resolved = isAbsolute(path) ? resolve(path) : resolve(process.cwd(), path);
  if (await isInsideGitWorktree(resolved)) {
    fail(`${label} must be outside every RePassa repository worktree: ${resolved}`);
  }
  return resolved;
}

export async function ensurePrivateOutputDir(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  try { await chmod(path, 0o700); } catch { /* Windows ACLs are managed by the owner profile */ }
  const info = await stat(path);
  if (!info.isDirectory()) fail(`output path is not a directory: ${path}`);
  return path;
}

export function parsePostgresUrl(raw, envName = 'DATABASE_URL') {
  if (!raw) fail(`${envName} is required; provide it through the environment, never as a command-line argument`);
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail(`${envName} is not a valid PostgreSQL URL`);
  }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') {
    fail(`${envName} must use postgres:// or postgresql://`);
  }
  const database = decodeURIComponent(url.pathname.replace(/^\//u, '')) || 'postgres';
  return {
    raw,
    host: url.hostname.replace(/^\[|\]$/gu, ''),
    port: url.port || '5432',
    user: decodeURIComponent(url.username || 'postgres'),
    password: decodeURIComponent(url.password || ''),
    database,
    params: url.searchParams,
  };
}

export function isLoopbackHost(hostname) {
  const host = String(hostname).toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

export function assertSafeSupabaseTarget(rawUrl, bucket) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    fail('Supabase URL is not valid');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) {
    fail('Supabase URL must use https; plain http is allowed only for loopback test doubles');
  }
  if (!/^[a-z0-9][a-z0-9._-]{1,62}$/u.test(bucket)) {
    fail('Supabase bucket name is invalid');
  }
  return { url, bucket };
}

export async function assertPrivateBucket(supabaseUrl, bucket, headers) {
  const response = await retryAsync('bucket privacy preflight', 3, async () => {
    const res = await fetch(`${supabaseUrl}/storage/v1/bucket/${encodeURIComponent(bucket)}`, {
      method: 'GET',
      headers,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  });
  const body = await response.json();
  if (body?.public !== false) {
    fail(`Storage bucket ${JSON.stringify(bucket)} is not private (or its public flag was not returned); refusing to continue`);
  }
  return body;
}

export function pgEnvironment(parsed, extra = {}) {
  const sslMode = parsed.params.get('sslmode') || (isLoopbackHost(parsed.host) ? 'disable' : 'require');
  const env = {
    ...process.env,
    PGHOST: parsed.host,
    PGPORT: parsed.port,
    PGUSER: parsed.user,
    PGDATABASE: parsed.database,
    PGCONNECT_TIMEOUT: parsed.params.get('connect_timeout') || '15',
    PGSSLMODE: sslMode,
    ...extra,
  };
  if (parsed.password) env.PGPASSWORD = parsed.password;
  const rootCert = parsed.params.get('sslrootcert');
  if (rootCert) env.PGSSLROOTCERT = rootCert;
  return env;
}

export function pgToolPaths(pgBinDir) {
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const names = { pgDump: `pg_dump${suffix}`, pgRestore: `pg_restore${suffix}`, psql: `psql${suffix}` };
  if (!pgBinDir) return names;
  return {
    pgDump: join(pgBinDir, names.pgDump),
    pgRestore: join(pgBinDir, names.pgRestore),
    psql: join(pgBinDir, names.psql),
  };
}

export async function verifyPostgresTools(pgBinDir) {
  const tools = pgToolPaths(pgBinDir);
  const versions = {};
  for (const [key, file] of Object.entries(tools)) {
    const result = await runProcess(file, ['--version'], { timeoutMs: 15000 });
    versions[key] = result.stdout.trim();
    const match = result.stdout.match(/\b(\d+)(?:\.\d+)?\b/u);
    if (!match) fail(`${basenameForError(file)} did not report a PostgreSQL version`);
    versions[`${key}Major`] = Number(match[1]);
  }
  if (versions.pgDumpMajor !== versions.pgRestoreMajor) {
    fail('pg_dump and pg_restore major versions differ; use one matched PostgreSQL client toolset');
  }
  if (versions.pgDumpMajor < 16) {
    fail('PostgreSQL client tools must be version 16 or newer for this project');
  }
  return { tools, versions };
}

export function applicationCountSql() {
  const selects = APPLICATION_TABLES.map((table) => (
    `SELECT '${table}' AS table_name, count(*)::bigint AS row_count FROM public."${table}"`
  )).join(' UNION ALL ');
  return `SELECT coalesce(jsonb_object_agg(table_name, row_count), '{}'::jsonb)::text FROM (${selects}) counts`;
}

export const MIGRATION_NAMES_SQL = 'SELECT coalesce(jsonb_agg(migration_name ORDER BY migration_name), \'[]\'::jsonb)::text FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL';
export const SERVER_VERSION_SQL = 'SHOW server_version';

export async function psqlScalar(psql, env, sql, redact = []) {
  const result = await runProcess(psql, [
    '--no-psqlrc',
    '--tuples-only',
    '--no-align',
    '--quiet',
    '--set', 'ON_ERROR_STOP=1',
    '--command', sql,
  ], { env, timeoutMs: 30000, redact });
  return result.stdout.trim();
}

export async function psqlJson(psql, env, sql, redact = []) {
  const output = await psqlScalar(psql, env, sql, redact);
  try {
    return JSON.parse(output);
  } catch (error) {
    throw new Error(`psql did not return valid JSON: ${error.message}`);
  }
}

export async function sleep(ms) {
  await new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

export async function retryAsync(label, attempts, operation) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await operation(attempt);
    } catch (error) {
      lastError = error;
      if (error?.permanent) break;
      if (attempt < attempts) await sleep(250 * 2 ** (attempt - 1));
    }
  }
  throw new Error(`${label} failed after ${attempts} attempts: ${lastError?.message ?? lastError}`);
}

export function encodeStorageKey(key) {
  return key.split('/').map((part) => encodeURIComponent(part)).join('/');
}

export function assertSafeObjectKey(key) {
  if (!key || typeof key !== 'string') fail('storage object key is empty');
  if (key.length > 1024 || key.includes('\\') || key.includes('\0') || key.startsWith('/') || key.endsWith('/')) {
    fail(`unsafe storage object key shape: ${JSON.stringify(key.slice(0, 80))}`);
  }
  const parts = key.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    fail(`unsafe storage object key path: ${JSON.stringify(key.slice(0, 80))}`);
  }
  return key;
}

export function contentTypeFromMetadata(metadata, fallback = 'application/octet-stream') {
  return metadata?.mimetype || metadata?.contentType || fallback;
}

export function sizeFromMetadata(metadata) {
  const value = metadata?.size ?? metadata?.contentLength;
  return Number.isFinite(value) ? Number(value) : undefined;
}

export function normalizeEtag(value) {
  return typeof value === 'string' ? value.replace(/^W?\//u, '').replace(/^"|"$/gu, '') : undefined;
}

export function utcStamp(date = new Date()) {
  // Milliseconds avoid same-second artifact collisions during retries/tests.
  return date.toISOString().replace(/[-:.]/g, '');
}
