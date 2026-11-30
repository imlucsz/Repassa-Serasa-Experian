// Run from the frontend root with an API-mode production dist directory.
import { chromium } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { preview } from 'vite';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { admin, approved, auditEvent, material, page as pageOf } from '../../../../tests/browser/admin-fixtures.mjs';

const [label, dist = 'dist'] = process.argv.slice(2);
if (!['before', 'after'].includes(label)) throw Error('Expected before or after');
const out = 'docs/repassa/evidence/ux-07';
mkdirSync(out, { recursive: true });
const csp = JSON.parse(readFileSync('vercel.json')).headers[0].headers.find(h => h.key === 'Content-Security-Policy').value;
const server = await preview({
  configFile: false,
  build: { outDir: resolve(dist) },
  preview: { host: '127.0.0.1', port: 4397, strictPort: true, headers: { 'Content-Security-Policy': csp } },
});
const browser = await chromium.launch();
const report = [];
try {
  for (const width of [320, 390, 768, 1440]) {
    for (const route of ['/', '/instituicao/estoque', '/instituicao/recebimentos', '/admin/auditoria']) {
      const context = await browser.newContext({ locale: 'pt-BR', viewport: { width, height: width === 1440 ? 900 : 844 } });
      const page = await context.newPage();
      const isAdmin = route.startsWith('/admin');
      const isHome = route === '/';
      const unit = material.institution;
      const titles = ['Atlas de geografia', 'Caderno de desenho', 'Geometria no cotidiano'];
      const items = titles.map((title, i) => ({
        ...material, title, id: '00000000-0000-4000-8000-00000000000' + i,
        imageUrl: i === 0 ? '/api/v1/uploads/' + material.id + '.webp' : null,
        category: i === 1 ? 'NOTEBOOK' : 'BOOK',
        status: route.endsWith('/recebimentos') ? 'PENDING_RECEIPT' : 'AVAILABLE',
        version: 0, updatedAt: material.createdAt, receivedAt: null, rejectReason: null,
      }));
      let directoryRequests = 0;
      await context.route('**/api/v1/**', async (request) => {
        const path = new URL(request.request().url()).pathname.slice('/api/v1'.length);
        if (path === '/auth/refresh') return isHome ? request.fulfill({ status: 401, json: {} }) :
          request.fulfill({ json: { accessToken: 'synthetic-fixture', expiresIn: 900, user: { ...admin, role: isAdmin ? 'ADMIN' : 'STAFF', displayName: 'Equipe de demonstração' } } });
        if (path === '/institutions') {
          directoryRequests++;
          return request.fulfill({ json: pageOf([unit, { ...unit, id: admin.id, name: 'Instituto de Leitura (teste)' }]) });
        }
        if (path === '/me/institutions') return request.fulfill({ json: pageOf([unit], 1, 50) });
        if (path === '/institutions/' + unit.id + '/materials') return request.fulfill({ json: pageOf(items, 1, 12) });
        if (path.startsWith('/uploads/')) return request.fulfill({ contentType: 'image/webp', path: 'public/brand/livros-mobile.webp' });
        if (path === '/admin/institutions') return request.fulfill({ json: pageOf([approved]) });
        if (path === '/admin/audit-events') return request.fulfill({ json: pageOf([label === 'before' ? auditEvent : {
          ...auditEvent, action: 'material.edit', materialId: material.id,
          actor: { id: admin.id, displayName: 'Equipe de demonstração' },
          institution: { id: unit.id, name: unit.name },
          material: { id: material.id, title: titles[0] }, reservation: null,
          details: { changedFields: ['title'], before: { title: 'Atlas' }, after: { title: titles[0] } },
        }]) });
        throw Error('Unexpected capture request ' + path);
      });
      await page.addInitScript(() => {
        window.metrics = { lcp: null, chapters: 0, csp: [] };
        new PerformanceObserver(list => {
          for (const entry of list.getEntries()) window.metrics.lcp = Math.round(entry.startTime);
        }).observe({ type: 'largest-contentful-paint', buffered: true });
        const bounds = Element.prototype.getBoundingClientRect;
        Element.prototype.getBoundingClientRect = function () {
          if (this.hasAttribute('data-chapter-index')) window.metrics.chapters++;
          return bounds.call(this);
        };
        addEventListener('securitypolicyviolation', e => window.metrics.csp.push(e.effectiveDirective));
      });
      await page.goto('http://127.0.0.1:4397' + route);
      await page.locator('main h1').first().waitFor();
      if (isHome) await page.locator('.cine-chapters').waitFor({ state: 'attached' });
      else if (isAdmin) await page.getByRole('table').first().waitFor();
      else await page.getByRole('heading', { name: titles[0] }).waitFor();
      await page.evaluate(() => document.fonts.ready);
      const result = { width, route };
      if (isHome) {
        await page.waitForTimeout(1100);
        result.initialDirectoryRequests = directoryRequests;
        result.heroLcpMs = await page.evaluate(() => metrics.lcp);
        result.scrollChapterReads = await page.evaluate(async () => {
          const start = metrics.chapters;
          const end = document.documentElement.scrollHeight - innerHeight;
          for (let i = 0; i <= 48; i++) {
            window.scrollTo({ top: end * i / 48, behavior: 'instant' });
            await new Promise(requestAnimationFrame);
          }
          return metrics.chapters - start;
        });
        if (label === 'after') await page.getByRole('heading', { name: unit.name }).waitFor();
        await page.locator(label === 'after' ? '.home-points' : '.cine-close').scrollIntoViewIfNeeded();
      }
      if (label === 'after' && !isHome) {
        if (isAdmin) {
          await page.locator('.audit-details summary').first().click();
          await page.getByRole('list', { name: 'Alterações registradas' }).scrollIntoViewIfNeeded();
        } else {
          await page.locator('.inst-list').scrollIntoViewIfNeeded();
          await page.getByRole('img', { name: 'Foto de ' + titles[0] }).waitFor();
        }
      }
      if (label === 'after' || width === 390 || width === 1440) {
        const name = isHome ? 'home' : route.split('/').pop();
        await page.screenshot({ type: 'jpeg', quality: 82, path: out + '/' + label + '-' + name + '-' + width + '.jpg' });
      }
      result.overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
      if (label === 'after') {
        async function violations(selector) {
          const audit = await new AxeBuilder({ page }).include(selector)
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
          return audit.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(n => n.target) }));
        }
        result.axe = await violations(isHome ? '.cine-close' : 'main');
        if (route === '/instituicao/estoque') {
          await page.getByRole('button', { name: /Editar material/ }).first().click();
          await page.getByRole('dialog').waitFor();
          result.editorAxe = await violations('dialog');
          await page.screenshot({ type: 'jpeg', quality: 82, path: out + '/after-edicao-' + width + '.jpg' });
        }
      }
      result.cspViolations = await page.evaluate(() => metrics.csp);
      report.push(result);
      await context.close();
    }
  }
  writeFileSync(out + '/' + label + '.json', JSON.stringify(report, null, 2) + '\n');
  if (report.some(r => r.overflow || r.cspViolations.length || r.axe?.length || r.editorAxe?.length))
    throw Error('Layout, accessibility or CSP check failed. See ' + label + '.json');
} finally {
  await browser.close();
  await server.close();
}
