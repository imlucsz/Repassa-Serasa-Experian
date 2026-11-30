import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { preview } from 'vite';

const migration = '20261128120000_material_optimistic_versioning';
const host = '127.0.0.1';
async function unusedPort() {
  const probe = createServer();
  await new Promise((ok, fail) => probe.once('error', fail).listen(0, host, ok));
  const { port } = probe.address();
  await new Promise((ok) => probe.close(ok));
  return port;
}

/** Requires a built backend export. Never accepts an external database or service URL. */
export async function withLab(backendDir, verify) {
  const backend = resolve(backendDir);
  const require = createRequire(join(backend, 'package.json'));
  const { default: EmbeddedPostgres } = await import(pathToFileURL(require.resolve('embedded-postgres')));
  const { PrismaClient } = require('@prisma/client');
  const password = randomBytes(24).toString('hex');
  const dir = await mkdtemp(join(tmpdir(), 'repassa-ux07-run-'));
  const [pgPort, apiPort, webPort] = await Promise.all([unusedPort(), unusedPort(), unusedPort()]);
  const databaseUrl = 'postgresql://postgres:' + password + '@' + host + ':' + pgPort + '/ux07';
  const origin = 'http://' + host + ':' + webPort;
  const apiUrl = 'http://' + host + ':' + apiPort;
  const uploads = join(dir, 'objects');
  const accessKey = randomBytes(32).toString('hex');
  const pickupKey = randomBytes(32).toString('hex');
  const env = { ...process.env, NODE_ENV: 'test', HOST: host, PORT: String(apiPort), DATABASE_URL: databaseUrl,
    JWT_ACCESS_SECRET: accessKey, PICKUP_CODE_SECRET: pickupKey,
    ALLOWED_ORIGINS: origin, LOG_LEVEL: 'silent', SWAGGER_ENABLED: 'false', STORAGE_DRIVER: 'local', UPLOAD_DIR: uploads };
  const pg = new EmbeddedPostgres({ databaseDir: join(dir, 'pg'), port: pgPort, user: 'postgres', password,
    persistent: false, postgresFlags: ['-c', 'listen_addresses=' + host], onLog() {}, onError() {} });
  const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
  let api;
  let web;
  try {
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('ux07');
    const schema = join(dir, 'prisma');
    await cp(join(backend, 'prisma'), schema, { recursive: true, filter: p => !p.endsWith(migration) });
    const migrate = () => execFileSync(process.execPath, [require.resolve('prisma/build/index.js'),
      'migrate', 'deploy', '--schema', join(schema, 'schema.prisma')], { cwd: backend, env, stdio: 'pipe' });
    migrate();
    const passwordHash = await require('argon2').hash(password);
    const people = {};
    for (const [role, name] of [['ADMIN', 'Admin'], ['STAFF', 'Equipe'], ['STUDENT', 'Doador'], ['STUDENT', 'Leitor']]) {
      people[name] = await prisma.user.create({ data: {
        role, email: name.toLowerCase() + '@example.invalid', passwordHash, displayName: name + ' de teste',
      } });
    }
    const institution = await prisma.institution.create({ data: { name: 'Biblioteca de integração',
      publicAddress: 'Alameda de teste, 15', pickupInstructions: 'Recepção de teste', status: 'PENDING', isActive: false } });
    await prisma.membership.create({ data: { userId: people.Equipe.id, institutionId: institution.id } });
    // A private object and a material that references it predate the version migration.
    const photoKey = randomUUID() + '.webp';
    const pixels = Buffer.alloc(180 * 240 * 3);
    for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 7 + Math.floor(i / 540) * 13) % 256;
    const image = await require('sharp')(pixels, { raw: { width: 180, height: 240, channels: 3 } }).webp().toBuffer();
    await mkdir(uploads);
    await writeFile(join(uploads, photoKey), image);
    await prisma.upload.create({ data: { key: photoKey, ownerId: people.Doador.id, contentType: 'image/webp',
      sizeBytes: image.length, consumedAt: new Date() } });
    const materialId = randomUUID();
    await prisma.$executeRaw`INSERT INTO materials (id, donor_id, institution_id, title, description,
      category, condition, image_key, updated_at) VALUES (${materialId}::uuid, ${people.Doador.id}::uuid,
      ${institution.id}::uuid, 'Atlas de leitura', 'Livro usado na jornada de integração.', 'BOOK', 'GOOD', ${photoKey}, NOW())`;
    await cp(join(backend, 'prisma/migrations', migration), join(schema, 'migrations', migration), { recursive: true });
    migrate();
    const material = await prisma.material.findUniqueOrThrow({ where: { id: materialId } });
    assert.equal(material.version, 0);
    assert.equal(material.imageKey, photoKey);
    const [{ server_version: postgres }] = await prisma.$queryRaw`SHOW server_version`;
    console.log('Migrated pre-existing photo on PostgreSQL', postgres);
    api = spawn(process.execPath, [join(backend, 'dist/main.js')], { cwd: backend, env, stdio: 'ignore', windowsHide: true });
    let ready = false;
    for (let i = 0; i < 100 && !ready && api.exitCode === null; i++) {
      ready = await fetch(apiUrl + '/api/v1/institutions').then(r => r.ok, () => false);
      if (!ready) await wait(100);
    }
    assert.ok(ready, 'Disposable API did not start');
    const rules = JSON.parse(await readFile('vercel.json', 'utf8')).headers;
    const headers = rules.find(rule => rule.headers.some(h => h.key === 'X-Frame-Options')).headers;
    web = await preview({ configFile: false, preview: { host, port: webPort, strictPort: true,
      headers: Object.fromEntries(headers.map(h => [h.key, h.value])), proxy: { '/api/v1': apiUrl } } });
    return await verify({ origin, postgres, migration, people, password, institution, materialId,
      imagePath: '/api/v1/uploads/' + photoKey, imageBytes: image.length, prisma });
  } finally {
    if (web) await web.close();
    if (api) api.kill();
    await prisma.$disconnect();
    await pg.stop();
  }
}
