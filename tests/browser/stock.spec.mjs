import { expect, test } from '@playwright/test';
import { north, staffSession } from './staff-fixtures.mjs';

const stockPath = '/institutions/' + north.id + '/materials';
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function book(index) {
  const id = '00000000-0000-4000-8000-' + String(index).padStart(12, '0');
  return {
    id, institution: north, title: 'Atlas de leitura ' + index,
    description: 'Exemplar para atividades de leitura.', category: 'BOOK', condition: 'GOOD',
    version: 0, status: 'AVAILABLE', imageUrl: '/api/v1/uploads/' + id + '.png', rejectReason: null,
    createdAt: '2026-11-19T15:00:00Z', receivedAt: '2026-11-20T15:00:00Z', updatedAt: '2026-11-20T15:00:00Z',
  };
}

test('stock defers distant protected photos, keeps generated covers and expands details by keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 760 });
  const books = Array.from({ length: 12 }, (_, index) => book(index + 1));
  books[1].imageUrl = null;
  const uploads = new Set();
  await staffSession(page, async (route, path) => {
    if (path.startsWith('/uploads/')) {
      uploads.add('/api/v1' + path);
      return route.fulfill({ contentType: 'image/png', body: png });
    }
    expect(path).toBe(stockPath);
    return route.fulfill({ json: { items: books, page: 1, pageSize: 12, total: 12 } });
  });
  await page.goto('/instituicao/estoque');
  const first = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: books[0].title, exact: true }) });
  await first.scrollIntoViewIfNeeded();
  const photo = first.getByRole('img', { name: 'Foto de ' + books[0].title });
  await expect(photo).toBeVisible();
  await expect(photo).toHaveAttribute('src', /^blob:/);
  expect(uploads.has(books.at(-1).imageUrl)).toBe(false);
  await expect(first.getByText('Livros', { exact: true })).toBeVisible();
  await expect(first.getByText('Em bom estado')).toBeVisible();
  await expect(first.getByText('Disponível')).toBeVisible();
  await expect(first.getByText(books[0].description)).toBeHidden();
  const details = first.locator('summary');
  await details.focus();
  await page.keyboard.press('Enter');
  await expect(first.getByText(books[0].description)).toBeVisible();
  await expect(first.getByText('Recebimento')).toBeVisible();
  const second = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: books[1].title, exact: true }) });
  await expect(second.locator('.material-jacket')).toBeVisible();
  await expect(second.getByRole('img')).toHaveCount(0);
  const last = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: books.at(-1).title }) });
  await last.scrollIntoViewIfNeeded();
  await expect(last.getByRole('img')).toBeVisible();
  expect(uploads.has(books.at(-1).imageUrl)).toBe(true);
});

test('stock and receipt rows fit 320, 390, 768 and 1440 px with long titles and expanded details', async ({ page }) => {
  const item = { ...book(1), title: 'Cartografia'.repeat(10), description: 'Leitura'.repeat(60), imageUrl: null };
  await staffSession(page, async (route, path, params) => {
    expect(path).toBe(stockPath);
    return route.fulfill({ json: {
      items: [{ ...item, status: params.get('status') ?? 'AVAILABLE' }], page: 1, pageSize: 12, total: 1,
    } });
  });
  for (const route of ['estoque', 'recebimentos']) {
    await page.goto('/instituicao/' + route);
    const row = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: item.title }) });
    await row.locator('summary').click();
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(row.getByText(item.description)).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const cover = await row.locator('.protected-material-image').boundingBox();
      expect(cover.width / cover.height).toBeCloseTo(2 / 3, 1);
      if (route === 'recebimentos') await expect(row.getByRole('button', { name: 'Receber' })).toBeVisible();
    }
  }
});


for (const [routeName, status] of [['recebimentos', 'PENDING_RECEIPT'], ['estoque', 'AVAILABLE']]) {
  test('staff edits ' + status + ' via versioned PATCH and refreshes ' + routeName, async ({ page }) => {
    let material = { ...book(1), status, version: 3, imageUrl: null };
    const updates = [];
    let acknowledge;
    await staffSession(page, async (route, path) => {
      if (route.request().method() === 'GET') {
        expect(path).toBe(stockPath);
        return route.fulfill({ json: { items: [material], page: 1, pageSize: 12, total: 1 } });
      }
      expect(route.request().method()).toBe('PATCH');
      expect(path).toBe(stockPath + '/' + material.id);
      const fields = route.request().postDataJSON();
      updates.push(fields);
      if (updates.length === 1) {
        return route.fulfill({ status: 400, json: { fieldErrors: { description: ['Invalid'] } } });
      }
      await new Promise((resolve) => { acknowledge = resolve; });
      const { expectedVersion, ...changes } = fields;
      material = { ...material, ...changes, version: expectedVersion + 1 };
      return route.fulfill({ json: material });
    });
    await page.goto('/instituicao/' + routeName);
    const edit = page.getByRole('button', { name: 'Editar material' });
    await edit.click();
    const dialog = page.getByRole('dialog', { name: 'Editar material' });
    const title = dialog.getByLabel('Título');
    await expect(title).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(edit).toBeFocused();
    await edit.click();
    await title.fill('   ');
    const save = dialog.getByRole('button', { name: 'Salvar alterações' });
    await save.click();
    await expect(title).toHaveAccessibleDescription('Informe um título de 3 a 120 caracteres.');
    expect(updates).toHaveLength(0);
    await title.fill('  Atlas revisado  ');
    await dialog.getByLabel('Categoria').selectOption('OTHER');
    await dialog.getByLabel('Condição').selectOption('FAIR');
    await save.click();
    await expect(dialog.getByRole('alert')).toHaveText('Confira os dados informados.');
    await expect(dialog.getByLabel('Descrição')).toBeFocused();
    await dialog.getByLabel('Descrição').fill('Descrição revisada do atlas.');
    await save.click();
    await expect(dialog.getByRole('button', { name: 'Salvando…' })).toBeDisabled();
    await expect(page.getByText('Material atualizado.', { exact: true })).toHaveCount(0);
    await expect.poll(() => updates.length).toBe(2);
    acknowledge();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('Material atualizado.', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Atlas revisado' })).toBeVisible();
    expect(updates[1]).toEqual({
      expectedVersion: 3, title: 'Atlas revisado', description: 'Descrição revisada do atlas.',
      category: 'OTHER', condition: 'FAIR',
    });
  });
}

test('409 preserves drafts, refreshes server fields and retries only after staff review', async ({ page }) => {
  let material = { ...book(1), imageUrl: null, version: 7 };
  const patches = [];
  await staffSession(page, async (route, path) => {
    if (route.request().method() === 'GET') {
      expect(path).toBe(stockPath);
      return route.fulfill({ json: { items: [material], page: 1, pageSize: 12, total: 1 } });
    }
    expect(path).toBe(stockPath + '/' + material.id);
    const changes = route.request().postDataJSON();
    patches.push(changes);
    if (patches.length === 1) {
      material = { ...material, title: 'Título de outra equipe', description: 'Descrição já conferida.', version: 8 };
      return route.fulfill({ status: 409, json: {} });
    }
    material = { ...material, title: changes.title, version: 9 };
    return route.fulfill({ json: material });
  });
  await page.goto('/instituicao/estoque');
  await page.getByRole('button', { name: 'Editar material' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Título').fill('Meu rascunho');
  await dialog.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(dialog.getByText('Título de outra equipe')).toBeVisible();
  await expect(dialog.getByLabel('Título')).toHaveValue('Meu rascunho');
  await expect(dialog.getByLabel('Descrição')).toHaveValue('Descrição já conferida.');
  await expect(page.getByText('Material atualizado.', { exact: true })).toHaveCount(0);
  expect(patches).toEqual([{ expectedVersion: 7, title: 'Meu rascunho' }]);
  await dialog.getByRole('button', { name: 'Salvar rascunho revisado' }).click();
  await expect(page.getByRole('heading', { name: 'Meu rascunho' })).toBeVisible();
  expect(patches[1]).toEqual({ expectedVersion: 8, title: 'Meu rascunho' });
});

test('a concurrent reservation makes the preserved draft read-only', async ({ page }) => {
  let material = { ...book(1), imageUrl: null };
  let writes = 0;
  await staffSession(page, async (route) => {
    if (route.request().method() === 'PATCH') {
      writes++;
      material = { ...material, status: 'RESERVED', version: 1 };
      return route.fulfill({ status: 409, json: {} });
    }
    return route.fulfill({ json: { items: [material], page: 1, pageSize: 12, total: 1 } });
  });
  await page.goto('/instituicao/estoque');
  await page.getByRole('button', { name: 'Editar material' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Título').fill('Título preservado');
  await dialog.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(dialog.getByText('Reservado', { exact: true })).toBeVisible();
  await expect(dialog.getByLabel('Título')).toHaveValue('Título preservado');
  await expect(dialog.getByRole('button', { name: 'Salvar rascunho revisado' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await expect(page.getByRole('button', { name: 'Editar material' })).toHaveCount(0);
  expect(writes).toBe(1);
});
