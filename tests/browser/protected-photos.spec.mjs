import { expect, test } from '@playwright/test';
import { material, member, page as pageOf } from './admin-fixtures.mjs';
import { north, south } from './staff-fixtures.mjs';

test('protected photos revalidate on remount and release bytes across logout and account changes', async ({ page }) => {
  const photoPath = '/api/v1/uploads/' + material.id + '.webp';
  const donation = {
    ...material, institution: north, imageUrl: photoPath, status: 'PENDING_RECEIPT',
    version: 0,
    updatedAt: material.createdAt, receivedAt: null, rejectReason: null,
  };
  let account = 1;
  let authorized = true;
  const reads = [];
  await page.addInitScript(() => {
    window.releasedPhotos = [];
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = url => {
      window.releasedPhotos.push(url);
      return revoke(url);
    };
  });
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname.slice('/api/v1'.length);
    if (path === '/auth/refresh' || path === '/auth/login') {
      if (path.endsWith('/login')) account = 2;
      return route.fulfill({ json: {
        accessToken: 'fixture-' + account, expiresIn: 900,
        user: { id: account === 1 ? member.userId : south.id, role: 'STAFF',
          displayName: 'Equipe de teste', email: 'equipe@example.invalid' },
      } });
    }
    if (path === '/auth/logout') return route.fulfill({ status: 204 });
    expect(route.request().headers().authorization).toBe('Bearer fixture-' + account);
    if (path === '/me/institutions')
      return route.fulfill({ json: pageOf(account === 1 ? [north, south] : [south], 1, 50) });
    if (path === '/institutions/' + north.id + '/materials')
      return route.fulfill({ json: pageOf([donation], 1, 12) });
    if (path === '/institutions/' + south.id + '/materials')
      return route.fulfill({ json: pageOf([], 1, 12) });
    expect('/api/v1' + path).toBe(photoPath);
    reads.push(account);
    return authorized
      ? route.fulfill({ path: 'public/brand/livros-mobile.webp', contentType: 'image/webp' })
      : route.fulfill({ status: 404, json: {} });
  });
  await page.goto('/instituicao/estoque');
  const photo = page.getByRole('img', { name: 'Foto de ' + donation.title });
  await expect(photo).toBeVisible();
  const first = await photo.getAttribute('src');
  expect(first).toMatch(/^blob:/);
  const institution = page.getByLabel('Instituição', { exact: true });
  await institution.selectOption(south.id);
  await expect(photo).toHaveCount(0);
  await expect.poll(() => page.evaluate(url => window.releasedPhotos.includes(url), first)).toBe(true);
  authorized = false;
  await institution.selectOption(north.id);
  const row = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: donation.title }) });
  await expect(row.locator('.material-jacket')).toBeVisible();
  await expect.poll(() => reads.length).toBe(2);
  await expect(photo).toHaveCount(0);
  authorized = true;
  await institution.selectOption(south.id);
  await expect(row).toHaveCount(0);
  await institution.selectOption(north.id);
  await expect(photo).toBeVisible();
  const last = await photo.getAttribute('src');
  await page.getByRole('button', { name: 'Sair' }).click();
  await expect(photo).toHaveCount(0);
  await expect.poll(() => page.evaluate(url => window.releasedPhotos.includes(url), last)).toBe(true);
  await page.getByLabel('E-mail').fill('segunda@example.invalid');
  await page.getByLabel('Senha', { exact: true }).fill('synthetic-session');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sair' })).toBeVisible();
  await expect(photo).toHaveCount(0);
  expect(reads).toEqual([1, 1, 1]);
});
