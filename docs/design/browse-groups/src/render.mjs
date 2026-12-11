// Renders mock/base.html#<opt>-<state> at 440x956 @3x, dark, hidden WebKit.
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const require = createRequire('C:/Users/pokem/dev/tachinovel-v2-media/package.json');
const { webkit } = require('playwright-core');
const [, , mockDir, outDir, ...jobs] = process.argv;
const browser = await webkit.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 440, height: 956 }, deviceScaleFactor: 3, colorScheme: 'dark', isMobile: true, hasTouch: true });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('PAGEERROR', String(e)));
for (const job of jobs) {
  const [hash, name] = job.split('=');
  await page.goto('about:blank');
  await page.goto(pathToFileURL(path.join(mockDir, 'base.html')).href + '#' + hash);
  await page.waitForFunction(() => document.documentElement.dataset.mkReady === '1', null, { timeout: 10000 });
  await page.waitForTimeout(900);
  await page.screenshot({ path: path.join(outDir, name + '.png') });
  console.log('ok', name);
}
await browser.close();
