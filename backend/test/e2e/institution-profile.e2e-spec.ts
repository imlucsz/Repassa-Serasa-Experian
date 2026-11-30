import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient, type Role } from '@prisma/client';
import sharp from 'sharp';
import { TokenService } from '../../src/auth/token.service';
import { hashPassword } from '../../src/common/crypto/password';
import type { AdminInstitutionDto } from '../../src/admin/admin.mapper';
import type { InstitutionDto } from '../../src/institutions/institution.mapper';
import { startTestApp } from '../helpers/test-app';
import { truncateAll } from '../helpers/test-db';

const publicPath = '/api/v1/institutions';
const adminPath = '/api/v1/admin/institutions';
const profile = {
  name: 'Instituto de Leitura Fictício',
  publicAddress: 'Rua de Exemplo, 22',
  pickupInstructions: 'Retirar na recepção durante o expediente.',
};

describe('Institution profiles (e2e, real Postgres)', () => {
  let app: NestFastifyApplication;
  let baseUrl: string;
  let prisma: PrismaClient;
  let uploadDir: string;
  let passwordHash: string;

  beforeAll(async () => {
    uploadDir = mkdtempSync(join(tmpdir(), 'repassa-profile-'));
    process.env.UPLOAD_DIR = uploadDir;
    ({ app, baseUrl } = await startTestApp());
    prisma = new PrismaClient();
    passwordHash = await hashPassword(randomUUID());
  });

  afterEach(() => truncateAll(prisma));

  afterAll(async () => {
    await prisma?.$disconnect();
    await app?.close();
    await rm(uploadDir, { recursive: true, force: true });
    delete process.env.UPLOAD_DIR;
  });

  async function user(role: Role) {
    const actor = await prisma.user.create({
      data: { displayName: 'Pessoa Teste', email: randomUUID() + '@example.invalid', passwordHash, role },
    });
    const token = await app.get(TokenService).signAccessToken(actor, 900);
    return { id: actor.id, token };
  }

  function req(method: string, path: string, token?: string, body?: object, extra: Record<string, string> = {}) {
    return fetch(baseUrl + path, {
      method,
      headers: {
        connection: 'close',
        'x-repassa-request': '1',
        ...(token && { authorization: 'Bearer ' + token }),
        ...(body && { 'content-type': 'application/json' }),
        ...extra,
      },
      body: body && JSON.stringify(body),
    });
  }

  async function upload(token: string) {
    const png = await sharp({ create: { width: 12, height: 12, channels: 3, background: '#267a62' } })
      .png().toBuffer();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'marca.png');
    const result = await fetch(baseUrl + '/api/v1/uploads', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token },
      body: form,
    });
    expect(result.status).toBe(201);
    return ((await result.json()) as { uploadId: string }).uploadId;
  }

  async function register(token: string, fields = {}): Promise<InstitutionDto> {
    const result = await req('POST', publicPath, token, { ...profile, ...fields });
    expect(result.status).toBe(201);
    return result.json() as Promise<InstitutionDto>;
  }

  it('keeps the logo private on submission; allows only one own attachment; authorizes before returning 304', async () => {
    const submitter = await user('STUDENT');
    const other = await user('STUDENT');
    const admin = await user('ADMIN');
    const logoUploadId = await upload(submitter.token);
    const foreign = await req('POST', publicPath, other.token, { ...profile, logoUploadId });
    expect(foreign.status).toBe(400);
    expect(await foreign.json()).toMatchObject({ fieldErrors: { logoUploadId: expect.any(Array) } });

    const institution = await register(submitter.token, { displayName: '  Instituto Leitura  ', logoUploadId });
    expect(institution.displayName).toBe('Instituto Leitura');
    const logo = institution.logoUrl!;
    expect(logo).toMatch(/^\/api\/v1\/uploads\/[a-z0-9.-]+$/);
    expect(await prisma.upload.findUnique({ where: { id: logoUploadId } })).toMatchObject({ consumedAt: expect.any(Date) });
    const distant = await req('POST', publicPath, submitter.token, { ...profile, name: 'Outra instituição', logoUploadId });
    expect(distant.status).toBe(400);
    expect(await (await req('GET', publicPath)).json()).toMatchObject({ items: [] });
    for (const token of [undefined, other.token]) {
      expect((await req('GET', logo, token)).status).toBe(404);
    }
    for (const token of [submitter.token, admin.token]) {
      const privateRead = await req('GET', logo, token);
      expect(privateRead.status).toBe(200);
      expect(privateRead.headers.get('cache-control')).toBe('no-store');
      expect(privateRead.headers.get('etag')).toBeNull();
    }

    expect((await req('POST', adminPath + '/' + institution.id + '/approve', admin.token)).status).toBe(200);
    expect(await (await req('GET', publicPath)).json()).toMatchObject({ items: [institution] });
    const publicRead = await req('GET', logo);
    expect(publicRead.status).toBe(200);
    expect(publicRead.headers.get('cache-control')).toContain('must-revalidate');
    const tag = publicRead.headers.get('etag');
    expect(tag).toBeTruthy();
    const conditional = { 'if-none-match': tag! };
    const fresh = await req('GET', logo, undefined, undefined, conditional);
    expect(fresh.status).toBe(304);
    expect((await fresh.arrayBuffer()).byteLength).toBe(0);
    expect((await req('POST', adminPath + '/' + institution.id + '/deactivate', admin.token)).status).toBe(200);
    const hidden = await req('GET', logo, undefined, undefined, conditional);
    expect(hidden.status).toBe(404);
    expect(hidden.headers.get('cache-control')).toBe('no-store');
  });

  it('allows only administrators to edit, rejects duplicates, and serializes concurrent profile edits', async () => {
    const admin = await user('ADMIN');
    const member = await user('STAFF');
    const create = (name: string) => prisma.institution.create({
      data: { ...profile, name, status: 'APPROVED' },
    });
    const original = await create(profile.name);
    const duplicate = await create('Nome já cadastrado');
    await prisma.membership.create({ data: { userId: member.id, institutionId: original.id } });
    const path = adminPath + '/' + original.id;
    const expectedUpdatedAt = original.updatedAt.toISOString();
    const valid = { expectedUpdatedAt, name: 'Nome atualizado' };
    expect((await req('PATCH', path, undefined, valid)).status).toBe(401);
    expect((await req('PATCH', path, member.token, valid)).status).toBe(403);
    expect((await req('PATCH', path, admin.token, { expectedUpdatedAt })).status).toBe(400);
    expect((await req('PATCH', path, admin.token, { ...valid, isActive: false })).status).toBe(400);
    expect((await req('PATCH', path, admin.token, { ...valid, displayName: '    ' })).status).toBe(400);
    expect((await req('PATCH', path, admin.token, { ...valid, name: duplicate.name.toUpperCase() })).status).toBe(409);
    const results = await Promise.all([
      req('PATCH', path, admin.token, valid),
      req('PATCH', path, admin.token, { expectedUpdatedAt, name: 'Outro nome válido' }),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 409]);
    const accepted = await results.find(({ ok }) => ok)!.json() as AdminInstitutionDto;
    expect(accepted.updatedAt).not.toBe(expectedUpdatedAt);
    expect(accepted).toMatchObject({ id: original.id, status: 'APPROVED', isActive: true, memberCount: 1 });
    expect((await req('PATCH', path, admin.token, { expectedUpdatedAt: accepted.updatedAt, name: accepted.name })).status).toBe(200);
    const audits = await prisma.auditEvent.findMany({ where: { action: 'admin.institution_edit' } });
    expect(audits).toMatchObject([{ institutionId: original.id, actorId: admin.id, metadata: { changedFields: ['name'] } }]);
  });

  it('replaces and removes branding through admin updates, revoking anonymous access to old URLs', async () => {
    const admin = await user('ADMIN');
    const firstUpload = await upload(admin.token);
    const secondUpload = await upload(admin.token);
    const draft = await register(admin.token, { displayName: 'Leitura', logoUploadId: firstUpload });
    const path = adminPath + '/' + draft.id;
    const approvedResponse = await req('POST', path + '/approve', admin.token);
    expect(approvedResponse.status).toBe(200);
    const approved = await approvedResponse.json() as AdminInstitutionDto;
    const firstRead = await req('GET', approved.logoUrl!);
    const oldTag = firstRead.headers.get('etag');
    expect(oldTag).toBeTruthy();
    const replacedResponse = await req('PATCH', path, admin.token, {
      expectedUpdatedAt: approved.updatedAt, displayName: 'Leitura Aberta', logoUploadId: secondUpload,
    });
    expect(replacedResponse.status).toBe(200);
    const replaced = await replacedResponse.json() as AdminInstitutionDto;
    expect(replaced.logoUrl).not.toBe(approved.logoUrl);
    expect((await req('GET', approved.logoUrl!, undefined, undefined, { 'if-none-match': oldTag! })).status).toBe(404);
    expect((await req('GET', replaced.logoUrl!)).status).toBe(200);
    const removedResponse = await req('PATCH', path, admin.token, {
      expectedUpdatedAt: replaced.updatedAt, logoUploadId: null, displayName: null,
    });
    expect(removedResponse.status).toBe(200);
    expect(await removedResponse.json()).toMatchObject({ logoUrl: null, displayName: null });
    expect((await req('GET', replaced.logoUrl!)).status).toBe(404);
    expect(await prisma.auditEvent.findMany({ where: { action: 'admin.institution_edit' }, select: { metadata: true } }))
      .toEqual([{ metadata: { changedFields: ['displayName', 'logo'] } }, { metadata: { changedFields: ['displayName', 'logo'] } }]);
  });

  it('shares the duplicate check between registration and a concurrent rename', async () => {
    const admin = await user('ADMIN');
    const submitter = await user('STUDENT');
    const original = await prisma.institution.create({
      data: { ...profile, name: 'Instituto nome anterior', status: 'APPROVED' },
    });
    const base = adminPath + '/' + original.id;
    const logoUploadId = await upload(submitter.token);
    const [registration, rename] = await Promise.all([
      req('POST', publicPath, submitter.token, { ...profile, logoUploadId }),
      req('PATCH', base, admin.token, { name: profile.name, expectedUpdatedAt: original.updatedAt.toISOString() }),
    ]);
    expect([registration.status, rename.status].sort()).toEqual(
      registration.ok ? [201, 409] : [200, 409],
    );
    expect(await prisma.institution.count({ where: { name: profile.name, publicAddress: profile.publicAddress } })).toBe(1);
    const uploadRow = await prisma.upload.findUniqueOrThrow({ where: { id: logoUploadId } });
    expect(Boolean(uploadRow.consumedAt)).toBe(registration.ok);
  });
});
