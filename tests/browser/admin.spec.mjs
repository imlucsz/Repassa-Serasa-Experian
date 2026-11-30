import { expect, test } from '@playwright/test';
import {
  admin,
  adminSession,
  approved,
  auditEvent,
  material,
  member,
  page as pageOf,
  pending,
  reservation,
  sessionAs,
  student,
} from './admin-fixtures.mjs';

test('o painel mostra métricas, pendências e atividade e leva à revisão', async ({
  page,
}) => {
  const reads = [];
  await adminSession(page, (route, path, params) => {
    reads.push(path);
    if (path === '/admin/institutions')
      return route.fulfill({
        json:
          params.get('status') === 'PENDING'
            ? pageOf([pending], 1, 5)
            : pageOf([approved], 1, 1),
      });
    if (path === '/admin/users') return route.fulfill({ json: pageOf([], 1, 1) });
    if (path === '/admin/materials')
      return route.fulfill({
        json: pageOf([{ ...material, status: 'AVAILABLE' }], 1, 1),
      });
    if (path === '/admin/reservations')
      return route.fulfill({
        json: pageOf(
          [
            {
              ...reservation,
              status: 'COMPLETED',
              completedAt: '2026-11-20T12:00:00Z',
            },
          ],
          1,
          1,
        ),
      });
    expect(path).toBe('/admin/audit-events');
    return route.fulfill({ json: pageOf([auditEvent], 1, 8) });
  });
  await page.goto('/admin');
  await expect(
    page.getByRole('heading', { name: 'Visão geral' }),
  ).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('heading', { name: 'Aprovações pendentes' })).toBeVisible();
  await expect(page.locator('.admin-metrics dt')).toHaveCount(4);
  await expect(
    page.getByText('Uma instituição aguarda análise'),
  ).toBeVisible();
  await expect(
    page.getByRole('row', { name: /Instituição aprovada/ }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Revisar cadastros pendentes' }).click();
  await expect(page).toHaveURL(/\/admin\/instituicoes\?status=PENDING/);
  expect(reads).toContain('/admin/audit-events');
});

test('o painel sem pendências mantém os indicadores em duas linhas no celular', async ({ page }) => {
  await adminSession(page, (route) => route.fulfill({ json: pageOf([]) }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/admin');
  await expect(page.getByText('Nenhuma instituição aguarda análise.')).toBeVisible();
  await expect(page.getByText('Nenhum evento administrativo registrado ainda.')).toBeVisible();
  const counters = page.locator('.admin-metrics > div');
  await expect(counters).toHaveCount(4);
  const cells = await counters.evaluateAll((items) => items.map((item) => {
    const { x, y } = item.getBoundingClientRect();
    return { x, y };
  }));
  expect(cells[0].y).toBe(cells[1].y);
  expect(cells[2].y).toBeGreaterThan(cells[0].y);
  expect(cells[2].y).toBe(cells[3].y);
  expect(cells[0].x).toBe(cells[2].x);
  expect(cells[1].x).toBe(cells[3].x);
});

test('instituições pendentes são aprovadas ou recusadas com justificativa', async ({
  page,
}) => {
  let state = 'PENDING';
  const posts = [];
  await adminSession(page, async (route, path) => {
    if (route.request().method() === 'POST') {
      posts.push(path);
      if (path.endsWith('/reject'))
        expect(route.request().postDataJSON()).toEqual({
          reason: 'Endereço fora da área atendida',
        });
      state = path.endsWith('/approve') ? 'APPROVED' : 'REJECTED';
      return route.fulfill({
        json: {
          ...pending,
          status: state,
          isActive: state === 'APPROVED',
        },
      });
    }
    expect(path).toBe('/admin/institutions');
    return route.fulfill({
      json: pageOf([
        { ...pending, status: state, isActive: state === 'APPROVED' },
      ]),
    });
  });
  await page.goto('/admin/instituicoes?status=PENDING');
  const row = page.getByRole('row', { name: /Escola Horizonte/ });
  await expect(row.getByText('Pendente')).toBeVisible();
  await row.getByRole('button', { name: 'Aprovar' }).click();
  await page
    .getByRole('button', { name: 'Aprovar instituição' })
    .click();
  await expect(posts).toEqual([
    '/admin/institutions/' + pending.id + '/approve',
  ]);
  await page.getByLabel('Situação do cadastro').selectOption('');
  const row2 = page.getByRole('row', { name: /Escola Horizonte/ });
  await expect(row2.getByText('Ativa')).toBeVisible();

  state = 'PENDING';
  await page.getByLabel('Situação do cadastro').selectOption('PENDING');
  await page
    .getByRole('row', { name: /Escola Horizonte/ })
    .getByRole('button', { name: 'Recusar' })
    .click();
  await page.getByRole('textbox', { name: 'Justificativa', exact: true }).fill('Endereço fora da área atendida');
  await page.getByRole('button', { name: 'Recusar cadastro' }).click();
  await expect(posts).toEqual([
    '/admin/institutions/' + pending.id + '/approve',
    '/admin/institutions/' + pending.id + '/reject',
  ]);
});

test('o detalhe gerencia ciclo de vida e membros da equipe', async ({
  page,
}) => {
  const posts = [];
  await adminSession(page, async (route, path, params) => {
    if (route.request().method() === 'POST') {
      posts.push(path);
      if (path.endsWith('/members')) {
        expect(route.request().postDataJSON()).toEqual({ userId: student.id });
        return route.fulfill({ status: 201, json: member });
      }
      return route.fulfill({ status: 204 });
    }
    if (path === '/admin/institutions')
      return route.fulfill({ json: pageOf([approved]) });
    if (path === '/admin/institutions/' + approved.id + '/members')
      return route.fulfill({ json: [member] });
    expect(path).toBe('/admin/users');
    expect(params.get('q')).toBe('aluna');
    return route.fulfill({ json: pageOf([student], 1, 5) });
  });
  await page.goto('/admin/instituicoes/' + approved.id);
  await expect(
    page.getByRole('heading', { name: approved.name }),
  ).toBeVisible();
  await expect(page.getByText('Equipe de teste')).toBeVisible();

  await page.getByLabel('Buscar por nome ou e-mail').fill('aluna');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await expect(page.getByText('Estudante de teste')).toBeVisible();
  await page.getByRole('button', { name: 'Vincular', exact: true }).click();
  await expect(posts).toEqual([
    '/admin/institutions/' + approved.id + '/members',
  ]);

  await page
    .getByRole('row', { name: /Equipe de teste/ })
    .getByRole('button', { name: 'Desvincular' })
    .click();
  await page.getByRole('button', { name: 'Desvincular membro' }).click();
  await expect(posts).toEqual([
    '/admin/institutions/' + approved.id + '/members',
    '/admin/institutions/' + approved.id + '/members/' + member.userId + '/revoke',
  ]);

  await page
    .getByRole('button', { name: 'Suspender instituição' })
    .click();
  await page
    .getByRole('group')
    .getByRole('button', { name: 'Suspender instituição' })
    .click();
  await expect(posts).toContain(
    '/admin/institutions/' + approved.id + '/deactivate',
  );
});

test('usuários mudam de função e acesso; admin e a própria conta ficam protegidos', async ({
  page,
}) => {
  const posts = [];
  await adminSession(page, async (route, path) => {
    if (route.request().method() === 'POST') {
      posts.push(path);
      if (path.endsWith('/role'))
        expect(route.request().postDataJSON()).toEqual({ role: 'STAFF' });
      return route.fulfill({
        json: { ...student, role: 'STAFF', isActive: !path.endsWith('/deactivate') },
      });
    }
    expect(path).toBe('/admin/users');
    return route.fulfill({
      json: pageOf([student, { ...member, membershipCount: 1, isActive: true, updatedAt: member.createdAt, id: member.userId, displayName: member.displayName, role: 'ADMIN', email: admin.email }]),
    });
  });
  await page.goto('/admin/usuarios');
  const studentRow = page.getByRole('row', { name: /Estudante de teste/ });
  await studentRow.getByRole('button', { name: 'Tornar equipe' }).click();
  await studentRow
    .getByRole('group')
    .getByRole('button', { name: 'Tornar equipe' })
    .click();
  await expect(posts).toEqual(['/admin/users/' + student.id + '/role']);
  await expect(
    page.getByRole('row', { name: /Administração de teste|admin@example/ }).getByText('Gerida fora da plataforma'),
  ).toBeVisible();
});

test('materiais, reservas e auditoria são consultas sem códigos de retirada', async ({
  page,
}) => {
  await adminSession(page, (route, path, params) => {
    if (path === '/admin/materials')
      return route.fulfill({ json: pageOf([material]) });
    if (path === '/admin/reservations')
      return route.fulfill({
        json: pageOf([{ ...reservation, pickupCode: '1234-5678-90' }]),
      });
    if (path === '/admin/audit-events')
      return route.fulfill({ json: pageOf(params.has('action') ? [] : [auditEvent]) });
    expect(path).toBe('/admin/institutions');
    return route.fulfill({ json: pageOf([approved]) });
  });
  await page.goto('/admin/materiais');
  await expect(
    page.getByRole('cell', { name: /Gramática sintética/ }),
  ).toBeVisible();
  await expect(
    page.getByRole('cell', { name: 'Reservado' }),
  ).toBeVisible();
  await page.goto('/admin/reservas');
  await expect(
    page.getByRole('cell', { name: 'Aguardando retirada' }),
  ).toBeVisible();
  await expect(page.getByText('1234-5678-90')).toHaveCount(0);
  await page.goto('/admin/auditoria');
  await expect(page.getByRole('table').getByText('Instituição aprovada')).toBeVisible();
  await page.getByLabel('Tipo de evento').selectOption({ label: 'Outro código ou prefixo' });
  await page.getByLabel('Código ou prefixo do evento').fill('admin.institution_');
  await page.getByRole('button', { name: 'Filtrar' }).click();
  await expect(page).toHaveURL(/acao=admin\.institution_/);
  await expect(page.getByRole('status')).toHaveText('Nenhum evento encontrado com este filtro.');
  await page.getByRole('button', { name: 'Limpar filtros' }).click();
  await expect(page.getByLabel('Tipo de evento')).toHaveValue('');
  await expect(page.getByRole('table').getByText('Instituição aprovada')).toBeVisible();
});

test('estudantes e equipe não acessam a administração; cadastro institucional é aberto', async ({
  page,
}) => {
  await sessionAs(page, 'STUDENT');
  await page.goto('/admin');
  await expect(
    page.getByRole('heading', { name: 'Acesso restrito' }),
  ).toBeVisible();
  await page.goto('/instituicoes/nova');
  await expect(
    page.getByRole('heading', { name: 'Cadastrar instituição' }),
  ).toBeVisible();
});

test('o cadastro institucional envia os três campos públicos e confirma a análise', async ({
  page,
}) => {
  let posted;
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.slice('/api/v1'.length);
    if (path === '/auth/refresh')
      return route.fulfill({
        json: {
          user: { ...admin, role: 'STUDENT' },
          accessToken: 'synthetic-student',
          expiresIn: 900,
        },
      });
    expect(path).toBe('/institutions');
    expect(route.request().method()).toBe('POST');
    posted = route.request().postDataJSON();
    return route.fulfill({
      status: 201,
      json: { id: pending.id, ...posted },
    });
  });
  await page.goto('/instituicoes/nova');
  await page.getByLabel('Nome da instituição').fill('Biblioteca Comunitária X');
  await page.getByLabel('Endereço público').fill('Rua dos Testes, 10 — Centro');
  await page
    .getByLabel('Instruções de retirada')
    .fill('Balcão da entrada, seg–sex 9h–17h.');
  await page.getByRole('button', { name: 'Enviar para análise' }).click();
  await expect(page.getByRole('status')).toContainText(
    'Cadastro enviado para análise',
  );
  expect(posted).toEqual({
    name: 'Biblioteca Comunitária X',
    publicAddress: 'Rua dos Testes, 10 — Centro',
    pickupInstructions: 'Balcão da entrada, seg–sex 9h–17h.',
  });
});

test('auditoria apresenta eventos, paginação e detalhes permitidos por teclado', async ({ page }) => {
  const unknown = {
    ...auditEvent,
    action: 'future.unmapped_action',
    actorId: null,
    materialId: material.id,
    metadata: { privateField: 'marcador sintético privado' },
    createdAt: '2026-11-18T15:00:00Z',
  };
  await adminSession(page, (route, path, params) => {
    expect(path).toBe('/admin/audit-events');
    const current = Number(params.get('page'));
    const action = params.get('action');
    if (action) {
      expect(action).toBe('auth.login');
      expect(current).toBe(1);
      return route.fulfill({ json: pageOf([], 1, 15) });
    }
    const item = current === 1 ? { ...auditEvent, action: 'material.receive' } : unknown;
    return route.fulfill({ json: { items: [item], total: 16, page: current, pageSize: 15 } });
  });
  await page.goto('/admin/auditoria');
  const table = page.getByRole('table', { name: 'Eventos registrados' });
  await expect(table.getByText('Doação recebida')).toBeVisible();
  await expect(table.getByText('material.receive')).toBeHidden();
  await page.getByRole('button', { name: 'Próxima' }).click();
  await expect(page).toHaveURL(/page=2/);
  const disclosure = table.locator('summary', { hasText: 'Evento sem classificação' });
  await disclosure.focus();
  await page.keyboard.press('Enter');
  await expect(table.getByText('future.unmapped_action')).toBeVisible();
  await expect(table.getByText(material.id)).toBeVisible();
  await expect(table.getByText(approved.id)).toBeVisible();
  await expect(table.getByText('Sem autor registrado')).toBeVisible();
  await expect(page.getByText('marcador sintético privado')).toHaveCount(0);
  await page.getByLabel('Tipo de evento').selectOption({ label: 'Entrada na plataforma' });
  await page.getByRole('button', { name: 'Filtrar' }).click();
  await expect(page).toHaveURL(/\?acao=auth\.login$/);
  await expect(page.getByRole('status')).toHaveText('Nenhum evento encontrado com este filtro.');
  await expect(page.getByText('Filtro aplicado')).toContainText('Entrada na plataforma');
  await page.getByRole('button', { name: 'Limpar filtros' }).click();
  await expect(page.getByLabel('Tipo de evento')).toHaveValue('');
  await expect(table.getByText('Doação recebida')).toBeVisible();
});

test('histórico sem eventos tem uma mensagem própria', async ({ page }) => {
  await adminSession(page, (route, path) => {
    expect(path).toBe('/admin/audit-events');
    return route.fulfill({ json: pageOf([]) });
  });
  await page.goto('/admin/auditoria');
  await expect(page.getByRole('status')).toHaveText('Nenhum evento registrado.');
  await expect(page.getByRole('button', { name: 'Limpar filtros' })).toHaveCount(0);
});

test('auditoria combina autor, instituição, evento e período inclusivo com as alterações registradas', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 320, height: 844 });
  const bounds = await page.evaluate(() => ({
    from: new Date('2026-11-12T00:00:00.000').toISOString(),
    to: new Date('2026-11-12T23:59:59.999').toISOString(),
  }));
  const editEvent = {
    ...auditEvent,
    action: 'material.edit',
    materialId: material.id,
    material: { id: material.id, title: 'Título atual' },
    reservationId: reservation.id,
    reservation: { id: reservation.id, status: 'COMPLETED' },
    details: {
      changedFields: ['title', 'description', 'condition', 'category', 'privateField'],
      before: { title: 'Edição I', description: 'Texto curto', condition: 'FAIR', category: 'BOOK' },
      after: { title: 'Edição II', description: 'Texto revisado', condition: 'GOOD', category: 'NOTEBOOK', privateField: 'sentinela privada' },
    },
    metadata: { internal: 'sentinela privada' },
  };
  await adminSession(page, (route, path, params) => {
    expect(path).toBe('/admin/audit-events');
    if (!params.has('action')) return route.fulfill({ json: pageOf([]) });
    expect(Object.fromEntries(params)).toEqual({
      action: 'material.edit', actorId: admin.id, institutionId: approved.id,
      ...bounds, page: '1', pageSize: '15',
    });
    return route.fulfill({ json: pageOf([editEvent]) });
  });
  await page.goto('/admin/auditoria');
  await page.getByLabel('Tipo de evento').selectOption('material.edit');
  await page.getByLabel('Data inicial').fill('2026-11-12');
  await page.getByLabel('Data final').fill('2026-11-12');
  await page.getByText('Filtrar por autor ou instituição').click();
  await page.getByRole('textbox', { name: 'ID do autor' }).fill(admin.id);
  await page.getByRole('textbox', { name: 'ID da instituição' }).fill(approved.id);
  await page.getByRole('button', { name: 'Filtrar', exact: true }).click();
  const table = page.getByRole('table', { name: 'Eventos registrados' });
  for (const label of [admin.displayName, approved.name, 'Título atual', 'Reserva · Retirada concluída']) {
    await expect(table.getByText(label, { exact: true })).toBeVisible();
  }
  await table.locator('summary', { hasText: 'Material atualizado' }).click();
  const changes = table.getByRole('list', { name: 'Alterações registradas' });
  await expect(changes.getByRole('listitem')).toHaveCount(4);
  for (const value of ['Edição I', 'Edição II', 'Texto curto', 'Texto revisado', 'Livros', 'Cadernos', 'Com marcas de uso', 'Em bom estado']) {
    await expect(changes.getByText(value, { exact: true })).toBeVisible();
  }
  await expect(table.getByText('material.edit', { exact: true })).toBeVisible();
  await expect(page.getByText('sentinela privada')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Limpar filtros' }).click();
  await expect(page.getByRole('status')).toHaveText('Nenhum evento registrado.');
});

test('validação dos filtros reabre os identificadores e mantém o foco no UUID inválido', async ({ page }) => {
  let reads = 0;
  await adminSession(page, (route, path) => {
    expect(path).toBe('/admin/audit-events');
    reads++;
    return route.fulfill({ json: pageOf([{
      ...auditEvent, action: 'admin.user_role', details: { targetUserId: student.id, role: 'STAFF' },
    }]) });
  });
  await page.goto('/admin/auditoria');
  const table = page.getByRole('table');
  await table.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(table.getByText('Função atribuída')).toBeVisible();
  await expect(table.getByText('Equipe', { exact: true })).toBeVisible();
  await expect(table.getByText(student.id)).toBeVisible();
  const toggle = page.getByText('Filtrar por autor ou instituição');
  await toggle.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  const author = page.getByRole('textbox', { name: 'ID do autor' });
  await expect(author).toBeFocused();
  await author.fill('inválido');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Filtrar', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(author).toBeVisible();
  await expect(author).toBeFocused();
  expect(reads).toBe(1);
});
