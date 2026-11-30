import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { adminSession, approved, member, page as pageOf, pending, sessionAs } from './admin-fixtures.mjs';

const logoUploadId = '1657b1b0-99df-4a7d-b633-06e814200022';
const logoUrl = '/api/v1/uploads/' + logoUploadId + '.webp';
const logo = 'public/brand/livros-mobile.webp';
const detailPath = '/admin/instituicoes/' + approved.id;
const editPath = '/admin/institutions/' + approved.id;

test('registers an optional approved image and short name through upload then pending submission', async ({ page }) => {
  const requests = [];
  await adminSession(page, (route, path) => {
    requests.push(path);
    if (path === '/uploads') {
      expect(route.request().headers()['content-type']).toContain('multipart/form-data');
      return route.fulfill({ status: 201, json: { uploadId: logoUploadId } });
    }
    expect(path).toBe('/institutions');
    const input = route.request().postDataJSON();
    expect(input).toEqual({
      name: 'Biblioteca Comunitária da Praça', displayName: 'Biblioteca Praça',
      publicAddress: 'Rua da Praça, 10', pickupInstructions: 'Entregar na recepção.',
      logoUploadId,
    });
    return route.fulfill({ status: 201, json: { ...pending, ...input, logoUrl } });
  });
  await page.goto('/instituicoes/nova');
  await page.getByLabel('Nome da instituição').fill('Biblioteca Comunitária da Praça');
  await page.getByLabel('Nome no carrossel (opcional)').fill('Biblioteca Praça');
  await page.getByLabel('Endereço público').fill('Rua da Praça, 10');
  await page.getByLabel('Instruções de retirada').fill('Entregar na recepção.');
  const file = page.getByLabel('Logo ou foto de perfil (opcional)');
  await file.setInputFiles({ name: 'invalid.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('fixture') });
  await expect(page.getByText('Selecione um arquivo JPG, PNG ou WebP de até 5 MB.')).toBeVisible();
  expect(requests).toEqual([]);
  await file.setInputFiles(logo);
  await expect(page.locator('.institution-mark img')).toHaveAttribute('src', /^blob:/);
  await page.getByRole('button', { name: 'Enviar para análise' }).click();
  await expect(page.getByRole('status')).toContainText('Cadastro enviado para análise');
  expect(requests).toEqual(['/uploads', '/institutions']);
});

test('admin reviews the conflict, keeps the selected file and edits the institution without overwriting untouched fields', async ({ page }) => {
  let record = { ...approved, logoUrl: null, displayName: null };
  const patches = [];
  let uploads = 0;
  await adminSession(page, (route, path) => {
    if (path === '/admin/institutions') return route.fulfill({ json: pageOf([record], 1, 50) });
    if (path === editPath + '/members') return route.fulfill({ json: [member] });
    if (path === '/uploads') {
      uploads++;
      return route.fulfill({ status: 201, json: { uploadId: logoUploadId } });
    }
    if (path === logoUrl.slice('/api/v1'.length))
      return route.fulfill({ path: logo, contentType: 'image/webp' });
    expect(path).toBe(editPath);
    expect(route.request().method()).toBe('PATCH');
    const input = route.request().postDataJSON();
    patches.push(input);
    if (patches.length === 1) {
      record = { ...record, publicAddress: 'Novo endereço da outra sessão', updatedAt: '2026-11-27T19:00:00Z' };
      return route.fulfill({ status: 409, json: { message: 'Conflict' } });
    }
    record = {
      ...record, name: input.name ?? record.name, displayName: input.displayName,
      logoUrl: input.logoUploadId ? logoUrl : null, updatedAt: '2026-11-28T19:00:00Z',
    };
    return route.fulfill({ json: record });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(detailPath);
  const edit = page.getByRole('button', { name: 'Editar perfil da instituição' });
  await edit.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Editar perfil da instituição' });
  await expect(dialog.getByLabel('Nome da instituição')).toBeFocused();
  const axe = await new AxeBuilder({ page }).include('dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(axe.violations.map(item => item.id)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(edit).toBeFocused();
  await edit.click();
  await dialog.getByLabel('Nome da instituição').fill('Biblioteca da Vila');
  await dialog.getByLabel('Nome no carrossel (opcional)').fill('Biblioteca Vila');
  await dialog.getByLabel('Logo ou foto de perfil (opcional)').setInputFiles(logo);
  await dialog.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(dialog.getByText('Novo endereço da outra sessão')).toBeVisible();
  await expect(dialog.getByLabel('Nome da instituição')).toHaveValue('Biblioteca da Vila');
  const nextVersion = record.updatedAt;
  await dialog.getByRole('button', { name: 'Salvar rascunho revisado' }).click();
  await expect(page.getByRole('heading', { name: 'Biblioteca da Vila' })).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('Perfil da instituição atualizado.');
  await expect(page.locator('.institution-profile-heading img')).toHaveAttribute('src', /^blob:/);
  expect(uploads).toBe(1);
  const change = { name: 'Biblioteca da Vila', displayName: 'Biblioteca Vila', logoUploadId };
  expect(patches).toEqual([
    { ...change, expectedUpdatedAt: approved.updatedAt },
    { ...change, expectedUpdatedAt: nextVersion },
  ]);
});

test('staff cannot access the administration profile editor', async ({ page }) => {
  await sessionAs(page, 'STAFF');
  await page.goto(detailPath);
  await expect(page.getByRole('heading', { name: 'Acesso restrito' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Editar perfil da instituição' })).toHaveCount(0);
});
