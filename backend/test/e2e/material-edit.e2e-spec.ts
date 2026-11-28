import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient, Role, type MaterialStatus } from '@prisma/client';
import { startTestApp } from '../helpers/test-app';
import { truncateAll } from '../helpers/test-db';
import { hashPassword } from '../../src/common/crypto/password';
import { TokenService } from '../../src/auth/token.service';

const JSON_HEADERS = { 'x-repassa-request': '1', 'content-type': 'application/json' };
const PASSWORD = 'senha-de-teste-123';

interface ManagedMaterial {
  id: string;
  title: string;
  description: string;
  category: string;
  condition: string;
  status: string;
  version: number;
  updatedAt: string;
}

interface AuditMetadata {
  changedFields?: string[];
  before?: Record<string, string>;
  after?: Record<string, string>;
}

describe('OPS-01 staff material editing (e2e, real Postgres)', () => {
  let app: NestFastifyApplication;
  let baseUrl: string;
  let prisma: PrismaClient;
  let tokenService: TokenService;
  let passwordHash = '';
  const identityByEmail = new Map<string, { id: string; role: string; passwordHash: string }>();

  beforeAll(async () => {
    const running = await startTestApp();
    app = running.app;
    baseUrl = running.baseUrl;
    prisma = new PrismaClient();
    tokenService = app.get(TokenService);
    passwordHash = await hashPassword(PASSWORD);
  });

  afterEach(async () => {
    identityByEmail.clear();
    await truncateAll(prisma);
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await app.close();
  });

  function req(
    method: string,
    path: string,
    init?: { headers?: Record<string, string>; body?: string },
  ): Promise<Response> {
    const headers: Record<string, string> = { connection: 'close', ...init?.headers };
    if (!init?.body) delete headers['content-type'];
    return fetch(`${baseUrl}${path}`, { method, ...init, headers });
  }

  const auth = (token: string) => ({ ...JSON_HEADERS, authorization: `Bearer ${token}` });
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

  async function createUser(email: string, role: Role): Promise<{ id: string }> {
    const user = await prisma.user.create({
      data: { email, displayName: 'Pessoa Teste', passwordHash, role },
      select: { id: true },
    });
    identityByEmail.set(email, { id: user.id, role, passwordHash });
    return user;
  }

  function accessTokenFor(email: string): Promise<string> {
    const identity = identityByEmail.get(email);
    if (!identity) throw new Error(`unknown test user ${email}`);
    return tokenService.signAccessToken(identity, 900);
  }

  async function seedInstitution(name = 'Instituto OPS (fictício)') {
    return prisma.institution.create({
      data: {
        name,
        publicAddress: 'Av. OPS, 100 — fictício',
        pickupInstructions: 'Balcão principal',
        status: 'APPROVED',
        isActive: true,
      },
    });
  }

  async function seedStaffMembership() {
    const staff = await createUser('staff@example.com', 'STAFF');
    const inst = await seedInstitution();
    await prisma.membership.create({ data: { userId: staff.id, institutionId: inst.id } });
    const token = await accessTokenFor('staff@example.com');
    return { staff, inst, token };
  }

  async function seedMaterial(
    donorId: string,
    institutionId: string,
    status: MaterialStatus = 'PENDING_RECEIPT',
  ) {
    return prisma.material.create({
      data: {
        donorId,
        institutionId,
        title: 'Apostila de Física',
        description: 'Material didático em bom estado.',
        category: 'BOOK',
        condition: 'GOOD',
        status,
        ...(status !== 'PENDING_RECEIPT' ? { receivedAt: new Date() } : {}),
      },
    });
  }

  function patchMaterial(
    token: string,
    institutionId: string,
    materialId: string,
    body: Record<string, unknown>,
  ) {
    return req('PATCH', `/api/v1/institutions/${institutionId}/materials/${materialId}`, {
      headers: auth(token),
      body: JSON.stringify(body),
    });
  }

  it('lets member staff correct editable metadata atomically with version and audit', async () => {
    const donor = await createUser('donor@example.com', 'STUDENT');
    const { staff, inst, token } = await seedStaffMembership();
    const material = await seedMaterial(donor.id, inst.id);

    const res = await patchMaterial(token, inst.id, material.id, {
      title: '  Apostila de Física Moderna  ',
      description: 'Material didático revisado durante o recebimento.',
      category: 'NOTEBOOK',
      condition: 'LIKE_NEW',
      expectedVersion: material.version,
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as ManagedMaterial;
    expect(body.title).toBe('Apostila de Física Moderna');
    expect(body.description).toBe('Material didático revisado durante o recebimento.');
    expect(body.category).toBe('NOTEBOOK');
    expect(body.condition).toBe('LIKE_NEW');
    expect(body.status).toBe('PENDING_RECEIPT');
    expect(body.version).toBe(material.version + 1);

    const row = await prisma.material.findUniqueOrThrow({ where: { id: material.id } });
    expect(row.version).toBe(material.version + 1);
    expect(row.donorId).toBe(donor.id);
    expect(row.institutionId).toBe(inst.id);
    expect(row.status).toBe('PENDING_RECEIPT');

    const audits = await prisma.auditEvent.findMany({
      where: { materialId: material.id, action: 'material.edit' },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0].actorId).toBe(staff.id);
    expect(audits[0].institutionId).toBe(inst.id);
    const metadata = audits[0].metadata as AuditMetadata;
    expect(metadata.changedFields?.sort()).toEqual(['category', 'condition', 'description', 'title']);
    expect(metadata.before?.title).toBe('Apostila de Física');
    expect(metadata.after?.title).toBe('Apostila de Física Moderna');
    expect(metadata.before?.category).toBe('BOOK');
    expect(metadata.after?.category).toBe('NOTEBOOK');
    expect(JSON.stringify(metadata)).not.toContain(material.donorId);
    expect(JSON.stringify(metadata)).not.toContain('imageKey');
  });

  it('returns the current row without version churn or audit for unchanged values', async () => {
    const donor = await createUser('donor@example.com', 'STUDENT');
    const { inst, token } = await seedStaffMembership();
    const material = await seedMaterial(donor.id, inst.id);

    const res = await patchMaterial(token, inst.id, material.id, {
      title: material.title,
      expectedVersion: material.version,
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as ManagedMaterial).version).toBe(material.version);
    expect((await prisma.material.findUniqueOrThrow({ where: { id: material.id } })).version).toBe(material.version);
    expect(
      await prisma.auditEvent.count({ where: { materialId: material.id, action: 'material.edit' } }),
    ).toBe(0);
  });

  it('rejects empty updates, unexpected or server-owned fields and invalid values', async () => {
    const donor = await createUser('donor@example.com', 'STUDENT');
    const { inst, token } = await seedStaffMembership();
    const material = await seedMaterial(donor.id, inst.id);

    const cases: Record<string, unknown>[] = [
      {},
      { expectedVersion: material.version },
      { expectedVersion: material.version, title: 'Título válido', donorId: donor.id },
      { expectedVersion: material.version, title: 'Título válido', institutionId: inst.id },
      { expectedVersion: material.version, title: 'Título válido', imageKey: 'controlled-key.jpg' },
      { expectedVersion: material.version, title: 'Título válido', status: 'AVAILABLE' },
      { expectedVersion: material.version, title: 'Título válido', receivedAt: new Date().toISOString() },
      { expectedVersion: material.version, title: 'ab' },
      { expectedVersion: material.version, description: 'curta' },
      { expectedVersion: material.version, category: 'MAGAZINE' },
      { expectedVersion: material.version, condition: 'NEW' },
      { expectedVersion: -1, title: 'Título válido' },
    ];
    for (const body of cases) {
      const res = await patchMaterial(token, inst.id, material.id, body);
      expect(res.status).toBe(400);
    }

    const row = await prisma.material.findUniqueOrThrow({ where: { id: material.id } });
    expect(row.title).toBe(material.title);
    expect(row.version).toBe(material.version);
    expect(await prisma.auditEvent.count({ where: { materialId: material.id } })).toBe(0);
  });

  it.each(['RESERVED', 'DELIVERED', 'CANCELED', 'REJECTED'] as const)(
    'rejects editing prohibited state %s',
    async (status) => {
      const donor = await createUser('donor@example.com', 'STUDENT');
      const { inst, token } = await seedStaffMembership();
      const material = await seedMaterial(donor.id, inst.id, status);

      const res = await patchMaterial(token, inst.id, material.id, {
        title: 'Título corrigido válido',
        expectedVersion: material.version,
      });
      expect(res.status).toBe(409);
      expect((await prisma.material.findUniqueOrThrow({ where: { id: material.id } })).title).toBe(material.title);
      expect(
        await prisma.auditEvent.count({ where: { materialId: material.id, action: 'material.edit' } }),
      ).toBe(0);
    },
  );

  it('uses generic 404 for cross-tenant material ids and fresh 403 after membership revocation', async () => {
    const donor = await createUser('donor@example.com', 'STUDENT');
    const { staff, inst, token } = await seedStaffMembership();
    const otherInst = await seedInstitution('Outro Instituto OPS (fictício)');
    const foreign = await seedMaterial(donor.id, otherInst.id);

    const crossTenant = await patchMaterial(token, inst.id, foreign.id, {
      title: 'Título corrigido válido',
      expectedVersion: foreign.version,
    });
    expect(crossTenant.status).toBe(404);

    const own = await seedMaterial(donor.id, inst.id);
    await prisma.membership.delete({
      where: { userId_institutionId: { userId: staff.id, institutionId: inst.id } },
    });
    const revoked = await patchMaterial(token, inst.id, own.id, {
      title: 'Título corrigido válido',
      expectedVersion: own.version,
    });
    expect(revoked.status).toBe(403);
  });

  it('detects stale expectedVersion instead of losing an update', async () => {
    const donor = await createUser('donor@example.com', 'STUDENT');
    const { inst, token } = await seedStaffMembership();
    const material = await seedMaterial(donor.id, inst.id);

    const first = await patchMaterial(token, inst.id, material.id, {
      title: 'Primeira correção válida',
      expectedVersion: material.version,
    });
    expect(first.status).toBe(200);

    const stale = await patchMaterial(token, inst.id, material.id, {
      description: 'Descrição baseada em uma versão antiga.',
      expectedVersion: material.version,
    });
    expect(stale.status).toBe(409);

    const row = await prisma.material.findUniqueOrThrow({ where: { id: material.id } });
    expect(row.title).toBe('Primeira correção válida');
    expect(row.description).toBe(material.description);
    expect(row.version).toBe(material.version + 1);
    expect(
      await prisma.auditEvent.count({ where: { materialId: material.id, action: 'material.edit' } }),
    ).toBe(1);
  });

  it('serializes concurrent edit and receipt without partial state or duplicate receive', async () => {
    const donor = await createUser('donor@example.com', 'STUDENT');
    const { inst, token } = await seedStaffMembership();
    const material = await seedMaterial(donor.id, inst.id);

    const [edit, receive] = await Promise.all([
      patchMaterial(token, inst.id, material.id, {
        title: 'Recebimento com título corrigido',
        expectedVersion: material.version,
      }),
      req('POST', `/api/v1/institutions/${inst.id}/materials/${material.id}/receive`, {
        headers: bearer(token),
      }),
    ]);

    expect(receive.status).toBe(200);
    expect([200, 409]).toContain(edit.status);
    const row = await prisma.material.findUniqueOrThrow({ where: { id: material.id } });
    expect(row.status).toBe('AVAILABLE');
    expect(row.receivedAt).not.toBeNull();
    if (edit.status === 200) {
      expect(row.title).toBe('Recebimento com título corrigido');
      expect(
        await prisma.auditEvent.count({ where: { materialId: material.id, action: 'material.edit' } }),
      ).toBe(1);
    } else {
      expect(row.title).toBe(material.title);
      expect(
        await prisma.auditEvent.count({ where: { materialId: material.id, action: 'material.edit' } }),
      ).toBe(0);
    }
    expect(
      await prisma.auditEvent.count({ where: { materialId: material.id, action: 'material.receive' } }),
    ).toBe(1);
  });

  it('serializes concurrent edit and reservation with exactly one active reservation', async () => {
    const donor = await createUser('donor@example.com', 'STUDENT');
    const student = await createUser('student@example.com', 'STUDENT');
    const { inst, token } = await seedStaffMembership();
    const material = await seedMaterial(donor.id, inst.id, 'AVAILABLE');
    const studentToken = await accessTokenFor('student@example.com');
    void student;

    const [edit, reserve] = await Promise.all([
      patchMaterial(token, inst.id, material.id, {
        title: 'Reservado com título corrigido',
        expectedVersion: material.version,
      }),
      req('POST', `/api/v1/materials/${material.id}/reservations`, {
        headers: bearer(studentToken),
      }),
    ]);

    expect(reserve.status).toBe(201);
    expect([200, 409]).toContain(edit.status);
    const row = await prisma.material.findUniqueOrThrow({ where: { id: material.id } });
    expect(row.status).toBe('RESERVED');
    expect(
      await prisma.reservation.count({ where: { materialId: material.id, status: 'ACTIVE' } }),
    ).toBe(1);
    if (edit.status === 200) {
      expect(row.title).toBe('Reservado com título corrigido');
      expect(
        await prisma.auditEvent.count({ where: { materialId: material.id, action: 'material.edit' } }),
      ).toBe(1);
    } else {
      expect(row.title).toBe(material.title);
      expect(
        await prisma.auditEvent.count({ where: { materialId: material.id, action: 'material.edit' } }),
      ).toBe(0);
    }
  });
});
