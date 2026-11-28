import { chromium } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const { default: lighthouse } = await import(
  pathToFileURL(join(process.env.PERF_LH_DIR, 'core/index.js'))
);
const results = [];
for (let run = 0; run < 3; run++) {
  const browser = await chromium.launch({
    channel: 'chromium',
    args: ['--remote-debugging-port=4383', '--disable-background-networking'],
  });
  try {
    const { lhr } = await lighthouse('http://127.0.0.1:4382/', {
      port: 4383,
      onlyCategories: ['performance'],
      logLevel: 'error',
      formFactor: 'mobile',
      throttlingMethod: 'simulate',
      enableErrorReporting: false,
    });
    if (lhr.runtimeError || lhr.categories.performance.score === null)
      throw Error(JSON.stringify(lhr.runtimeError));
    results.push({
      version: lhr.lighthouseVersion,
      browser: browser.version(),
      score: lhr.categories.performance.score * 100,
      lcp: lhr.audits['largest-contentful-paint'].numericValue,
      cls: lhr.audits['cumulative-layout-shift'].numericValue,
      tbt: lhr.audits['total-blocking-time'].numericValue,
      mainThread: lhr.audits['mainthread-work-breakdown'].numericValue,
      warnings: lhr.runWarnings,
      throttling: lhr.configSettings.throttling,
    });
  } finally {
    await browser.close();
  }
}
writeFileSync(process.argv[2], JSON.stringify(results, null, 2) + '\n');
