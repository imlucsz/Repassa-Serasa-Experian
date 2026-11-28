import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const label = process.argv[2];
if (!['before', 'after'].includes(label))
  throw Error('Expected before or after');
const output = 'docs/repassa/evidence/perf-02';
const base = 'http://127.0.0.1:4382';
const browser = await chromium.launch({ channel: 'chromium' });
const browserCdp = await browser.newBrowserCDPSession();
const { gpu } = await browserCdp.send('SystemInfo.getInfo');
const results = {
  browser: browser.version(),
  gpu: gpu.devices.map((d) => d.deviceString),
  bundles: {},
  runs: [],
};
for (const ext of ['js', 'css']) {
  const files = readdirSync('dist/assets')
    .filter((f) => f.endsWith('.' + ext))
    .map((f) => readFileSync(join('dist/assets', f)));
  results.bundles[ext] = {
    count: files.length,
    bytes: files.reduce((s, f) => s + f.length, 0),
    gzip: files.reduce((s, f) => s + gzipSync(f).length, 0),
  };
}
mkdirSync(join(output, 'screenshots'), { recursive: true });
function instrument() {
  window.lab = {
    frames: 0,
    reads: 0,
    commits: 0,
    scrolls: 0,
    events: [],
    violations: [],
  };
  // Count React root commits without enabling profiling or changing application code.
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    inject: () => 1,
    onCommitFiberRoot: () => lab.commits++,
    onCommitFiberUnmount() {},
  };
  const bounds = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function () {
    if (this.hasAttribute('data-chapter-index')) lab.reads++;
    return bounds.call(this);
  };
  addEventListener('scroll', () => lab.scrolls++, { passive: true });
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) =>
    raf((t) => {
      lab.frames++;
      cb(t);
    });
  new PerformanceObserver((list) =>
    lab.events.push(
      ...list
        .getEntries()
        .filter((e) => e.interactionId)
        .map((e) => e.duration),
    ),
  ).observe({ type: 'event', durationThreshold: 16 });
  addEventListener('securitypolicyviolation', (e) =>
    lab.violations.push(e.effectiveDirective),
  );
}
async function sample(page) {
  return page.evaluate(() => {
    const photos = performance
      .getEntriesByType('resource')
      .filter((e) => e.name.includes('/uploads/'));
    return {
      photos: photos.length,
      photoBytes: photos.reduce((n, e) => n + e.encodedBodySize, 0),
      transferBytes: photos.reduce((n, e) => n + e.transferSize, 0),
      images: document.images.length,
      heap: performance.memory.usedJSHeapSize,
      ...structuredClone(lab),
    };
  });
}
async function captureTrace(cdp, action, path) {
  const events = [];
  cdp.on('Tracing.dataCollected', ({ value }) => events.push(...value));
  const done = new Promise((resolve) =>
    cdp.once('Tracing.tracingComplete', resolve),
  );
  await cdp.send('Tracing.start', {
    categories: 'devtools.timeline,blink.user_timing',
    options: 'record-as-much-as-possible',
  });
  await action();
  await cdp.send('Tracing.end');
  await done;
  writeFileSync(
    join(tmpdir(), path),
    gzipSync(JSON.stringify({ traceEvents: events })),
  );
  return Object.fromEntries(
    [
      'Layout',
      'UpdateLayoutTree',
      'FunctionCall',
      'Paint',
      'FireAnimationFrame',
    ].map((name) => {
      const finished = events.filter((e) => e.name === name && e.ph === 'X');
      return [
        name,
        {
          count: finished.length,
          ms: finished.reduce((n, e) => n + e.dur / 1000, 0),
        },
      ];
    }),
  );
}
try {
  for (let i = 0; i < 3; i++) {
    for (const width of [1440, 390]) {
      const context = await browser.newContext({
        viewport: { width, height: width === 390 ? 844 : 900 },
        locale: 'pt-BR',
      });
      await context.addInitScript(instrument);
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      if (width === 390) {
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        await cdp.send('Network.enable');
        await cdp.send('Network.emulateNetworkConditions', {
          offline: false,
          latency: 100,
          downloadThroughput: 400000,
          uploadThroughput: 187500,
        });
      }
      const row = { i, width };
      const shot = async (name) => {
        if (i === 0)
          await page.screenshot({
            path: join(
              output,
              'screenshots',
              label + '-' + name + '-' + width + '.png',
            ),
          });
      };
      await page.goto(base);
      await page.locator('.cine-chapters').waitFor({ state: 'attached' });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(1600);
      await shot('home');
      const start = await sample(page);
      row.homeTrace = await captureTrace(
        cdp,
        () =>
          page.evaluate(async () => {
            const end = document.documentElement.scrollHeight - innerHeight;
            // Use the native scheduler captured by our wrapper; the 97 driver callbacks
            // are outside the shelf idle windows.
            for (let step = 0; step <= 96; step++) {
              scrollTo({
                top: (end * (step <= 48 ? step : 96 - step)) / 48,
                behavior: 'instant',
              });
              await new Promise(requestAnimationFrame);
            }
          }),
        'perf02-' + label + '-' + width + '-' + i + '.json.gz',
      );
      const finish = await sample(page);
      row.home = {
        scrolls: finish.scrolls - start.scrolls,
        reads: finish.reads - start.reads,
        commits: finish.commits - start.commits,
        filmRequests: await page.evaluate(
          () =>
            performance
              .getEntriesByType('resource')
              .filter((e) => e.name.includes('.mp4')).length,
        ),
        violations: finish.violations,
      };
      await page.goto(base + '/catalogo?vista=estante');
      const shelf = page.locator('.book-shelf');
      await shelf.waitFor();
      await page.waitForLoadState('networkidle');
      await page.evaluate(() => document.fonts.ready);
      row.shelf = await sample(page);
      await shot('shelf');
      await page.waitForTimeout(600);
      row.idleFrames = (await sample(page)).frames - row.shelf.frames;
      await shelf.focus();
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(1300);
      row.moved = await sample(page);
      row.caption = await page.locator('.shelf-caption h2').textContent();
      await page.getByRole('button', { name: 'Grade', exact: true }).click();
      await page.locator('.material-grid').waitFor();
      await page.waitForLoadState('networkidle');
      row.grid = await sample(page);
      const removed = await sample(page);
      await page.waitForTimeout(600);
      row.afterUnmount = {
        shelves: await shelf.count(),
        idleFrames: (await sample(page)).frames - removed.frames,
      };
      results.runs.push(row);
      console.log(
        label,
        i,
        width,
        row.home.reads,
        row.shelf.photos,
        row.shelf.photoBytes,
      );
      await context.close();
    }
  }
} finally {
  await browser.close();
}
writeFileSync(
  join(output, label + '.json'),
  JSON.stringify(results, null, 2) + '\n',
);
