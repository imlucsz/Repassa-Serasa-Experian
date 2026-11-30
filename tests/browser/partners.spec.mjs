import { expect, test } from '@playwright/test';

const points = ['Biblioteca da Praça', 'Instituto do Vale', 'Centro de Leitura'].map((name, i) => ({
  id: '46ad2292-14a0-4648-a61a-00000000000' + i,
  name,
  publicAddress: 'Praça das Letras, ' + (i + 1),
  pickupInstructions: 'Consulte a recepção.',
}));

const directory = (page) => page.getByRole('region', { name: 'Quem são nossos parceiros?' });
const pageOf = (items) => ({ items, total: items.length, page: 1, pageSize: 50 });

async function publicApi(page, list) {
  const requests = [];
  await page.route('**/api/v1/**', async (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname === '/api/v1/auth/refresh') return route.fulfill({ status: 401, json: {} });
    requests.push(pathname);
    if (pathname === '/api/v1/institutions') {
      expect(route.request().headers().authorization).toBeUndefined();
      return list(route, searchParams);
    }
    if (pathname === '/api/v1/materials') return route.fulfill({ json: pageOf([]) });
    return route.fulfill({ status: 403, json: {} });
  });
  return requests;
}

test('partner identity uses the uploaded logo and short name without displaying operational details', async ({ page }) => {
  const point = {
    ...points[0], displayName: 'Biblioteca Praça',
    logoUrl: '/api/v1/uploads/46ad2292-14a0-4648-a61a-000000000009.webp',
  };
  await publicApi(page, route => route.fulfill({ json: pageOf([point]) }));
  await page.route('**' + point.logoUrl, route => route.fulfill({
    path: 'public/brand/livros-mobile.webp', contentType: 'image/webp',
  }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const section = directory(page);
  await section.scrollIntoViewIfNeeded();
  const name = section.getByRole('heading', { name: point.displayName });
  const image = section.locator('img');
  await expect(name).toBeVisible();
  await expect.poll(() => image.evaluate(element => element.naturalWidth)).toBeGreaterThan(0);
  expect((await image.boundingBox()).y).toBeLessThan((await name.boundingBox()).y);
  await expect(section).not.toContainText(point.name);
  await expect(section).not.toContainText(point.publicAddress);
  await expect(section).not.toContainText(point.pickupInstructions);
});

test('directory waits until the closing section and handles zero public institutions', async ({ page }) => {
  let finish;
  const response = new Promise((resolve) => { finish = resolve; });
  const requests = await publicApi(page, async (route) => {
    await response;
    return route.fulfill({ json: pageOf([]) });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeInViewport();
  expect(requests).toEqual([]);
  const section = directory(page);
  await section.scrollIntoViewIfNeeded();
  await expect(section.getByRole('status')).toHaveText('Consultando instituições…');
  finish();
  await expect(section.getByRole('status')).toHaveText(/Nenhuma instituição parceira/);
  await expect(section.getByRole('link')).toHaveCount(0);
  await expect(section.getByRole('button')).toHaveCount(0);
  expect(requests).toEqual(['/api/v1/institutions']);
});

test('an inaccessible directory offers a retry and shows only the returned active point', async ({ page }) => {
  let attempt = 0;
  const requests = await publicApi(page, (route) => ++attempt === 1
    ? route.fulfill({ status: 403, json: {} })
    : route.fulfill({ json: pageOf([points[0]]) }));
  await page.goto('/');
  const section = directory(page);
  await section.scrollIntoViewIfNeeded();
  await expect(section.getByRole('status')).toHaveText(/Não foi possível consultar/);
  await expect(section.getByRole('link')).toHaveCount(0);
  await section.getByRole('button', { name: 'Tentar novamente' }).press('Enter');
  await expect(section.getByRole('heading', { name: points[0].name })).toBeVisible();
  await expect(section.getByRole('heading', { level: 3 })).toBeFocused();
  await expect(section.getByRole('button')).toHaveCount(0);
  await expect(section).not.toContainText(points[0].publicAddress);
  // This second point is absent from the public response (e.g. after deactivation).
  await expect(section).not.toContainText(points[1].name);
  expect(requests).toEqual(['/api/v1/institutions', '/api/v1/institutions']);
  await section.getByRole('link').click();
  await expect(page).toHaveURL('/catalogo?institutionId=' + points[0].id);
  await expect(page.locator('select[name="institutionId"]')).toHaveValue(points[0].id);
});

test('manual arrows and scoped keyboard navigation follow the public results in reduced motion', async ({ page }) => {
  await page.clock.install();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await publicApi(page, (route) => route.fulfill({ json: pageOf(points) }));
  await page.goto('/');
  const section = directory(page);
  await section.scrollIntoViewIfNeeded();
  const track = section.getByRole('group', { name: 'Instituições cadastradas' });
  const previous = section.getByRole('button', { name: 'Instituição anterior' });
  const next = section.getByRole('button', { name: 'Próxima instituição' });
  await expect(previous).toBeDisabled();
  await expect(section.getByRole('button', { name: 'Iniciar rotação automática' })).toBeVisible();
  await page.clock.runFor(6_100);
  await expect(section.getByRole('heading', { level: 4 })).toHaveText(points[0].name);
  await next.click();
  await expect(section.getByRole('status')).toContainText(points[1].name);
  await track.focus();
  await track.press('End');
  await expect(next).toBeDisabled();
  await expect(section.getByRole('heading', { level: 4 })).toHaveText(points[2].name);
  await expect(section.getByRole('link')).toHaveAttribute('href', '/catalogo?institutionId=' + points[2].id);
  await track.press('ArrowLeft');
  await expect(section.getByRole('status')).toContainText('2 de 3');
  await track.press('Home');
  await expect(previous).toBeDisabled();
  await track.press('ArrowRight');
  await expect(track).toBeFocused();
  await expect(section.getByRole('status')).toContainText('2 de 3');
  expect(await section.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
});

test('autoplay advances, loops and can be paused and restarted', async ({ page }) => {
  await page.clock.install();
  await publicApi(page, route => route.fulfill({ json: pageOf(points) }));
  await page.goto('/');
  const section = directory(page);
  const slide = section.getByRole('heading', { level: 4 });
  const pause = section.getByRole('button', { name: 'Pausar rotação automática' });
  const play = section.getByRole('button', { name: 'Iniciar rotação automática' });
  await section.scrollIntoViewIfNeeded();
  await expect(slide).toBeInViewport();
  await expect(pause).toBeVisible();
  await expect(section.getByRole('status')).toHaveAttribute('aria-live', 'off');
  for (const index of [1, 2, 0]) {
    await page.clock.runFor(6_100);
    await expect(slide).toHaveText(points[index].name);
  }
  await pause.click();
  await page.mouse.move(0, 0);
  await expect(section.getByRole('status')).toHaveAttribute('aria-live', 'polite');
  await page.clock.runFor(6_100);
  await expect(slide).toHaveText(points[0].name);
  await play.click();
  await page.mouse.move(0, 0);
  await page.clock.runFor(6_100);
  await expect(slide).toHaveText(points[1].name);
});

test('autoplay waits while hovered or offscreen and stops on keyboard entry', async ({ page }) => {
  await page.clock.install();
  await publicApi(page, route => route.fulfill({ json: pageOf(points) }));
  await page.goto('/');
  const section = directory(page);
  const slide = section.getByRole('heading', { level: 4 });
  await section.scrollIntoViewIfNeeded();
  await expect(slide).toBeInViewport();
  await slide.hover();
  await page.clock.runFor(6_100);
  await expect(slide).toHaveText(points[0].name);
  await page.mouse.move(0, 0);
  await page.evaluate(() => scrollTo(0, 0));
  await expect(slide).not.toBeInViewport();
  await page.clock.runFor(6_100);
  await expect(slide).toHaveText(points[0].name);

  await section.scrollIntoViewIfNeeded();
  await section.getByRole('heading', { level: 3 }).focus();
  await page.keyboard.press('Tab');
  await expect(section.getByRole('button', { name: 'Iniciar rotação automática' })).toBeFocused();
  await page.clock.runFor(6_100);
  await expect(slide).toHaveText(points[0].name);
});

test.describe('touch directory', () => {
  test.use({ viewport: { width: 320, height: 700 }, hasTouch: true, isMobile: true });

  test('native horizontal swipe selects the next public institution without overflowing the page', async ({ page }) => {
    await publicApi(page, (route) => route.fulfill({ json: pageOf(points) }));
    await page.goto('/');
    const section = directory(page);
    await section.scrollIntoViewIfNeeded();
    const track = section.getByRole('group', { name: 'Instituições cadastradas' });
    await track.scrollIntoViewIfNeeded();
    const box = await track.boundingBox();
    const y = Math.round(box.y + box.height / 2);
    const start = Math.round(box.x + box.width * .9);
    const session = await page.context().newCDPSession(page);
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: start, y }] });
    for (let step = 1; step <= 8; step += 1) {
      const x = Math.round(start - box.width * .1 * step);
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(section.getByRole('heading', { level: 4 })).toHaveText(points[1].name);
    await expect(section.getByRole('link')).toHaveAttribute('href', '/catalogo?institutionId=' + points[1].id);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
});
