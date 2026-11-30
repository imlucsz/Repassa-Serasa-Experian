import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { withLab } from '../ux-07/integration/lab.mjs';

const backend = process.argv[2];
if (!backend) throw new Error('Pass the absolute path to the built institution-profile backend.');
const output = resolve('docs/repassa/evidence/ux-07-partners');
const firstImage = resolve('public/brand/livros-mobile.webp');
const secondImage = resolve('public/brand/repassa.webp');
const orgName = 'Biblioteca Comunitária da Praça';
const orgShortName = 'Biblioteca Praça';
const updatedName = 'Biblioteca Cultural da Praça';
const updatedShortName = 'Biblioteca Cultural';
const publicAddress = 'Rua de Teste, 19';
await mkdir(output, { recursive: true });

await withLab(backend, async ({ origin, postgres, people, password }) => {
  const browser = await chromium.launch();
  const results = [];
  const record = text => { results.push(text); console.log(text); };
  try {
    async function login(person, to, width) {
      const page = await browser.newPage({ locale: 'pt-BR', viewport: { width, height: 900 } });
      await page.goto(origin + '/entrar?returnTo=' + encodeURIComponent(to));
      await page.getByLabel('E-mail').fill(person.email);
      await page.getByLabel('Senha', { exact: true }).fill(password);
      await page.getByRole('button', { name: 'Entrar', exact: true }).click();
      await expect(page).toHaveURL(origin + to);
      return page;
    }

    const student = await login(people.Doador, '/instituicoes/nova', 390);
    await student.getByLabel('Nome da instituição').fill(orgName);
    await student.getByLabel('Nome no carrossel (opcional)').fill(orgShortName);
    await student.getByLabel('Endereço público').fill(publicAddress);
    await student.getByLabel('Instruções de retirada').fill('Entregar na recepção.');
    await student.getByLabel('Logo ou foto de perfil (opcional)').setInputFiles(firstImage);
    const preview = student.locator('.institution-mark img');
    await expect(preview).toHaveAttribute('src', /^blob:/);
    await preview.scrollIntoViewIfNeeded();
    await expect.poll(() => preview.evaluate(element => element.naturalWidth)).toBeGreaterThan(0);
    await student.screenshot({ path: resolve(output, 'cadastro-390.jpg'), type: 'jpeg' });
    const register = student.waitForResponse(response => response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/institutions');
    await student.getByRole('button', { name: 'Enviar para análise' }).click();
    const registration = await register;
    assert.equal(registration.status(), 201);
    const created = await registration.json();
    await expect(student.getByRole('status')).toContainText('Cadastro enviado para análise');
    const readLogo = href => fetch(origin + href);
    assert.equal((await readLogo(created.logoUrl)).status, 404);
    record('Authenticated registration stored the logo without making it public before approval.');

    const admin = await login(people.Admin, '/admin/instituicoes/' + created.id, 1440);
    await expect(admin.getByRole('heading', { name: orgName, exact: true })).toBeVisible();
    await expect(admin.locator('.institution-profile-heading img')).toHaveAttribute('src', /^blob:/);
    await admin.getByRole('button', { name: 'Editar perfil da instituição' }).click();
    const dialog = admin.getByRole('dialog', { name: 'Editar perfil da instituição' });
    await dialog.getByLabel('Nome da instituição').fill(updatedName);
    await dialog.getByLabel('Nome no carrossel (opcional)').fill(updatedShortName);
    await dialog.getByLabel('Logo ou foto de perfil (opcional)').setInputFiles(secondImage);
    await admin.screenshot({ path: resolve(output, 'edicao-1440.jpg'), type: 'jpeg' });
    const patch = admin.waitForResponse(response => response.request().method() === 'PATCH' &&
      new URL(response.url()).pathname === '/api/v1/admin/institutions/' + created.id);
    await dialog.getByRole('button', { name: 'Salvar alterações' }).click();
    const edit = await patch;
    assert.equal(edit.status(), 200);
    const updated = await edit.json();
    assert.notEqual(updated.logoUrl, created.logoUrl);
    await expect(admin.getByRole('heading', { name: updatedName, exact: true })).toBeVisible();
    assert.equal((await readLogo(updated.logoUrl)).status, 404);
    record('Admin renamed the pending institution, set a shorter name, and replaced the private logo.');

    const staff = await login(people.Equipe, '/admin/instituicoes/' + created.id, 390);
    await expect(staff.getByRole('heading', { name: 'Acesso restrito' })).toBeVisible();
    await admin.getByRole('button', { name: 'Aprovar', exact: true }).click();
    await admin.getByRole('button', { name: 'Aprovar instituição', exact: true }).click();
    await expect.poll(async () => (await readLogo(updated.logoUrl)).status).toBe(200);
    assert.equal((await readLogo(created.logoUrl)).status, 404);
    record('Approval published the replacement logo. Staff access to the admin editor was denied.');

    for (const width of [390, 1440]) {
      const page = await browser.newPage({ locale: 'pt-BR', viewport: { width, height: 900 } });
      await page.goto(origin);
      const partners = page.getByRole('region', { name: 'Quem são nossos parceiros?' });
      await partners.scrollIntoViewIfNeeded();
      await expect(partners.getByRole('heading', { name: updatedShortName })).toBeVisible();
      const image = partners.locator('img');
      await expect.poll(() => image.evaluate(element => element.naturalWidth)).toBeGreaterThan(0);
      await expect(partners).not.toContainText(updatedName);
      await expect(partners).not.toContainText(publicAddress);
      await expect(partners).not.toContainText('Entregar na recepção.');
      await page.screenshot({ path: resolve(output, 'home-' + width + '.jpg'), type: 'jpeg' });
      await page.close();
    }
    record('Home displayed the approved logo and short name at 390 and 1440 px.');

    await admin.getByRole('button', { name: 'Editar perfil da instituição' }).click();
    await dialog.getByRole('button', { name: 'Remover logo' }).click();
    await dialog.getByRole('button', { name: 'Salvar alterações' }).click();
    await expect(admin.getByRole('status')).toHaveText('Perfil da instituição atualizado.');
    assert.equal((await readLogo(updated.logoUrl)).status, 404);
    record('Removing the logo revoked the old anonymous image URL.');
    await writeFile(resolve(output, 'integration.json'), JSON.stringify({
      postgres, browser: browser.version(), results,
    }, null, 2) + '\n');
  } finally {
    await browser.close();
  }
});
