// Local positive-path compatibility smoke, using the exact CSP from vercel.json.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, expect } from '@playwright/test';

const mode = process.argv[2];
if (!['report-only', 'enforce'].includes(mode))
  throw Error('Expected report-only or enforce');
const config = JSON.parse(readFileSync('vercel.json'));
const rule = config.headers.find((rule) =>
  rule.headers.some((header) => header.key === 'X-Frame-Options'),
);
const csp = rule.headers.find((header) =>
  header.key.startsWith('Content-Security-Policy'),
).value;
const base = 'http://127.0.0.1:4382';
const browser = await chromium.launch({ channel: 'chromium' });
try {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    reducedMotion: 'reduce',
  });
  const violations = [];
  await page.exposeFunction('recordDirective', (directive) =>
    violations.push(directive),
  );
  await page.addInitScript(() =>
    addEventListener('securitypolicyviolation', (e) =>
      window.recordDirective(e.effectiveDirective),
    ),
  );
  if (mode === 'report-only') {
    await page.route(base + '/**', async (route) => {
      if (route.request().resourceType() !== 'document')
        return route.fallback();
      const original = await route.fetch();
      const headers = { ...original.headers() };
      delete headers['content-security-policy'];
      headers['content-security-policy-report-only'] =
        csp + '; report-uri /perf02-csp-report';
      return route.fulfill({ response: original, headers });
    });
    await page.route('**/perf02-csp-report', (route) =>
      route.fulfill({ status: 204 }),
    );
  }
  const response = await page.goto(base);
  const field =
    mode === 'enforce'
      ? 'content-security-policy'
      : 'content-security-policy-report-only';
  assert.ok(response.headers()[field]?.startsWith(csp));
  assert.equal(response.headers()['x-frame-options'], 'DENY');
  const video = page.locator('video');
  await page.getByRole('button', { name: 'Assistir ao filme' }).click();
  await expect
    .poll(() => video.evaluate((el) => el.currentTime))
    .toBeGreaterThan(0);
  await expect
    .poll(() => video.evaluate((el) => el.textTracks[0]?.cues?.length))
    .toBe(7);
  await page.route('**/*.mp4', (route) => route.abort());
  await page.reload();
  await page.getByRole('button', { name: 'Assistir ao filme' }).click();
  await expect(
    page.getByRole('link', { name: 'Assistir no YouTube' }),
  ).toHaveAttribute('href', 'https://www.youtube.com/shorts/J7nbqsq0bmU');
  await page.getByRole('link', { name: 'Encontrar um material' }).click();
  await expect(page.locator('.material-grid')).toBeVisible();
  await page.getByRole('button', { name: 'Estante', exact: true }).click();
  await page.locator('.book-shelf').press('ArrowRight');
  await expect(page.locator('.shelf-caption h2')).toHaveText(
    'Caderno de estudo 2',
  );
  await expect
    .poll(() =>
      page
        .locator('.shelf-book[data-photo-ready] .jacket-photo')
        .first()
        .evaluate((img) => img.naturalWidth),
    )
    .toBeGreaterThan(0);
  await page.route('**/api/v1/auth/login', (route) =>
    route.fulfill({
      json: {
        user: {
          id: '00000000-0000-4000-8000-000000000100',
          role: 'STUDENT',
          displayName: 'Teste',
          email: 'lab@example.invalid',
        },
        accessToken: 'synthetic-fixture',
        expiresIn: 900,
      },
    }),
  );
  await page.goto(base + '/entrar');
  await page.getByLabel('E-mail', { exact: true }).fill('lab@example.invalid');
  await page
    .locator('[autocomplete="current-password"]')
    .fill('local-fixture-only');
  await page.locator('button[type=submit]').click();
  await expect(page.getByRole('button', { name: 'Sair' })).toBeVisible();
  await page
    .getByRole('link', { name: 'Doar material', exact: true })
    .first()
    .click();
  const png = await page.request.get(
    base + '/api/v1/uploads/00000000-0000-4000-8000-000000000001.png',
  );
  await page
    .locator('input[type=file]')
    .setInputFiles({
      name: 'local.png',
      mimeType: 'image/png',
      buffer: await png.body(),
    });
  await expect
    .poll(() =>
      page.locator('img[src^="blob:"]').evaluate((el) => el.naturalWidth),
    )
    .toBeGreaterThan(0);
  assert.deepEqual(violations, []);
  console.log(
    mode +
      ': film, 7 cues, fallback link, grid, shelf, login and local blob preview passed; 0 CSP events',
  );
} finally {
  await browser.close();
}
