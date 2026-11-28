import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const label = process.argv[2];
if (!['before', 'after'].includes(label))
  throw Error('Expected before or after');
const base = 'http://127.0.0.1:' + (process.argv[3] ?? '4382');
const browser = await chromium.launch({ channel: 'chromium' });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.addInitScript(() => {
    const native = window.requestAnimationFrame.bind(window);
    window.frameCount = 0;
    window.requestAnimationFrame = (callback) =>
      native((t) => {
        window.frameCount++;
        callback(t);
      });
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 100,
    downloadThroughput: 400000,
    uploadThroughput: 187500,
  });
  const photoTotals = () =>
    page.evaluate(() => {
      const photos = performance
        .getEntriesByType('resource')
        .filter((e) => e.name.includes('/uploads/'));
      return {
        requests: photos.length,
        payload: photos.reduce((sum, e) => sum + e.encodedBodySize, 0),
      };
    });
  const coldGrid = [];
  for (let run = 0; run < 3; run++) {
    await cdp.send('Network.clearBrowserCache');
    await page.goto(base + '/catalogo');
    await page.locator('.material-grid').waitFor();
    await page.waitForFunction(
      () => document.querySelector('.material-grid img')?.naturalWidth > 0,
    );
    await page.waitForLoadState('networkidle');
    coldGrid.push(await photoTotals());
    if (run === 0) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({
        path:
          'docs/repassa/evidence/perf-02/screenshots/' +
          label +
          '-grid-390.png',
      });
    }
  }
  await page.locator('.material-grid li').last().scrollIntoViewIfNeeded();
  await page.waitForFunction(() => {
    const photos = [...document.querySelectorAll('.material-grid img')];
    const last = photos.at(-1);
    return last?.complete && last.naturalWidth > 0 &&
      performance.getEntriesByName(last.currentSrc).length > 0 &&
      photos.every(img => !img.getBoundingClientRect().height || img.complete);
  });
  await page.waitForLoadState('networkidle');
  const gridAfterJump = await photoTotals();
  await page.goto(base + '/catalogo?vista=estante');
  const shelf = page.locator('.book-shelf');
  await shelf.waitFor();
  await shelf.scrollIntoViewIfNeeded();
  await page.waitForLoadState('networkidle');
  const events = [];
  cdp.on('Tracing.dataCollected', ({ value }) => events.push(...value));
  const done = new Promise((resolve) =>
    cdp.once('Tracing.tracingComplete', resolve),
  );
  await cdp.send('Tracing.start', {
    categories: 'devtools.timeline',
    options: 'record-as-much-as-possible',
  });
  await shelf.press('ArrowRight');
  await page.waitForTimeout(1300);
  await cdp.send('Tracing.end');
  await done;
  writeFileSync(
    join(tmpdir(), 'perf02-shelf-' + label + '.json.gz'),
    gzipSync(JSON.stringify({ traceEvents: events })),
  );
  const activity = Object.fromEntries(
    ['FireAnimationFrame', 'Layout', 'Paint', 'UpdateLayoutTree'].map(
      (name) => {
        const slices = events.filter((e) => e.name === name && e.ph === 'X');
        return [
          name,
          {
            count: slices.length,
            ms: slices.reduce((n, e) => n + e.dur / 1000, 0),
          },
        ];
      },
    ),
  );
  // A short viewport makes it possible to leave the moving shelf in one scroll.
  await page.setViewportSize({ width: 390, height: 480 });
  await shelf.press('ArrowRight');
  const leaving = await page.evaluate(() => {
    scrollTo({ top: 0, behavior: 'instant' });
    return {
      start: frameCount,
      stageBelowFold:
        document.querySelector('.book-stage').getBoundingClientRect().top >=
        innerHeight,
    };
  });
  await page.waitForTimeout(1300);
  const settled = await page.evaluate(() => frameCount);
  await page.waitForTimeout(600);
  const idle = (await page.evaluate(() => frameCount)) - settled;
  await page.getByRole('button', { name: 'Grade', exact: true }).click();
  await page.locator('.material-grid').waitFor();
  await cdp.send('HeapProfiler.collectGarbage');
  const result = {
    coldGrid,
    gridAfterJump,
    activity,
    leaving,
    offscreenFrames: settled - leaving.start,
    idle,
    shelvesAfterUnmount: await shelf.count(),
    postGc: await cdp.send('Memory.getDOMCounters'),
  };
  writeFileSync(
    'docs/repassa/evidence/perf-02/shelf-' + label + '.json',
    JSON.stringify(result, null, 2) + '\n',
  );
  console.log(result);
} finally {
  await browser.close();
}
