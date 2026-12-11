// Renders mockup pages in hidden WebKit at 440x956 @3x. usage:
//   node render.mjs <page.html> <outDir> <hash>=<name> ...      (screens)
//   BOARD=1 node render.mjs board.html <outDir> <query>=<name>  (boards; viewport from the page)
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const require = createRequire('C:/Users/pokem/dev/tachinovel-v2-media/package.json');
const { webkit } = require('playwright-core');
const [, , pageFile, outDir, ...jobs] = process.argv;
const board = !!process.env.BOARD;
const browser = await webkit.launch({ headless: true });
const ctx = await browser.newContext(board
  ? { viewport: { width: 1500, height: 1100 }, deviceScaleFactor: 2 }
  : { viewport: { width: 440, height: 956 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('PAGEERROR', String(e)));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text()); });
const base = pathToFileURL(path.resolve(pageFile)).href;
for (const job of jobs) {
  const i = job.lastIndexOf('=');
  const hash = job.slice(0, i), name = job.slice(i + 1);
  await page.goto('about:blank');
  await page.goto(board ? base + '?' + hash : base + '#' + hash);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 20000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  if (board) {
    const sz = await page.evaluate(() => ({ w: document.body.scrollWidth, h: document.body.scrollHeight }));
    await page.setViewportSize({ width: sz.w, height: sz.h });
    await page.waitForTimeout(300);
  }
  await page.screenshot({ path: path.join(outDir, name + '.png') });
  console.log('ok', name);
}
await browser.close();
