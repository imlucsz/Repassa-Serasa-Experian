import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import { withLab } from './lab.mjs';

const backend = process.argv[2];
if (!backend) throw Error('Pass the absolute path to a built OPS-01 backend export.');
await withLab(backend, async ({ origin, postgres, migration, institution, people, password, materialId, imagePath, imageBytes }) => {
  const browser = await chromium.launch({ channel: 'chromium' });
  const checks = [];
  const evidence = { postgres, migration, chromium: browser.version(), checks };
  const path = '/api/v1/institutions/' + institution.id + '/materials';
  const staffUrl = '/instituicao/estoque';
  const pendingTitle = 'Atlas de leitura revisado';
  const availableTitle = 'Atlas pronto para o acervo';
  const finalTitle = 'Atlas com revisão confirmada';
  async function api(url, { method = 'GET', bearer, body, headers } = {}) {
    return fetch(origin + url, {
      method,
      headers: {
        ...headers, ...(bearer && { Authorization: 'Bearer ' + bearer }),
        ...(method !== 'GET' && { Origin: origin, 'X-Repassa-Request': '1' }),
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
    });
  }
  async function bearer(person) {
    const response = await api('/api/v1/auth/login', { method: 'POST', body: { email: person.email, password } });
    assert.equal(response.status, 200);
    return (await response.json()).accessToken;
  }
  async function login(page, person, to) {
    await page.goto(origin + '/entrar?returnTo=' + encodeURIComponent(to));
    await page.getByLabel('E-mail').fill(person.email);
    await page.getByLabel('Senha', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await expect(page).toHaveURL(origin + to);
  }
  const record = (message) => { checks.push(message); console.log(message); };
  try {
    const publicPage = await browser.newPage({ locale: 'pt-BR', reducedMotion: 'reduce' });
    const partnerSection = publicPage.getByRole('region', { name: 'Pontos de entrega e retirada' });
    await publicPage.goto(origin);
    await partnerSection.scrollIntoViewIfNeeded();
    await expect(partnerSection.getByRole('status')).toHaveText(/Nenhum ponto de entrega/);
    assert.equal((await api(imagePath)).status, 404);

    const adminPage = await browser.newPage({ locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' });
    await login(adminPage, people.Admin, '/admin/instituicoes?status=PENDING');
    await adminPage.getByRole('row', { name: new RegExp(institution.name) }).getByRole('button', { name: 'Aprovar' }).click();
    await adminPage.getByRole('button', { name: 'Aprovar instituição' }).click();
    await expect(adminPage.getByRole('row', { name: new RegExp(institution.name) })).toHaveCount(0);
    await publicPage.reload();
    await partnerSection.scrollIntoViewIfNeeded();
    await expect(partnerSection.getByRole('heading', { name: institution.name })).toBeVisible();
    record('Approved institution appears on Home. Pending institution and photo were hidden.');

    const staffPage = await browser.newPage({ locale: 'pt-BR', viewport: { width: 390, height: 844 } });
    await login(staffPage, people.Equipe, '/instituicao/recebimentos');
    await staffPage.getByRole('heading', { name: 'Atlas de leitura' }).scrollIntoViewIfNeeded();
    await expect(staffPage.getByRole('img', { name: 'Foto de Atlas de leitura' })).toHaveAttribute('src', /^blob:/);
    const staff = await bearer(people.Equipe);
    const privateImage = await api(imagePath, { bearer: staff });
    assert.equal(privateImage.status, 200);
    assert.equal(privateImage.headers.get('cache-control'), 'no-store');
    assert.equal((await privateImage.arrayBuffer()).byteLength, imageBytes);
    record('Pre-migration book photo rendered in staff receipts with no new upload and no-store.');

    const dialog = staffPage.getByRole('dialog', { name: 'Editar material' });
    const edit = async (title) => {
      await staffPage.getByRole('button', { name: 'Editar material' }).click();
      await dialog.getByLabel('Título').fill(title);
      await dialog.getByRole('button', { name: 'Salvar alterações' }).click();
      await expect(staffPage.getByRole('heading', { name: title })).toBeVisible();
    };
    await edit(pendingTitle);
    await staffPage.getByRole('button', { name: 'Receber', exact: true }).click();
    await staffPage.getByRole('dialog').getByRole('checkbox').check();
    await staffPage.getByRole('button', { name: 'Confirmar recebimento' }).click();
    await expect(staffPage.getByText(/Recebimento confirmado\./)).toBeVisible();
    await staffPage.goto(origin + staffUrl);
    await edit(availableTitle);
    await expect(staffPage.getByRole('img', { name: 'Foto de ' + availableTitle })).toBeVisible();
    const edited = (await (await api(path, { bearer: staff })).json()).items[0];
    assert.equal(edited.version, 3);
    await publicPage.goto(origin + '/catalogo?institutionId=' + institution.id + '&view=grid');
    await expect(publicPage.getByText(availableTitle, { exact: true }).first()).toBeVisible();
    record('Edited pending and available material from the UI. Updated title is in the public catalog.');

    await staffPage.getByRole('button', { name: 'Editar material' }).click();
    await dialog.getByLabel('Título').fill(finalTitle);
    const concurrent = await api(path + '/' + materialId, { method: 'PATCH', bearer: staff,
      body: { expectedVersion: edited.version, title: 'Atlas atualizado por outra sessão', condition: 'FAIR' } });
    assert.equal(concurrent.status, 200);
    const conflict = staffPage.waitForResponse(r => r.status() === 409 && r.request().method() === 'PATCH');
    await dialog.getByRole('button', { name: 'Salvar alterações' }).click();
    await conflict;
    await expect(dialog.getByText('Atlas atualizado por outra sessão')).toBeVisible();
    await expect(dialog.getByLabel('Título')).toHaveValue(finalTitle);
    await dialog.getByRole('button', { name: 'Salvar rascunho revisado' }).click();
    await expect(staffPage.getByRole('heading', { name: finalTitle })).toBeVisible();
    const latest = (await (await api(path, { bearer: staff })).json()).items[0];
    assert.deepEqual([latest.title, latest.condition, latest.version], [finalTitle, 'FAIR', 5]);
    record('Stale edit returned 409. Refreshed values and preserved draft were shown before an explicit retry.');

    const detail = origin + '/materiais/' + materialId;
    const cachePage = await browser.newPage({ locale: 'pt-BR', reducedMotion: 'reduce' });
    const image = cachePage.locator('img.jacket-photo');
    const cdp = await cachePage.context().newCDPSession(cachePage);
    await cdp.send('Network.enable');
    const requests = new Map();
    const network = [];
    cdp.on('Network.requestWillBeSent', (event) => requests.set(event.requestId, event.request.url));
    cdp.on('Network.responseReceivedExtraInfo', (event) => {
      if (requests.get(event.requestId) === origin + imagePath) network.push(event);
    });
    await cachePage.goto(detail);
    await image.scrollIntoViewIfNeeded();
    await expect.poll(() => image.evaluate(el => el.naturalWidth)).toBe(180);
    await expect.poll(() => network.map(event => event.statusCode)).toEqual([200]);
    await cachePage.reload();
    await image.scrollIntoViewIfNeeded();
    await expect.poll(() => image.evaluate(el => el.naturalWidth)).toBe(180);
    await expect.poll(() => network.map(event => event.statusCode)).toEqual([200, 304]);
    const raw = await api(imagePath);
    const tag = raw.headers.get('etag');
    assert.ok(tag);
    assert.equal((await raw.arrayBuffer()).byteLength, imageBytes);
    const revalidated = await api(imagePath, { headers: { 'If-None-Match': tag } });
    assert.equal(revalidated.status, 304);
    const revalidatedBytes = (await revalidated.arrayBuffer()).byteLength;
    assert.equal(revalidatedBytes, 0);
    evidence.image = { initialStatus: 200, initialBodyBytes: imageBytes, browserReloadStatus: 304,
      revalidatedBodyBytes: revalidatedBytes, decodedWidth: 180 };
    record('Normal Chromium reload received 304 and displayed the cached public photo.');

    await staffPage.getByRole('button', { name: 'Sair' }).click();
    await expect(staffPage.getByLabel('E-mail')).toBeVisible();
    await expect(staffPage.getByRole('img', { name: 'Foto de ' + finalTitle })).toHaveCount(0);
    const reader = await bearer(people.Leitor);
    const reserve = await api('/api/v1/materials/' + materialId + '/reservations', { method: 'POST', bearer: reader });
    assert.equal(reserve.status, 201);
    const reservation = await reserve.json();
    const conditional = { headers: { 'If-None-Match': tag } };
    assert.equal((await api(imagePath, conditional)).status, 404);
    assert.equal((await api(imagePath, { ...conditional, bearer: reader })).status, 404);
    await login(staffPage, people.Leitor, staffUrl);
    await expect(staffPage.getByRole('img', { name: 'Foto de ' + finalTitle })).toHaveCount(0);
    assert.equal((await api('/api/v1/reservations/' + (reservation.reservationId ?? reservation.id) + '/cancel',
      { method: 'POST', bearer: reader })).status, 200);
    assert.equal((await api(imagePath, conditional)).status, 304);
    const admin = await bearer(people.Admin);
    const locked = await api('/api/v1/admin/institutions/' + institution.id + '/deactivate', { method: 'POST', bearer: admin });
    assert.equal(locked.status, 200);
    assert.equal((await api(imagePath, conditional)).status, 404);
    await publicPage.goto(origin);
    await partnerSection.scrollIntoViewIfNeeded();
    await expect(partnerSection.getByRole('status')).toHaveText(/Nenhum ponto de entrega/);
    record('Logout removed the protected image. Other account, reserved item and deactivated institution were denied.');

    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo',
      year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    await adminPage.goto(origin + '/admin/auditoria');
    await adminPage.getByLabel('Tipo de evento').selectOption('material.edit');
    await adminPage.getByLabel('Data inicial').fill(today);
    await adminPage.getByLabel('Data final').fill(today);
    await adminPage.getByText('Filtrar por autor ou instituição').click();
    await adminPage.getByLabel('ID do autor').fill(people.Equipe.id);
    await adminPage.getByLabel('ID da instituição').fill(institution.id);
    await adminPage.getByRole('button', { name: 'Filtrar' }).click();
    const table = adminPage.getByRole('table', { name: 'Eventos registrados' });
    await expect(table.locator('tbody tr')).toHaveCount(4);
    await expect(table.getByText(people.Equipe.displayName)).toHaveCount(4);
    await expect(table.locator('td[data-label="Contexto"]').getByText(finalTitle, { exact: true })).toHaveCount(4);
    await table.locator('summary', { hasText: 'Material atualizado' }).first().click();
    await expect(table.getByRole('list', { name: 'Alterações registradas' }).getByText('Atlas atualizado por outra sessão')).toBeVisible();
    const events = '/api/v1/admin/audit-events?action=material.edit&institutionId=' + institution.id +
      '&actorId=' + people.Equipe.id + '&pageSize=2&page=';
    const first = await (await api(events + 1, { bearer: admin })).json();
    const next = await (await api(events + 2, { bearer: admin })).json();
    assert.deepEqual([first.total, first.items.length, next.items.length, next.page], [4, 2, 2, 2]);
    assert.equal(new Set([...first.items, ...next.items].map(item => item.id)).size, 4);
    record('Audit showed filtered edits with actor, current names and historical before/after values. API pages were disjoint.');
    await writeFile(new URL('./results.json', import.meta.url), JSON.stringify(evidence, null, 2) + '\n');
  } finally {
    await browser.close();
  }
});
