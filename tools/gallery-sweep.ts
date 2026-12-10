// Gallery QA sweep (demo mode, never a real site): the real UI + core in WebKit against the synthetic galleries
// of tests/crawler/fake-gallery.ts. Every step asserts a result and saves a screenshot; exits 1 on any failure.
// npm run sweep:galleries [-- <out dir>] [--no-build]   (default out: .cache/gallery-sweep)
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildAll } from './build.ts';
import { CrawlEnv } from '../tests/crawler/env.ts';
import { galleryAdapter } from '../tests/crawler/fake-gallery.ts';

const root = path.resolve(import.meta.dirname, '..');
const out = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? path.join(root, '.cache', 'gallery-sweep');
mkdirSync(out, { recursive: true });
const www = path.join(root, '.cache', 'galsweep-www');
if (!process.argv.includes('--no-build')) await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });

const env = new CrawlEnv({ wwwDir: www, scheme: 'dark', seed: 1 });
await env.prepare();
await env.launch();
await env.reset();
const page = env.page;
const consoleErrors: string[] = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
page.on('pageerror', (e) => consoleErrors.push('PAGEERROR ' + String(e).slice(0, 200)));

const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = ''): void => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
let shotN = 0;
const shot = async (n: string): Promise<void> => { await page.waitForTimeout(500); await page.screenshot({ path: path.join(out, `${String(++shotN).padStart(2, '0')}-${n}.png`) }); };
const wait = (ms: number): Promise<void> => page.waitForTimeout(ms);
const top = () => page.locator('.tn-v.is-open').last();
const topId = async (): Promise<string> => (await top().getAttribute('data-testid').catch(() => null)) ?? '';
const back = async (): Promise<void> => { await top().locator('.hd [data-act="close"]').first().click({ timeout: 3000 }).catch(() => undefined); await wait(700); };
const tileIds = async (): Promise<string[]> => top().locator('.tn-m-grid .tn-m-tile[data-post]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.post as string));
const scrollTop = async (y: number): Promise<void> => { await top().locator('.body').evaluate((b, yy) => { (b as HTMLElement).scrollTop = yy; }, y); await wait(400); };
const step = async (name: string, fn: () => Promise<void>): Promise<void> => {
  try { await fn(); } catch (e) { check(name, false, 'threw: ' + String(e).split('\n')[0]?.slice(0, 160)); }
  await shot(name);
};
const noShare = async (where: string): Promise<void> => {
  const n = await page.locator('.tn-v.is-open button, .tn-v.is-open a').evaluateAll((els) => els.filter((e) => /share/i.test(`${e.textContent} ${e.getAttribute('aria-label') ?? ''}`)).length);
  check(`no share control on ${where}`, n === 0, `${n} found`);
};

// Data model of the fake gallery (variant 0), to know the right answers.
const views = (i: number): number => ((i * 7919) % 997) * 113;
const isVideo = (i: number): boolean => i % 3 !== 0;
const dur = (i: number): number | undefined => (isVideo(i) && i % 4 !== 1 ? 45 + ((i * 53) % 1500) : undefined);

await page.reload();
await page.locator('[data-testid="screen-library"]').waitFor({ timeout: 20_000 });
await wait(800);
for (let k = 0; k < 3 && (await page.locator('#overlay-root .sheet-body').count()) > 0; k++) { await page.keyboard.press('Escape'); await wait(500); }

// 1. ERO home
await step('ero-home', async () => {
  await page.locator('[data-testid="tab-ero"]').click();
  await page.locator('[data-media-src="qa-gallery-one"]').waitFor({ timeout: 10_000 });
  check('ERO home lists both galleries', (await page.locator('[data-media-src]').count()) === 2);
  check('ERO home shortcuts (Search All, Watch, Genres)', (await page.locator('[data-media-search], [data-media-watch], [data-media-genres]').count()) === 3);
  const savedSub = await page.locator('[data-saved-count]').textContent();
  check('Saved row shows the seeded saved post', /1/.test(savedSub ?? ''), savedSub ?? '');
});

// 2. Source: most popular first
await step('source-popular', async () => {
  await page.locator('[data-media-src="qa-gallery-one"]').click();
  await top().locator('.tn-m-tile[data-post]').first().waitFor({ timeout: 10_000 });
  const ids = await tileIds();
  const expected = Array.from({ length: 60 }, (_, k) => k + 1).sort((a, b) => views(b) - views(a)).slice(0, 12).filter((i) => i !== 7).map((i) => 'p' + i);
  check('Popular tab is sorted most-viewed first', JSON.stringify(ids.slice(0, expected.length)) === JSON.stringify(expected), `got ${ids.slice(0, 5).join(',')} want ${expected.slice(0, 5).join(',')}`);
  const tabLabel = await top().locator('[data-tab="latest"]').textContent();
  check('first tab is named Popular', (tabLabel ?? '').trim() === 'Popular', tabLabel ?? '');
  check('AI-made post hidden by default', !ids.includes('p7'));
});

// 3. Lengths on tiles (filled for videos the list had none for)
await step('tile-lengths', async () => {
  await wait(2500);
  const info = await top().locator('.tn-m-grid .tn-m-tile[data-post]').evaluateAll((els) => els.filter((e) => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }).map((e) => ({ id: (e as HTMLElement).dataset.post as string, meta: e.querySelector('.tn-m-meta')?.textContent ?? '', waiting: e.hasAttribute('data-lsid'), video: (e.getAttribute('aria-label') ?? '').includes(', video') })));
  const vids = info.filter((x) => x.video);
  const noLen = vids.filter((x) => !/\d:\d\d/.test(x.meta));
  check('every visible video tile shows a length', noLen.length === 0, noLen.length ? `missing: ${noLen.map((x) => x.id).join(',')}` : `${vids.length} videos`);
  const filled = vids.filter((x) => dur(Number(x.id.slice(1))) === undefined);
  check('tiles whose list had no length got one from the post page', filled.length > 0 && filled.every((x) => /\d:\d\d/.test(x.meta)), `${filled.length} filled`);
  const photos = info.filter((x) => !x.video);
  check('photo tiles show no length', photos.every((x) => !/\d:\d\d/.test(x.meta)));
});

await step('lengths-from-video', async () => {
  await back();
  await page.locator('[data-media-src="qa-gallery-two"]').click();
  await top().locator('.tn-m-tile[data-post]').first().waitFor({ timeout: 10_000 });
  await wait(4000);
  const metas = await top().locator('.tn-m-grid .tn-m-tile[aria-label*=", video"]').evaluateAll((els) => els.filter((e) => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }).map((e) => e.querySelector('.tn-m-meta')?.textContent ?? ''));
  check('a source that never states lengths gets them from the video file', metas.length > 0 && metas.every((m) => /0:02/.test(m)), metas.join(' | '));
  check('Gallery Two tiles have no account bookmark', (await top().locator('.tn-m-grid .tn-m-tile [data-xsave]').count()) === 0 && (await top().locator('.tn-m-grid .tn-m-tile [data-tsave]').count()) > 0);
  await back();
  await page.locator('[data-media-src="qa-gallery-one"]').click();
  await top().locator('.tn-m-tile[data-post]').first().waitFor({ timeout: 10_000 });
  await wait(800);
});

// 4. Type chips
await step('chips-videos', async () => {
  await top().locator('[data-filter="video"]').click();
  await wait(1500);
  const labels = await top().locator('.tn-m-grid .tn-m-tile').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
  check('Videos chip shows only videos', labels.length > 0 && labels.every((l) => l.includes(', video')), `${labels.length} tiles`);
});
await step('chips-photos', async () => {
  await top().locator('[data-filter="photo"]').click();
  await wait(1500);
  const labels = await top().locator('.tn-m-grid .tn-m-tile').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
  check('Photos chip shows only photos', labels.length > 0 && labels.every((l) => !l.includes(', video')), `${labels.length} tiles`);
  await top().locator('[data-filter="both"]').click();
  await wait(2500);
  const both = await top().locator('.tn-m-grid .tn-m-tile').evaluateAll((els) => els.map((e) => ({ v: (e.getAttribute('aria-label') ?? '').includes(', video'), b: !!e.querySelector('.tn-m-bsep') })));
  check('Both chip shows only posts with videos and photos', both.length > 0 && both.every((x) => x.v && x.b), `${both.length} tiles`);
  const first = top().locator('.tn-m-grid .tn-m-tile').first();
  if (await first.count()) {
    await first.click();
    await wait(1500);
    check('a Both post opens its page, not the video feed', (await topId()) === 'media-post', (await topId()) ?? '');
    await back();
  }
  await top().locator('[data-filter="all"]').click();
  await wait(1200);
  // After a Both post and back, the list keeps paging (it used to stall at page 1: the infinite-scroll check
  // below covers it on this same list).
});

// 5. Filter sheet: Longest
await step('filter-longest', async () => {
  await top().locator('[data-filters]').first().click();
  await wait(700);
  await page.locator('#overlay-root button', { hasText: /^Longest$/ }).first().click();
  await page.locator('[data-testid="gallery-filters-done"]').click();
  await wait(2500);
  const metas = await top().locator('.tn-m-grid .tn-m-tile').evaluateAll((els) => els.map((e) => e.querySelector('.tn-m-meta span:last-child, .tn-m-meta')?.textContent ?? ''));
  const secs = metas.map((m) => /(\d+):(\d\d)(?::(\d\d))?/.exec(m)).filter(Boolean).map((r) => (r?.[3] ? Number(r[1]) * 3600 + Number(r[2]) * 60 + Number(r[3]) : Number(r?.[1]) * 60 + Number(r?.[2])));
  const sorted = secs.every((s, i) => i === 0 || s <= (secs[i - 1] as number));
  check('Longest sorts by length, longest first', secs.length > 3 && sorted, secs.slice(0, 6).join(','));
  const sum = await top().locator('[data-fsum]').textContent().catch(() => '');
  check('active filter is summarised on screen', /Longest/i.test(sum ?? ''), sum ?? '');
  await top().locator('[data-fclear]').first().click().catch(() => undefined);
  await wait(1500);
});

// 6. Infinite scroll + top bar
await step('infinite-scroll', async () => {
  const before = (await tileIds()).length;
  await scrollTop(1e6); await wait(1500); await scrollTop(1e6); await wait(1500);
  const after = (await tileIds()).length;
  const dbg = await top().evaluate((e) => { const b = e.querySelector('.body') as HTMLElement; return `body ${b.scrollTop}/${b.scrollHeight}/${b.clientHeight} sentinel=${!!e.querySelector('[data-more],.tn-m-more,.tn-sentinel')} active=${e.querySelector('.tn-m-chip.is-on,[data-filter].is-on,[data-filter][aria-pressed=true]')?.getAttribute('data-filter')} fsum=${e.querySelector('[data-fsum]')?.textContent ?? ''}`; });
  check('scrolling to the end loads the next page', after > before, `${before} -> ${after} ${dbg}`);
  check('header gets its scrolled hairline', await top().evaluate((e) => e.classList.contains('is-scrolled')));
  await scrollTop(0);
});

// 6b. Bookmark in a tile's corner
await step('tile-save', async () => {
  const id0 = await topId();
  const n0 = (await env.core.call<unknown[]>('media.saved')).length;
  const mark = top().locator('.tn-m-grid .tn-m-tile [data-tsave]').first();
  await mark.scrollIntoViewIfNeeded();
  await mark.click();
  await wait(900);
  const n1 = (await env.core.call<unknown[]>('media.saved')).length;
  const key = await mark.getAttribute('data-tsave');
  const pressed = await top().locator(`[data-tsave="${key}"]`).first().getAttribute('aria-pressed');
  check('tile bookmark saves without opening the post', (await topId()) === id0 && pressed === 'true' && n1 === n0 + 1, `screen ${await topId()}, pressed ${pressed}, saved ${n0} -> ${n1}`);
  await top().locator(`[data-tsave="${key}"]`).first().click();
  await wait(900);
  const n2 = (await env.core.call<unknown[]>('media.saved')).length;
  const p2 = await top().locator(`[data-tsave="${key}"]`).first().getAttribute('aria-pressed');
  check('tapping the tile bookmark again unsaves', (await topId()) === id0 && p2 === 'false' && n2 === n0, `pressed ${p2}, saved ${n2}`);
  const dl = top().locator('.tn-m-grid .tn-m-tile [data-tdl]').first();
  check('tiles have a download control', (await dl.count()) > 0);
  if (await dl.count()) {
    const tiles0 = (await tileIds()).length;
    await dl.click();
    await wait(900);
    check('tapping a tile download control opens nothing and leaves the tile', (await topId()) === id0 && (await tileIds()).length === tiles0, `screen ${await topId()}, tiles ${tiles0} -> ${(await tileIds()).length}`);
  }
  await scrollTop(0);
});

// 6c. Account bookmark (Gallery One only)
await step('tile-account-bookmark', async () => {
  const id0 = await topId();
  const mark = top().locator('.tn-m-grid .tn-m-tile [data-xsave]').first();
  check('Gallery One tiles show the account bookmark', (await mark.count()) > 0);
  if (await mark.count()) {
    const key = await mark.getAttribute('data-xsave');
    const p0 = await mark.getAttribute('aria-pressed');
    await mark.scrollIntoViewIfNeeded();
    await mark.click();
    await wait(900);
    const p1 = await top().locator(`[data-xsave="${key}"]`).first().getAttribute('aria-pressed');
    check('tapping a tile account bookmark flips it and opens nothing', (await topId()) === id0 && p1 !== p0, `${p0} -> ${p1}, screen ${await topId()}`);
    await top().locator(`[data-xsave="${key}"]`).first().click();
    await wait(900);
    check('tapping it again flips it back', (await top().locator(`[data-xsave="${key}"]`).first().getAttribute('aria-pressed')) === p0);
  }
  await scrollTop(0);
});

// 7. Search inside the source
await step('source-search', async () => {
  await top().locator('[data-search]').fill('night');
  await top().locator('[data-search]').press('Enter');
  await wait(2000);
  const labels = await top().locator('.tn-m-grid .tn-m-tile').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
  check('source search finds matches', labels.length > 0 && labels.length >= 6, `${labels.length} hits`);
  await top().locator('[data-search]').fill('zzzzqq');
  await top().locator('[data-search]').press('Enter');
  await wait(1500);
  check('no-result search shows an empty state with an icon', (await top().locator('.tn-m-empty .tn-m-eic').count()) === 1);
  await top().locator('[data-filter="video"]').click();
  await top().locator('[data-search]').fill('night');
  await top().locator('[data-search]').press('Enter');
  await wait(2000);
  const vids = await top().locator('.tn-m-grid .tn-m-tile').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
  check('a search keeps the Videos chip', vids.length > 0 && vids.every((l) => l.includes(', video')), `${vids.length} tiles`);
  await top().locator('[data-filter="all"]').click();
  await top().locator('[data-search]').fill('');
  await top().locator('[data-search]').press('Enter');
  await wait(1200);
});
await noShare('source');

// 8. People
await step('people', async () => {
  await top().locator('[data-tab="person"]').click();
  await top().locator('.tn-m-gcard').first().waitFor({ timeout: 8000 });
  const r = await top().locator('.tn-m-gcard .tn-m-av').first().evaluate((e) => getComputedStyle(e).borderRadius);
  check('people are round', r === '50%' || parseFloat(r) > 40, r);
  const c = await top().locator('.tn-m-gcount').first().textContent();
  check('people show "N posts"', /^\d+ posts?$/.test((c ?? '').trim()), c ?? '');
});

// 9. Person page: follow + hide
await step('person-page', async () => {
  await top().locator('.tn-m-gcard').first().click();
  await wait(1500);
  check('person page opens', (await topId()) === 'media-group');
  const tiles = await tileIds();
  check('person page lists their posts', tiles.length > 0, `${tiles.length}`);
  await top().locator('[data-act="follow"]').click();
  await wait(700);
  check('follow toggles on', (await top().locator('[data-act="follow"]').getAttribute('aria-pressed')) === 'true');
  await top().locator('[data-act="follow"]').click();
  await wait(700);
  check('follow toggles off', (await top().locator('[data-act="follow"]').getAttribute('aria-pressed')) === 'false');
});
await noShare('person page');
await step('hide-person', async () => {
  env.answers.push(0, 0);
  await top().locator('[data-act="hide"]').click();
  await wait(1500);
  const hidden = await env.core.call<{ hidden: unknown[] }>('media.prefs');
  check('hiding a person stores it', hidden.hidden.length === 1);
});
await back(); await back();
await step('hidden-list', async () => {
  await page.locator('[data-ero-hidden]').scrollIntoViewIfNeeded();
  check('Settings shows 1 hidden', ((await page.locator('[data-hidden-count]').textContent()) ?? '').trim() === '1');
  await page.locator('[data-ero-hidden]').click();
  await wait(1000);
  check('Hidden list shows the person', (await top().locator('[data-unhide]').count()) === 1);
  await top().locator('[data-unhide]').first().click();
  await wait(1000);
  const hidden = await env.core.call<{ hidden: unknown[] }>('media.prefs');
  check('Unhide removes it', hidden.hidden.length === 0);
});
await back();

// 10. Search All
await step('search-all', async () => {
  await page.locator('[data-media-search]').click();
  await wait(800);
  await top().locator('[data-search]').fill('night');
  await top().locator('[data-search]').press('Enter');
  await wait(3000);
  const shelves = await top().locator('[data-row], .tn-m-shelf').count();
  check('Search All shows result rows', shelves >= 2, `${shelves}`);
  const ph = await top().locator('[data-search]').getAttribute('placeholder');
  check('Search All placeholder fits', (ph ?? '').length <= 22, ph ?? '');
});
await noShare('Search All');
await step('search-all-see-all', async () => {
  const all = top().locator('[data-all]').first();
  if (await all.count()) { await all.click(); await wait(1500); check('See All opens the full list', (await tileIds()).length > 0); await back(); }
  else check('See All present', false);
});
await step('search-all-watch', async () => {
  await top().locator('[data-swatch]').first().click();
  await wait(2000);
  check('Watch from search opens the feed', (await topId()) === 'media-feed');
  await top().locator('[data-fclose]').click().catch(() => undefined);
  await wait(800);
});
await back();

// 11. Genres
await step('genres', async () => {
  await page.locator('[data-media-genres]').click();
  await wait(1500);
  const n = await top().locator('[data-gkey], [data-genre]').count();
  check('Genres lists the merged genres', n >= 6, `${n}`);
  await top().locator('[data-gkey], [data-genre]').first().click();
  await wait(2500);
  check('genre page opens with posts', (await topId()) === 'media-genre' && (await top().locator('.tn-m-tile').count()) > 0);
});
await step('genre-watch', async () => {
  const w = top().locator('[data-gwatch]').first();
  check('genre page has Watch', (await w.count()) === 1);
  if (await w.count()) { await w.click(); await wait(2000); check('genre Watch opens the feed', (await topId()) === 'media-feed'); await top().locator('[data-fclose]').click().catch(() => undefined); await wait(800); }
});
await back(); await back();

// 12. Swipe feed from a video tile
await step('feed', async () => {
  await page.locator('[data-media-src="qa-gallery-one"]').click();
  await top().locator('.tn-m-tile[data-post]').first().waitFor({ timeout: 10_000 });
  await wait(700);
  const vid = top().locator('.tn-m-grid .tn-m-tile[aria-label*=", video"]:not(:has(.tn-m-bsep))').first();
  await vid.click();
  await wait(2000);
  check('tapping a video opens the swipe feed', (await topId()) === 'media-feed');
  const btns = await top().locator('button').evaluateAll((els) => els.filter((e) => (e as HTMLElement).offsetParent !== null).map((e) => e.getAttribute('aria-label') ?? e.textContent?.trim() ?? ''));
  check('feed shows only Close, Save, Bookmark and Sound buttons (Try Again = video failed in this test browser)', btns.every((b) => /^(Close|Save|Remove from Saved|Bookmark on|Remove .* bookmark|Sound|Mute|Unmute|Try Again)/i.test(b)), btns.join(' | '));
  const sv = top().locator('[data-fsave]').first();
  if (await sv.count()) {
    const p0 = await sv.getAttribute('aria-pressed');
    await sv.click(); await wait(600);
    const p1 = await top().locator('[data-fsave]').first().getAttribute('aria-pressed');
    await top().locator('[data-fsave]').first().click(); await wait(600);
    const p2 = await top().locator('[data-fsave]').first().getAttribute('aria-pressed');
    check('feed Save button toggles aria-pressed on and off', p0 !== 'true' && p1 === 'true' && p2 === 'false', `${p0} -> ${p1} -> ${p2}`);
  } else check('feed has a Save button', false);
  check('feed shows the account bookmark for a Gallery One video', (await top().locator('[data-fxsave]').count()) > 0);
  const slides = await top().locator('[data-slide]').count();
  check('feed has several videos', slides >= 2, `${slides}`);
  const box = await top().locator('[data-slide]').first().boundingBox();
  if (box) {
    await page.mouse.click(box.x + 30, box.y + box.height * 0.3);
    await wait(700);
    const bare = await top().evaluate((e) => e.classList.contains('is-bare'));
    const barOp = await top().locator('.tn-m-fbar').evaluate((e) => getComputedStyle(e).opacity);
    check('a tap away from the middle hides every control', bare && Number(barOp) < 0.1, `bare=${bare} bar opacity ${barOp}`);
    await page.mouse.click(box.x + 30, box.y + box.height * 0.3);
    await wait(700);
    check('a second tap brings them back', !(await top().evaluate((e) => e.classList.contains('is-bare'))));
  }
  check('feed has the timeline strip', (await top().locator('[data-slide] [data-scrub]').count()) >= 1);
  await top().locator('[data-feed]').evaluate((f) => { (f as HTMLElement).scrollTop = (f as HTMLElement).clientHeight; });
  await wait(1200);
});
await noShare('feed');
await top().locator('[data-fclose]').click().catch(() => undefined);
await wait(800);
await back();

// 13. Post pages from History
await step('history', async () => {
  await page.locator('[data-media-history]').click();
  await wait(1500);
  const rows = await top().locator('[data-hidx]').count();
  check('History lists the opened posts', rows >= 2, `${rows}`);
});
await step('post-photos', async () => {
  const row = top().locator('[data-hidx]').filter({ hasText: ' 3' }).first();
  await (await row.count() ? row : top().locator('[data-hidx]').last()).click();
  await wait(2000);
  check('history row opens the post', (await topId()) === 'media-post');
  const n = await top().locator('[data-photo]').count();
  check('photo post shows its photos', n > 0, `${n}`);
});
await noShare('post page');
await step('viewer', async () => {
  await top().locator('[data-photo]').first().click();
  await wait(1200);
  const v = page.locator('.tn-m-viewer, [data-testid="media-viewer"]');
  check('photo viewer opens', (await v.count()) > 0);
  const vb = await v.locator('button').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? e.textContent?.trim() ?? ''));
  check('viewer has no share', vb.every((b) => !/share/i.test(b)), vb.join(' | '));
  await page.keyboard.press('Escape');
  await v.locator('button[aria-label="Close"]').first().click({ timeout: 1500 }).catch(() => undefined);
  await wait(800);
});
await step('save-post', async () => {
  await top().locator('[data-testid="post-save"]').click();
  await wait(800);
  const saved = await env.core.call<unknown[]>('media.saved');
  check('Save adds the post to Saved', saved.length === 2, `${saved.length}`);
});
await step('download-post', async () => {
  await top().locator('[data-testid="post-download"]').click();
  await wait(2500);
  const d = await env.core.call<unknown[]>('media.downloads');
  check('Download finishes and is listed', d.length === 1, `${d.length}`);
});
await back();
await step('history-video-post', async () => {
  const row = top().locator('[data-hidx]').filter({ hasText: ' 5' }).first();
  if (await row.count()) {
    await row.click();
    await wait(2500);
    const btns = await top().locator('.tn-m-pbar button, [data-player] button').evaluateAll((els) => els.filter((e) => !e.closest('.msg')).map((e) => e.getAttribute('aria-label') ?? e.textContent?.trim() ?? ''));
    check('video player has only sound, save, bookmark + full screen buttons', btns.length > 0 && btns.every((b) => /sound|mute|full ?screen|save|bookmark/i.test(b)), btns.join(' | '));
    await back();
  } else check('video post in history', false);
});
await step('history-clear', async () => {
  env.answers.push(0);
  await top().locator('[data-testid="history-clear"], button:has-text("Clear")').first().click();
  await wait(1200);
  check('Clear empties History', (await top().locator('[data-hidx]').count()) === 0 && (await top().locator('.tn-m-empty').count()) === 1);
});
await back();

// 14. Saved + Downloads lists
await step('saved', async () => {
  await page.locator('[data-media-saved]').click();
  await wait(1500);
  check('Saved lists 2 posts', (await top().locator('.tn-m-tile').count()) === 2);
  check('Saved has Download All', (await top().locator('[data-dlall]').count()) > 0);
});
await back();
await step('cosplay', async () => {
  check('ERO home has the Cosplay tile', (await page.locator('[data-testid="gallery-cos"]').count()) === 1);
  await page.locator('[data-media-cos]').click();
  await wait(3500);
  const id = await topId();
  const empty = (await top().locator('.tn-m-empty, .msg').count()) > 0;
  check('Cosplay opens a mixed feed (or a clear empty state)', id === 'media-feed' || empty, `${id} slides=${await top().locator('[data-slide]').count()}`);
  if (id === 'media-feed') await top().locator('[data-fclose]').click().catch(() => undefined);
  await wait(800);
});
await step('downloads', async () => {
  await page.locator('[data-media-downloads]').click();
  await wait(1500);
  const n = await top().locator('[data-didx], .tn-m-tile').count();
  check('Downloads lists the download', n === 1, `${n}`);
});
await noShare('Downloads');
await back();

// 15. Settings: Show First = Site Order, Hide AI off
await step('setting-site-order', async () => {
  await page.locator('[data-search-order]').selectOption('match');
  await wait(800);
  await page.locator('[data-media-src="qa-gallery-one"]').click();
  await top().locator('.tn-m-tile[data-post]').first().waitFor({ timeout: 10_000 });
  const ids = await tileIds();
  check('Site Order keeps the site order', ids[0] === 'p1' && ids[1] === 'p2', ids.slice(0, 4).join(','));
  check('tab is named Latest under Site Order', ((await top().locator('[data-tab="latest"]').textContent()) ?? '').trim() === 'Latest');
  await back();
  await page.locator('[data-search-order]').selectOption('popular');
  await wait(600);
});
await step('setting-hide-ai-off', async () => {
  await page.locator('[data-hide-ai]').evaluate((e) => (e as HTMLInputElement).click());
  await wait(800);
  await page.locator('[data-search-order]').selectOption('match');
  await wait(500);
  await page.locator('[data-media-src="qa-gallery-one"]').click();
  await top().locator('.tn-m-tile[data-post]').first().waitFor({ timeout: 10_000 });
  check('with Hide AI off the AI post shows', (await tileIds()).includes('p7'));
  await back();
  await page.locator('[data-hide-ai]').evaluate((e) => (e as HTMLInputElement).click());
  await page.locator('[data-search-order]').selectOption('popular');
  await wait(600);
});
await step('setting-reel-end', async () => {
  await page.locator('[data-feed-end]').selectOption('loop');
  await wait(600);
  check('When a Reel Ends saves', (await env.core.call<{ feedEnd: string }>('media.prefs')).feedEnd === 'loop');
  await page.locator('[data-feed-end]').selectOption('next');
});

// 16. Broken source: error state with Retry
await step('broken-source', async () => {
  const bad = galleryAdapter('qa-broken', 'Broken Gallery', 2).replace('async latest(page, filter, filters) {', 'async latest() { throw new Error("Site is down"); }, async latestOk(page, filter, filters) {');
  env.answers.push(0, 0);
  await env.core.call('media.add', { code: bad });
  await page.reload();
  await page.locator('[data-testid="tab-ero"]').click();
  await page.locator('[data-media-src="qa-broken"]').waitFor({ timeout: 10_000 });
  await page.locator('[data-media-src="qa-broken"]').click();
  await wait(2500);
  const err = await top().locator('[data-err], [data-testid="error-state"]').count();
  const retry = await top().locator('[data-retry], button:has-text("Try Again"), button:has-text("Retry")').count();
  check('a failing source shows an error with Retry', err > 0 && retry > 0, `err ${err} retry ${retry}`);
});

const fails = results.filter((r) => !r.ok);
console.log(`\n${results.length - fails.length}/${results.length} passed; console errors: ${consoleErrors.length}`);
for (const e of consoleErrors.slice(0, 10)) console.log('  console:', e);
writeFileSync(path.join(out, 'results.json'), JSON.stringify({ results, consoleErrors }, null, 2));
await env.close();
process.exitCode = fails.length || consoleErrors.length ? 1 : 0;
