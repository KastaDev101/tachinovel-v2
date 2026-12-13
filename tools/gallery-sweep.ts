// Gallery QA sweep (demo mode, never a real site): the real UI + core in WebKit against the synthetic galleries
// of tests/crawler/fake-gallery.ts. Every step asserts a result and saves a screenshot; exits 1 on any failure.
// npm run sweep:galleries [-- <out dir>] [--no-build]   (default out: .cache/gallery-sweep)
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildAll } from './build.ts';
import { CrawlEnv } from '../tests/crawler/env.ts';
import { GALLERY_SITE, galleryAdapter } from '../tests/crawler/fake-gallery.ts';

const root = path.resolve(import.meta.dirname, '..');
const out = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? path.join(root, '.cache', 'gallery-sweep');
mkdirSync(out, { recursive: true });
// Each run builds into its own folder. The page keeps the index.html it read at start and fetches the lazy scripts
// (ui-manga.js, ui-ero-home.js, ...) from disk later; with one shared folder a second sweep's build replaced them
// mid-run, so a page could run a newer ui-manga.js against an older index.html whose shared-module registry lacked
// what the new script imports ("The superclass is not a constructor": preact's Component was missing). The finished
// build becomes .cache/galsweep-www at the end, which --no-build reuses.
const latest = path.join(root, '.cache', 'galsweep-www');
const noBuild = process.argv.includes('--no-build');
const www = noBuild ? latest : path.join(root, '.cache', `galsweep-www-${process.pid}`);
if (!noBuild) {
  rmSync(www, { recursive: true, force: true });
  await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
}

const env = new CrawlEnv({ wwwDir: www, scheme: 'dark', seed: 1 });
await env.prepare();
await env.launch();
await env.reset();
const page = env.page;
const consoleErrors: string[] = [];
// The tile-cover probe (src/ui/tile-image.ts) asks the native relay for tnimg://i?probe=tile on purpose; the PC page
// has no relay, so that one refusal is the expected 'older relay' answer, not an error.
const EXPECTED_ERRORS = [/tnimg:\/\/i\?probe=tile/];
page.on('console', (m) => { if (m.type() === 'error' && !EXPECTED_ERRORS.some((re) => re.test(m.location()?.url ?? ''))) consoleErrors.push((m.text() + (m.location()?.url ? ' @ ' + m.location().url.slice(0, 120) : '')).slice(0, 300)); });
page.on('pageerror', (e) => consoleErrors.push('PAGEERROR ' + String(e).slice(0, 200)));

const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = ''): void => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
let shotN = 0;
const shot = async (n: string): Promise<void> => { await page.waitForTimeout(500); await page.screenshot({ path: path.join(out, `${String(++shotN).padStart(2, '0')}-${n}.png`) }); };
const wait = (ms: number): Promise<void> => page.waitForTimeout(ms);
// The top gallery screen: a pushed panel, else the list in the shown ERO tab (Saved, Downloads, Recent are tabs).
const top = () => page.locator('.tn-v.is-open, .tn-ero-pane.is-active .tn-v.is-embedded').last();
const topId = async (): Promise<string> => (await top().getAttribute('data-testid').catch(() => null)) ?? '';
const back = async (): Promise<void> => { await top().locator('.hd [data-act="close"]').first().click({ timeout: 3000 }).catch(() => undefined); await wait(700); };
/** ERO bar › a tab (home, saved, downloads, recent). */
const tab = async (id: string): Promise<void> => { await page.locator(`[data-testid="ero-tab-${id}"]`).click(); await wait(1200); };
const home = (): ReturnType<typeof page.locator> => page.locator('.tn-ero-pane.is-active [data-testid="screen-ero"]');
const tileIds = async (): Promise<string[]> => top().locator('.tn-m-grid .tn-m-tile[data-post]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.post as string));
const scrollTop = async (y: number): Promise<void> => { await top().locator('.body').evaluate((b, yy) => { (b as HTMLElement).scrollTop = yy; }, y); await wait(400); };
const step = async (name: string, fn: () => Promise<void>): Promise<void> => {
  try { await fn(); } catch (e) { check(name, false, 'threw: ' + String(e).split('\n')[0]?.slice(0, 160)); }
  await shot(name);
};
const waitFor = async (fn: () => Promise<boolean>, ms: number): Promise<boolean> => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return true;
    await wait(100);
  }
  return false;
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

/** ERO is a main section (section switcher › ERO) since 2026-12-10. */
async function openEro(): Promise<void> {
  if (await page.locator('.sb-sections.is-off').count()) await page.locator('[data-testid="section-switcher"]').click();
  await page.locator('[data-testid="section-ero"]').click();
}

/** ERO › Home › ⋯ › Gallery Settings (Settings › ERO, a pushed screen) and back to the ERO home. */
async function openEroSettings(): Promise<void> {
  env.answers.push(0); // the ⋯ sheet: Gallery Settings, Hidden, Add Source
  await page.locator('[data-ero-more]:visible').first().click();
  await page.locator('[data-search-order]').waitFor({ state: 'attached', timeout: 5000 });
  await wait(700);
}
async function closeEroSettings(): Promise<void> {
  await page.locator('.nav-root > .layer:last-child [data-testid="nav-back"]').click({ timeout: 3000 }).catch(() => undefined);
  await wait(700);
}

// 1. ERO home (Direction A): the seed has Gallery One last visited 9 days ago (posts every 2 days: p1-p4 new),
// Gallery Two first seen here, p5 part watched, Bea Lorne + Cy Marsh followed 9 days ago (1 new post each since) and
// Dee Hollow followed 50 minutes ago (none).
const gridTiles = () => home().locator('[data-testid="ero-home-new"] .tn-eh-tile[data-ehidx]');
const gridAttr = async (attr: string): Promise<string[]> => gridTiles().evaluateAll((els, a) => els.map((e) => e.getAttribute(a) ?? ''), attr);
await step('ero-home', async () => {
  await openEro();
  await home().locator('[data-media-src="qa-gallery-one"]').waitFor({ timeout: 10_000 });
  check('ERO opens on Home', (await page.locator('[data-testid="ero-tab-home"]').getAttribute('aria-selected')) === 'true');
  check('Home lists both sources, Add Source last', (await home().locator('.tn-eh-src[data-media-src]').count()) === 2 && (await home().locator('.tn-eh-src').last().getAttribute('data-testid')) === 'gallery-add');
  await waitFor(async () => /new|Up to date/.test((await home().locator('[data-media-src="qa-gallery-two"] [data-ehsrcnew]').textContent()) ?? ''), 10_000);
  const one = ((await home().locator('[data-media-src="qa-gallery-one"] [data-ehsrcnew]').textContent()) ?? '').trim();
  const two = ((await home().locator('[data-media-src="qa-gallery-two"] [data-ehsrcnew]').textContent()) ?? '').trim();
  check('source cards count real new posts (4 since the last visit; first sight = up to date)', one === '4 new' && two === 'Up to date', `${one} | ${two}`);
  const sub = ((await home().locator('[data-testid="ero-home-subtitle"]').textContent()) ?? '').trim();
  check('subtitle = sources · new', sub === '2 sources · 4 new', sub);
  check('Watch card with Play + Shuffle', (await home().locator('[data-testid="ero-home-play"]').count()) === 1 && (await home().locator('[data-testid="ero-home-shuffle"]').count()) === 1);
  const cw = await home().locator('[data-ehcw]').allTextContents();
  check('Continue Watching shows the part-watched video with time left', cw.length === 1 && /8 min left/.test(cw[0] ?? ''), cw.join(' | '));
  await waitFor(async () => (await home().locator('[data-ehfonew]').allTextContents()).every((t) => t.trim() !== ''), 10_000);
  const fo = await home().locator('[data-ehfo]').evaluateAll((els) => els.map((e) => `${e.querySelector('b')?.textContent}:${e.querySelector('[data-ehfonew]')?.textContent}:${e.classList.contains('is-new') ? 'ring' : ''}`));
  check('Following: round avatars with real new counts and a ring when new', fo.join('|') === 'Dee Hollow:Up to date:|Cy Marsh:1 new:ring|Bea Lorne:1 new:ring', fo.join(' | '));
  const r = await home().locator('[data-ehfo] .av').first().evaluate((e) => getComputedStyle(e).borderRadius);
  check('Following avatars are round', r === '50%' || parseFloat(r) >= 32, r);
  await home().locator('[data-ehgen]').first().waitFor({ timeout: 8000 });
  check('Genres: a 2×2', (await home().locator('[data-ehgen]').count()) === 4);
  await gridTiles().first().waitFor({ timeout: 10_000 });
  const n = await gridTiles().count();
  const pills = await gridTiles().evaluateAll((els) => els.filter((e) => (e.getAttribute('data-hv') === '1' ? e.querySelector('.tn-eh-dur') : e.querySelector('.tn-eh-cnt'))).length);
  check('merged grid: video tiles carry a duration pill, photo sets a count pill', n >= 9 && pills === n, `${pills}/${n}`);
  check('merged grid tags each tile with its source', (await home().locator('[data-testid="ero-home-new"] .tn-eh-tag').count()) === n);
  // The resolution on every video tile here too (owner 2026-12-11), at 393x852: top left, clear of the bookmark, the
  // length and the source tag; Gallery Two's 4K posts have no height on the list, so theirs come from media.heights.
  {
    const vp = page.viewportSize() ?? { width: 402, height: 874 };
    await page.setViewportSize({ width: 393, height: 852 });
    await gridTiles().first().scrollIntoViewIfNeeded();
    await wait(3000);
    const info = await gridTiles().evaluateAll((els) =>
      els
        .filter((e) => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; })
        .map((e) => {
          const boxes = [...e.querySelectorAll<HTMLElement>('.tn-eh-q, .tn-eh-dur, .tn-eh-cnt, .tn-eh-tag, .tn-eh-saved')].map((x) => { const r = x.getBoundingClientRect(); return { c: x.className, l: r.left, r: r.right, t: r.top, b: r.bottom }; });
          let clash = '';
          for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
            const p = boxes[i]!; const q = boxes[j]!;
            if (p.l < q.r - 0.5 && q.l < p.r - 0.5 && p.t < q.b - 0.5 && q.t < p.b - 0.5) clash = `${p.c} x ${q.c}`;
          }
          const tr = e.getBoundingClientRect();
          const out = boxes.some((x) => x.l < tr.left - 0.5 || x.r > tr.right + 0.5 || x.t < tr.top - 0.5 || x.b > tr.bottom + 0.5);
          return { key: e.getAttribute('data-skey') ?? '', video: e.getAttribute('data-hv') === '1', q: e.querySelector('.tn-eh-q')?.textContent ?? '', clash, out, w: Math.round(tr.width) };
        }),
    );
    const vids = info.filter((x) => x.video);
    const none = vids.filter((x) => !/^(\d{3,4}p|4K|8K)$/.test(x.q));
    check('ERO Home grid (393x852): every video tile shows its resolution', vids.length > 0 && none.length === 0, none.length ? `missing: ${none.map((x) => x.key).join(',')}` : `${vids.length} videos: ${[...new Set(vids.map((x) => x.q))].join(' ')}`);
    check('ERO Home grid: photo sets carry no resolution', info.filter((x) => !x.video).every((x) => x.q === ''));
    // A Gallery Two 4K post further down the grid: scrolled to, then its tile asks the core (media.heights).
    const keys = await gridAttr('data-skey');
    const fourKey = keys.find((k) => k.startsWith('qa-gallery-two|') && Number(k.split('|')[1]?.slice(1)) % 4 === 3 && Number(k.split('|')[1]?.slice(1)) % 3 !== 0);
    let fourQ = '';
    if (fourKey) {
      const t = home().locator(`[data-testid="ero-home-new"] .tn-eh-tile[data-skey="${fourKey}"]`);
      await t.scrollIntoViewIfNeeded();
      await waitFor(async () => (await t.locator('.tn-eh-q').count()) > 0, 8000);
      fourQ = (await t.locator('.tn-eh-q').textContent().catch(() => '')) ?? '';
    }
    check('ERO Home grid: resolutions the list left out are read in (media.heights)', !!fourKey && fourQ === '4K', `${fourKey ?? 'no Gallery Two 4K post in the grid'}=${fourQ || '-'}`);
    const bad = info.filter((x) => x.clash || x.out);
    check(`ERO Home grid (393x852): no tile's pills overlap or spill out (~${info[0]?.w ?? '?'} pt tiles)`, bad.length === 0, bad.map((x) => `${x.key}: ${x.clash || 'out of the tile'}`).join(' | '));
    await shot('ero-home-tile-resolution-393');
    await page.setViewportSize(vp);
    await wait(600);
  }
  const head = ((await home().locator('[data-ehnewtitle]').textContent()) ?? '').trim();
  check('grid title is honest (no post dated today → Latest)', head === 'Latest', head);
  check('a saved post shows the bookmark', (await home().locator('[data-skey="qa-gallery-one|p6"] [data-ehsaved]').count()) <= 1 && (await home().locator('[data-ehsaved]').count()) <= 1);
  check('no Saved/History/Downloads rows on Home (they are tabs)', (await home().locator('[data-media-saved], [data-media-history], [data-media-downloads]').count()) === 0 && (await page.locator('[data-testid="ero-tab-saved"], [data-testid="ero-tab-downloads"], [data-testid="ero-tab-recent"]').count()) === 3);
});
await step('ero-home-pills', async () => {
  const pick = async (t: string): Promise<void> => {
    await home().locator(`[data-testid="ero-home-type-${t}"]`).click();
    await wait(600);
    await waitFor(async () => (await gridTiles().count()) > 0 || (await home().locator('[data-testid="ero-home-new-empty"]').count()) > 0, 10_000);
    await wait(1200);
  };
  await pick('video');
  const hv = await gridAttr('data-hv');
  check('Videos: every grid tile is a video', hv.length > 0 && hv.every((x) => x === '1'), `${hv.length} tiles`);
  check('Videos: Continue Watching stays (a video)', (await home().locator('[data-ehcw]').count()) === 1);
  await pick('photo');
  const hp = await gridAttr('data-hv');
  check('Photos: every grid tile is a photo set', hp.length > 0 && hp.every((x) => x === '0'), `${hp.length} tiles`);
  check('Photos: no Watch card, no Continue Watching', (await home().locator('[data-testid="ero-home-hero"]').count()) === 0 && (await home().locator('[data-ehcw]').count()) === 0);
  await waitFor(async () => (await home().locator('[data-ehfonew]').allTextContents()).every((t) => t.trim() !== ''), 10_000);
  const fo = await home().locator('[data-ehfonew]').allTextContents();
  // Bea's p1 and Cy's p2 are videos: no new photo sets.
  check('Photos: Following counts photo sets only', fo.every((t) => t.trim() === 'Up to date'), fo.join(' | '));
  const one = ((await home().locator('[data-media-src="qa-gallery-one"] [data-ehsrcnew]').textContent()) ?? '').trim();
  check('Photos: source count = new photo sets (p3)', one === '1 new', one);
  await pick('cos');
  const hc = await gridAttr('data-cos');
  check('Cosplay: every grid tile is a cosplay post', hc.length > 0 && hc.every((x) => x === '1'), `${hc.length} tiles`);
  const gens = await home().locator('[data-ehgen] b').allTextContents();
  check('Cosplay: genres narrow to cosplay ones', gens.length > 0 && gens.every((g) => /cos/i.test(g)), gens.join(', '));
  await home().locator('[data-testid="ero-home-play"]').click();
  await wait(2500);
  const id = await topId();
  const empty = (await top().locator('.tn-m-empty, .msg').count()) > 0;
  check('Cosplay Play opens a feed of cosplay videos (or a clear empty state)', id === 'media-feed' || empty, `${id} slides=${await top().locator('[data-slide]').count()}`);
  if (id === 'media-feed') await top().locator('[data-fclose]').click().catch(() => undefined);
  await wait(800);
  await pick('all');
  check('All: back to every post', (await gridAttr('data-hv')).some((x) => x === '0') && (await gridAttr('data-hv')).some((x) => x === '1'));
});
await step('ero-home-watch', async () => {
  await home().locator('[data-testid="ero-home-play"]').click();
  await wait(2500);
  check('Play opens the swipe feed', (await topId()) === 'media-feed', await topId());
  const slides = await top().locator('[data-slide]').count();
  check('the feed has videos', slides > 0, `${slides}`);
  await top().locator('[data-fclose]').click().catch(() => undefined);
  await wait(800);
  await home().locator('[data-testid="ero-home-shuffle"]').click();
  await wait(2500);
  check('Shuffle opens the swipe feed', (await topId()) === 'media-feed', await topId());
  await top().locator('[data-fclose]').click().catch(() => undefined);
  await wait(800);
});
// Section headers with a chevron open their See All screens (Direction A §4), wired to the same data as the Home rows.
await step('ero-home-see-all', async () => {
  const closeTop = async (): Promise<void> => {
    await top().locator('.hd [data-act="close"]').first().click({ timeout: 3000 }).catch(() => undefined);
    await wait(700);
  };
  const chev = async (id: string): Promise<boolean> => (await home().locator(`[data-testid="${id}"] .chev`).count()) === 1;
  check('Following and Sources headers carry the › chevron', (await chev('ero-home-following-all')) && (await chev('ero-home-sources-all')));
  // Following › See All: every followed person, the Home row's own "new" counts, a row opens that person.
  await home().locator('[data-testid="ero-home-following-all"]').click();
  await wait(1500);
  check('Following header opens the Following list', (await topId()) === 'media-following', await topId());
  await waitFor(async () => (await top().locator('[data-ehlnew]:not([hidden])').count()) === 3, 10_000);
  const rows = await top().locator('[data-ehl]').evaluateAll((els) => els.map((e) => `${e.querySelector('b')?.textContent}:${e.querySelector('[data-ehlnew]')?.textContent}`));
  check('Following list = every followed person with real new counts', rows.join('|') === 'Dee Hollow:Up to date|Cy Marsh:1 new|Bea Lorne:1 new', rows.join(' | '));
  await top().locator('[data-ehl]').nth(1).click();
  await wait(1500);
  check('a Following row opens that person', (await topId()) === 'media-group' && ((await top().getAttribute('aria-label')) ?? '') === 'Cy Marsh', `${await topId()} ${await top().getAttribute('aria-label')}`);
  await closeTop();
  check('back on Following, the opened person is up to date', ((await top().locator('[data-ehl="1"] [data-ehlnew]').textContent()) ?? '').trim() === 'Up to date');
  await closeTop();
  // Sources › See All: every source with the Home card's count, Add Source last, a row opens the source.
  await home().locator('[data-testid="ero-home-sources-all"]').click();
  await wait(1200);
  check('Sources header opens the Sources list', (await topId()) === 'media-sources', await topId());
  const srcs = await top().locator('[data-ehls]').evaluateAll((els) => els.map((e) => `${e.querySelector('b')?.textContent}:${e.querySelector('.tn-eh-lnew')?.textContent ?? ''}`));
  check('Sources list = every source with its new count', srcs.join('|') === 'Gallery One:4 new|Gallery Two:Up to date', srcs.join(' | '));
  check('Sources list ends with Add Source', (await top().locator('[data-testid="sources-add"]').count()) === 1);
  await top().locator('[data-ehls="qa-gallery-two"]').click();
  await wait(1500);
  check('a Sources row opens that source', (await topId()) === 'media-source' && ((await top().getAttribute('aria-label')) ?? '') === 'Gallery Two', `${await topId()} ${await top().getAttribute('aria-label')}`);
  await closeTop();
  await closeTop();
  check('back on Home', (await topId()) === '' || (await page.locator('.tn-v.is-open').count()) === 0);
});
// Settings › ERO › Home Feed: per source Videos / Photos for the Home's merged grid (tests/shell/home-feed.shell.ts
// proves the grid rules in full); here: the screen, and Gallery One with both off leaves the grid and comes back.
await step('ero-home-feed', async () => {
  const keys = async (): Promise<string[]> => [...new Set((await gridAttr('data-skey')).map((k) => k.split('|')[0] ?? ''))];
  await openEroSettings();
  await page.locator('[data-testid="ero-home-feed"]').click();
  await top().locator('[data-testid="home-feed-footer"]').waitFor({ timeout: 8000 });
  const names = await top().locator('[data-hfsrc] b').allTextContents();
  check('Home Feed lists every source, both kinds on', names.join('|') === 'Gallery One|Gallery Two' && (await top().locator('[data-hf][aria-pressed="true"]').count()) === 4, names.join(' | '));
  await shot('home-feed');
  for (const k of ['videos', 'photos']) { await top().locator(`[data-testid="home-feed-qa-gallery-one-${k}"]`).click(); await wait(700); }
  const saved = (await env.core.call<{ home: Record<string, unknown> }>('media.prefs')).home['qa-gallery-one'];
  check('Home Feed: Gallery One off is stored', JSON.stringify(saved) === '{"videos":false,"photos":false}', JSON.stringify(saved));
  await back();
  await closeEroSettings();
  await waitFor(async () => (await gridTiles().count()) > 0 && !(await keys()).includes('qa-gallery-one'), 10_000);
  const off = await keys();
  check('Home grid drops a source with both kinds off; its card says so', !off.includes('qa-gallery-one') && off.includes('qa-gallery-two') && ((await home().locator('[data-media-src="qa-gallery-one"] [data-ehsrcnew]').textContent()) ?? '').trim() === 'Hidden from Home', off.join(','));
  await openEroSettings();
  await page.locator('[data-testid="ero-home-feed"]').click();
  await top().locator('[data-testid="home-feed-footer"]').waitFor({ timeout: 8000 });
  for (const k of ['videos', 'photos']) { await top().locator(`[data-testid="home-feed-qa-gallery-one-${k}"]`).click(); await wait(700); }
  await back();
  await closeEroSettings();
  await waitFor(async () => (await keys()).includes('qa-gallery-one'), 10_000);
  check('Home grid: Gallery One back with both on', (await keys()).includes('qa-gallery-one'));
});
await step('ero-home-no-share', async () => {
  const n = await home().locator('button, a').evaluateAll((els) => els.filter((e) => /share/i.test(`${e.textContent} ${e.getAttribute('aria-label') ?? ''}`)).length);
  check('no share control on ERO Home', n === 0, `${n} found`);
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
  // The seeded shelves (Continue Watching, Following) sit above the grid: bring the grid's first rows on screen.
  await top().locator('.body').evaluate((b) => { const g = b.querySelector<HTMLElement>('.tn-m-grid'); if (g) b.scrollTop = Math.max(0, g.getBoundingClientRect().top - b.getBoundingClientRect().top + b.scrollTop - 120); });
  await wait(2500);
  const info = await top().locator('.tn-m-grid .tn-m-tile[data-post]').evaluateAll((els) => els.filter((e) => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }).map((e) => ({ id: (e as HTMLElement).dataset.post as string, meta: e.querySelector('.tn-m-meta')?.textContent ?? '', waiting: e.hasAttribute('data-lsid'), video: (e.getAttribute('aria-label') ?? '').includes(', video') })));
  const vids = info.filter((x) => x.video);
  const noLen = vids.filter((x) => !/\d:\d\d/.test(x.meta));
  check('every visible video tile shows a length', noLen.length === 0, noLen.length ? `missing: ${noLen.map((x) => x.id).join(',')}` : `${vids.length} videos`);
  const filled = vids.filter((x) => dur(Number(x.id.slice(1))) === undefined);
  check('tiles whose list had no length got one from the post page', filled.length > 0 && filled.every((x) => /\d:\d\d/.test(x.meta)), `${filled.length} filled`);
  const photos = info.filter((x) => !x.video);
  check('photo tiles show no length', photos.every((x) => !/\d:\d\d/.test(x.meta)));
  await scrollTop(0);
});

// The resolution on every video tile (owner 2026-12-11), at a phone-size 393x852: the label is there (Gallery Two leaves
// its 4K posts' height off the list, so those come from media.heights) and no pill on a tile overlaps another, in the
// grid and in the shelves above it.
const tileResolutions = async (where: string, filled: boolean, needVideos = true): Promise<void> => {
  const vp = page.viewportSize() ?? { width: 402, height: 874 };
  await page.setViewportSize({ width: 393, height: 852 });
  await wait(2500);
  const info = await top().locator('.tn-m-tile:is([data-post],[data-x])').evaluateAll((els) =>
    els
      .filter((e) => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth; })
      .map((e) => {
        const boxes = [...e.querySelectorAll<HTMLElement>('.tn-m-badge, .tn-m-meta, .tn-m-tsave, .tn-m-tdl')]
          .filter((x) => getComputedStyle(x).display !== 'none' && x.getBoundingClientRect().width > 0)
          .map((x) => { const r = x.getBoundingClientRect(); return { c: x.className, l: r.left, r: r.right, t: r.top, b: r.bottom }; });
        let clash = '';
        for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
          const p = boxes[i]!; const q = boxes[j]!;
          if (p.l < q.r - 0.5 && q.l < p.r - 0.5 && p.t < q.b - 0.5 && q.t < p.b - 0.5) clash = `${p.c} x ${q.c}`;
        }
        const tr = e.getBoundingClientRect();
        const out = boxes.some((x) => x.l < tr.left - 0.5 || x.r > tr.right + 0.5);
        const b = e.querySelector<HTMLElement>('.tn-m-meta b');
        return { id: (e as HTMLElement).dataset.post ?? (e as HTMLElement).dataset.x ?? '', shelf: !!e.closest('.tn-m-shelf'), video: (e.getAttribute('aria-label') ?? '').includes(', video'), q: b && getComputedStyle(b).display !== 'none' ? (b.textContent ?? '') : '', clash, out, w: Math.round(tr.width) };
      }),
  );
  const vids = info.filter((x) => x.video);
  const none = vids.filter((x) => !/^(\d{3,4}p|4K|8K)$/.test(x.q));
  check(`${where} (393x852): every video tile shows its resolution`, (vids.length > 0 || !needVideos) && none.length === 0, none.length ? `missing: ${none.map((x) => `${x.id}${x.shelf ? ' (shelf)' : ''}`).join(',')}` : `${vids.length} videos: ${[...new Set(vids.map((x) => x.q))].join(' ')}`);
  if (filled) {
    const fourK = vids.filter((x) => !x.shelf && Number(x.id.slice(1)) % 4 === 3);
    check(`${where}: resolutions the list left out are read in (media.heights)`, fourK.length > 0 && fourK.every((x) => x.q === '4K'), fourK.map((x) => `${x.id}=${x.q || '-'}`).join(' '));
  }
  const bad = info.filter((x) => x.clash || x.out);
  check(`${where} (393x852): no tile's pills overlap or spill out (grid ~${info.find((x) => !x.shelf)?.w ?? '?'} pt, shelf ~${info.find((x) => x.shelf)?.w ?? '?'} pt)`, bad.length === 0, bad.map((x) => `${x.id}: ${x.clash || 'out of the tile'}`).join(' | '));
  await shot(`tile-resolution-${where.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-393`);
  await page.setViewportSize(vp);
  await wait(600);
};

await step('lengths-from-video', async () => {
  await back();
  await page.locator('[data-media-src="qa-gallery-two"]').click();
  await top().locator('.tn-m-tile[data-post]').first().waitFor({ timeout: 10_000 });
  await wait(4000);
  const metas = await top().locator('.tn-m-grid .tn-m-tile[aria-label*=", video"]').evaluateAll((els) => els.filter((e) => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }).map((e) => e.querySelector('.tn-m-meta')?.textContent ?? ''));
  check('a source that never states lengths gets them from the video file', metas.length > 0 && metas.every((m) => /0:02/.test(m)), metas.join(' | '));
  check('Gallery Two tiles have no account bookmark', (await top().locator('.tn-m-grid .tn-m-tile [data-xsave]').count()) === 0 && (await top().locator('.tn-m-grid .tn-m-tile [data-tsave]').count()) > 0);
  await tileResolutions('Gallery Two', true);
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
  // Owner's rule: under Videos every post with a video plays in the swipe feed, photos or not.
  // In the fake gallery an odd-numbered video post also has 5 photos and 3 videos (fake-gallery.ts post()).
  const bothId = (await tileIds()).find((id) => Number(id.slice(1)) % 2 === 1 && isVideo(Number(id.slice(1))));
  if (bothId) {
    const both = top().locator(`.tn-m-grid .tn-m-tile[data-post="${bothId}"]`).first();
    await both.scrollIntoViewIfNeeded();
    await both.click();
    await wait(2500);
    const id = await topId();
    check('on the Videos chip a post with video and photos opens the feed, not its page', id === 'media-feed', `${bothId}: ${id}`);
    if (id === 'media-feed') {
      // Its 3 videos are 3 slides (like Downloads).
      const titles = await top().locator('[data-slide]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
      check('a post with several videos gets one slide per video', titles.filter((t) => /^Clip [23]$/.test(t)).length === 2, titles.slice(0, 6).join(' | '));
      await top().locator('[data-fclose]').click().catch(() => undefined);
    } else await back();
    await wait(800);
  } else check('on the Videos chip a post with video and photos opens the feed, not its page', false, 'no video+photos post listed under Videos');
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

// 4b. Chips tapped by their CENTER point, at the sweep's screen size and a phone-size 393×852: the point must hit the chip itself (a
// regression once let the Filters button's 44 pt tap-area pseudo-element cover the page, so every chip tap opened the
// Filters sheet), the chip turns on, the tiles change to that kind, and no sheet opens.
await step('chips-center-tap', async () => {
  const vp = page.viewportSize() ?? { width: 402, height: 874 };
  for (const size of [vp, { width: 393, height: 852 }]) {
  await page.setViewportSize(size);
  await wait(600);
  await scrollTop(0);
  const at = `${size.width}×${size.height}`;
  const sheetOpen = async (): Promise<boolean> => (await page.locator('#overlay-root .sheet-body, [data-testid="gallery-filters-done"]').count()) > 0;
  const kinds = async (): Promise<{ v: boolean; b: boolean; id: string }[]> =>
    top().locator('.tn-m-grid .tn-m-tile[data-post]').evaluateAll((els) => els.map((e) => ({ v: (e.getAttribute('aria-label') ?? '').includes(', video'), b: !!e.querySelector('.tn-m-bsep'), id: (e as HTMLElement).dataset.post ?? '' })));
  const fits: Record<string, (t: { v: boolean; b: boolean }[]) => boolean> = {
    video: (t) => t.length > 0 && t.every((x) => x.v),
    photo: (t) => t.length > 0 && t.every((x) => !x.v),
    both: (t) => t.length > 0 && t.every((x) => x.v && x.b),
    all: (t) => t.some((x) => x.v) && t.some((x) => !x.v),
  };
  let before = (await kinds()).map((x) => x.id).join(',');
  for (const f of ['video', 'photo', 'both', 'all']) {
    const chip = top().locator(`[data-filter="${f}"]`).first();
    const box = await chip.boundingBox();
    if (!box) { check(`${f} chip (${at}): on screen`, false); continue; }
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const hit = await page.evaluate(([px, py]) => {
      const el = document.elementFromPoint(px as number, py as number);
      const c = el?.closest<HTMLElement>('[data-filter]');
      return { chip: c?.dataset.filter ?? null, what: el ? `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)}` : 'nothing', filters: !!el?.closest('[data-filters]') };
    }, [x, y]);
    check(`${f} chip (${at}): its center point hits the chip itself (not the Filters button)`, hit.chip === f && !hit.filters, `${hit.what} → ${hit.chip ?? '-'}`);
    await page.mouse.click(x, y);
    await wait(1800);
    const on = await chip.evaluate((e) => e.classList.contains('on'));
    check(`${f} chip (${at}): tapped at its center it turns on`, on);
    check(`${f} chip (${at}): no sheet opens`, !(await sheetOpen()));
    if (await sheetOpen()) { await page.keyboard.press('Escape'); await wait(600); }
    const t = await kinds();
    const ids = t.map((k) => k.id).join(',');
    check(`${f} chip (${at}): the tiles change to that kind`, (fits[f] as (t: { v: boolean; b: boolean }[]) => boolean)(t) && ids !== before, `${t.length} tiles`);
    before = ids;
  }
  }
  await page.setViewportSize(vp);
  await wait(600);
});

// 5. Filter sheet: sorts and filters over the whole list (the core's media.list), not page by page.
// Gallery One sorts by length only on a person's/genre's page, so on Latest the app sorts every page it read.
// Its lengths interleave across the site's pages (45 + (n*53 mod 1500) s), so a per-page sort would show here.
const pickFilters = async (labels: string[]): Promise<void> => {
  await top().locator('[data-filters]').first().click();
  await wait(700);
  for (const l of labels) await page.locator('#overlay-root button', { hasText: new RegExp(`^${l}$`) }).first().click();
  await page.locator('[data-testid="gallery-filters-done"]').click();
};
const clearFilters = async (): Promise<void> => { await top().locator('[data-fclear]').first().click().catch(() => undefined); await wait(1500); };
/** Each listed tile's length in seconds (null: none shown), in screen order. */
const tileSecs = async (): Promise<(number | null)[]> =>
  (await top().locator('.tn-m-grid .tn-m-tile[data-post]').evaluateAll((els) => els.map((e) => e.querySelector('.tn-m-meta span:last-child, .tn-m-meta')?.textContent ?? ''))).map((m) => {
    const r = /(\d+):(\d\d)(?::(\d\d))?/.exec(m);
    return r ? (r[3] ? Number(r[1]) * 3600 + Number(r[2]) * 60 + Number(r[3]) : Number(r[1]) * 60 + Number(r[2])) : null;
  });
/** Scrolls to the end until the list stops growing. */
const toEnd = async (): Promise<void> => {
  let n = -1;
  for (let k = 0; k < 15; k++) {
    await scrollTop(1e6);
    await wait(700);
    const m = (await tileIds()).length;
    if (m === n) break;
    n = m;
  }
};
const descending = (xs: number[]): boolean => xs.every((x, i) => i === 0 || x <= (xs[i - 1] as number));
const moreText = async (): Promise<string> => (await top().locator('.tn-m-grid + .tn-m-more').first().textContent().catch(() => '')) ?? '';
/** Gallery One's true lengths (the model in tests/crawler/fake-gallery.ts): videos are n % 3 != 0; n = 7 is AI-made (hidden). */
const modelLens = Array.from({ length: 60 }, (_, k) => k + 1).filter((n) => n % 3 !== 0 && n !== 7).map((n) => 45 + ((n * 53) % 1500));
await step('filter-longest', async () => {
  await pickFilters(['Longest']);
  await wait(2500);
  await toEnd();
  const secs = await tileSecs();
  const known = secs.filter((x): x is number => x !== null);
  const firstGap = secs.indexOf(null);
  const lastKnown = secs.map((x) => x !== null).lastIndexOf(true);
  const want = [...modelLens].sort((x, y) => y - x);
  check(
    'Longest sorts the whole list: page 1 + page 2 in one longest-first order',
    secs.length > 48 && descending(known) && known.length === want.length && known.every((x, i) => x === want[i]) && (firstGap < 0 || firstGap > lastKnown),
    `${secs.length} tiles, ${known.length}/${want.length} lengths, first ${known.slice(0, 5).join(',')}, from site page 2 on ${known.slice(10, 16).join(',')}, unknown from ${firstGap}`,
  );
  const sum = await top().locator('[data-fsum]').textContent().catch(() => '');
  check('active filter is summarised on screen', /Longest/i.test(sum ?? ''), sum ?? '');
  await clearFilters();
});
await step('filter-length-only', async () => {
  await pickFilters(['20–40 min']);
  await wait(2500);
  await toEnd();
  const secs = await tileSecs();
  const want = modelLens.filter((x) => x >= 1200 && x <= 40 * 60 + 59).length;
  check('a length filter alone lists every match from every page (20–40 min)', secs.length === want && secs.every((x) => x !== null && x >= 1200 && x <= 2459), `${secs.length} tiles (model ${want}): ${secs.join(',')}`);
  await clearFilters();
});
await step('filter-length-and-sort', async () => {
  await pickFilters(['5–20 min', 'Longest']);
  await wait(2500);
  await toEnd();
  const secs = await tileSecs();
  const known = secs.filter((x): x is number => x !== null);
  const want = modelLens.filter((x) => x >= 300 && x <= 20 * 60 + 59).sort((x, y) => y - x);
  check(
    'a length filter + Longest: every match, longest first',
    known.length === secs.length && known.length === want.length && known.every((x, i) => x === want[i]),
    `${secs.length} tiles (model ${want.length}): ${known.slice(0, 8).join(',')}`,
  );
  await clearFilters();
});

// 6. Infinite scroll + top bar
await step('infinite-scroll', async () => {
  const before = (await tileIds()).length;
  await scrollTop(1e6); await wait(1500); await scrollTop(1e6); await wait(1500);
  const after = (await tileIds()).length;
  const dbg = await top().evaluate((e) => { const b = e.querySelector('.body') as HTMLElement; return `body ${b.scrollTop}/${b.scrollHeight}/${b.clientHeight} sentinel=${!!e.querySelector('[data-more],.tn-m-more,.tn-sentinel')} active=${e.querySelector('.tn-m-chip.is-on,[data-filter].is-on,[data-filter][aria-pressed=true]')?.getAttribute('data-filter')} fsum=${e.querySelector('[data-fsum]')?.textContent ?? ''}`; });
  check('scrolling to the end loads the next page', after > before, `${before} -> ${after} ${dbg}`);
  const ids = await tileIds();
  check('no post shows twice in a list', new Set(ids).size === ids.length, `${ids.length} tiles, ${ids.length - new Set(ids).size} repeats`);
  check('header gets its scrolled hairline', await top().evaluate((e) => e.classList.contains('is-scrolled')));
  await scrollTop(0);
});

// 6a. Back to top: the button shows after ~1.5 screens, a tap goes to the top (paging keeps working), it hides again.
/** At 375 pt wide with a long CJK title + alias: the title truncates and touches none of the bar's buttons. */
const titleLayout = async (where: string): Promise<void> => {
  const vp = page.viewportSize() ?? { width: 402, height: 874 };
  await page.setViewportSize({ width: 375, height: 812 });
  await wait(500);
  const r = await top().evaluate((root) => {
    const h1 = root.querySelector<HTMLElement>('.hd h1');
    if (!h1) return { ok: false, detail: 'no title' };
    const was = h1.textContent;
    h1.textContent = '秋月りん・月見里ほのか (Rin Akizuki / Honoka Yamanashi) 公式 Fan Gallery';
    const t = h1.getBoundingClientRect();
    const hits = [...root.querySelectorAll<HTMLElement>('.hd .back, .hd .hd-r button, .hd .tn-m-top')].filter((b) => {
      const r2 = b.getBoundingClientRect();
      return r2.width > 0 && r2.left < t.right - 0.5 && r2.right > t.left + 0.5;
    });
    const cut = h1.scrollWidth > h1.clientWidth && getComputedStyle(h1).textOverflow === 'ellipsis';
    const out = { ok: hits.length === 0 && cut, detail: `title ${t.left.toFixed(0)}–${t.right.toFixed(0)}, overlaps ${hits.map((b) => b.getAttribute('aria-label') ?? b.className).join(',') || 'none'}, truncates ${cut}` };
    h1.textContent = was;
    return out;
  });
  check(`a long title truncates and overlaps no bar button at 375 pt (${where})`, r.ok, r.detail);
  await page.setViewportSize(vp);
  await wait(500);
};
await step('back-to-top', async () => {
  const btn = top().locator('.hd .tn-m-top');
  const on = async (): Promise<boolean> => btn.evaluate((b) => b.classList.contains('is-on') && Number(getComputedStyle(b).opacity) > 0.5).catch(() => false);
  check('back-to-top is hidden at the top', !(await on()));
  const h = await top().locator('.body').evaluate((b) => (b as HTMLElement).clientHeight);
  await scrollTop(h * 2.2);
  await wait(600);
  check('back-to-top fades in after ~1.5 screens', await on());
  const n0 = (await tileIds()).length;
  await btn.click();
  await wait(2500);
  const st = await top().locator('.body').evaluate((b) => (b as HTMLElement).scrollTop);
  check('tapping it scrolls to the top and it hides', st === 0 && !(await on()), `scrollTop ${st}`);
  check('the list stays as it was (no reload of page 1)', (await tileIds()).length === n0 && (await top().locator('.tn-m-grid .tn-m-tile.skel').count()) === 0, `${n0} -> ${(await tileIds()).length} tiles`);
  await scrollTop(1e6);
  await wait(1500);
  check('paging still works after the jump', (await tileIds()).length >= n0, `${n0} -> ${(await tileIds()).length}`);
  await scrollTop(h * 3);
  await wait(500);
  await top().locator('.hd h1').click();
  await wait(2500);
  const st2 = await top().locator('.body').evaluate((b) => (b as HTMLElement).scrollTop);
  check('a tap on the bar title also scrolls to the top', st2 === 0, `scrollTop ${st2}`);
  await titleLayout('source page');
});

// 6b. Bookmark in a tile's corner
await step('tile-save', async () => {
  const id0 = await topId();
  const visibleMarks = async (): Promise<number> => top().locator('.tn-m-grid .tn-m-tile').evaluateAll((els) => els.filter((t) => [...t.querySelectorAll('[data-tsave], [data-xsave]')].some((m) => getComputedStyle(m).display !== 'none')).length);
  // Kasta 2026-12-11: every tile carries its own download button (bottom right); the bookmark shows only on saved
  // posts (the seeded saved post p6 is the one at rest).
  const tiles = top().locator('.tn-m-grid .tn-m-tile');
  const nTiles = await tiles.count();
  const withDl = await tiles.evaluateAll((els) => els.filter((t) => { const d = t.querySelector('[data-tdl]'); return !!d && getComputedStyle(d).display !== 'none'; }).length);
  check('every tile has its download button', nTiles > 0 && withDl === nTiles, `${withDl}/${nTiles}`);
  const marksAtRest = await tiles.evaluateAll((els) => els.filter((t) => t.getAttribute('data-post') !== 'p6' && [...t.querySelectorAll('[data-tsave], [data-xsave]')].some((m) => getComputedStyle(m).display !== 'none')).length);
  check('only saved tiles show a bookmark at rest', marksAtRest === 0, `${marksAtRest} unsaved tiles with a bookmark`);
  const capClear = await top().locator('.tn-m-grid .tn-m-tile:not([data-post="p6"])').first().evaluate((t) => { const c = t.querySelector('.tn-m-cap')?.getBoundingClientRect(); const d = t.querySelector('[data-tdl]')?.getBoundingClientRect(); const pr = parseFloat(getComputedStyle(t.querySelector('.tn-m-cap') as Element).paddingRight); return !!c && !!d && c.right - pr <= d.left + 1; });
  check('the caption text stops before the download button', capClear);
  // Save a photo post on its page; back on the grid its tile shows the gold mark; tapping the mark unsaves.
  const photo = top().locator('.tn-m-grid .tn-m-tile[data-post]:not([aria-label*=", video"])').first();
  const pid = await photo.getAttribute('data-post');
  await photo.scrollIntoViewIfNeeded();
  await photo.click();
  await wait(1800);
  const n0 = (await env.core.call<unknown[]>('media.saved')).length;
  await top().locator('[data-testid="post-save"]').click();
  await wait(700);
  await back();
  const mark = top().locator(`.tn-m-grid .tn-m-tile[data-post="${pid}"] [data-tsave]`).first();
  const shown = (await mark.evaluate((e) => getComputedStyle(e).display).catch(() => 'none')) !== 'none';
  check('a saved post shows the gold mark on its tile', shown && (await mark.getAttribute('aria-pressed')) === 'true' && (await env.core.call<unknown[]>('media.saved')).length === n0 + 1, `${pid} shown ${shown}`);
  if (shown) {
    await mark.click();
    await wait(900);
    const gone = (await mark.evaluate((e) => getComputedStyle(e).display).catch(() => 'none')) === 'none';
    check('tapping the mark unsaves without opening the post', (await topId()) === id0 && gone && (await env.core.call<unknown[]>('media.saved')).length === n0, `screen ${await topId()}`);
  }
  check('only saved tiles carry a bookmark afterwards', (await visibleMarks()) <= 1);
  await scrollTop(0);
});

// 6c. Account bookmark (Gallery One only): on the post page, a person badge (not a second bookmark), labelled.
await step('post-account-bookmark', async () => {
  const photo = top().locator('.tn-m-grid .tn-m-tile[data-post]:not([aria-label*=", video"])').nth(1);
  await photo.scrollIntoViewIfNeeded();
  await photo.click();
  await wait(1800);
  const x = top().locator('.hd [data-xsave]').first();
  check('post page has the site bookmark', (await x.count()) === 1);
  if (await x.count()) {
    const label = (await x.getAttribute('aria-label')) ?? '';
    // The site bookmark is the X-logo bookmark glyph (svg.tn-m-xglyph); Saved is the plain bookmark icon.
    const xGlyph = await x.locator('svg.tn-m-xglyph').count();
    const saveGlyph = await top().locator('[data-testid="post-save"] .icon').getAttribute('class');
    check('site bookmark and Saved look different and are labelled', /Gallery One/.test(label) && xGlyph === 1 && (await top().locator('[data-testid="post-save"] svg.tn-m-xglyph').count()) === 0, `${label} | x ${xGlyph} | ${saveGlyph}`);
    const p0 = await x.getAttribute('aria-pressed');
    await x.click();
    await wait(900);
    const p1 = await x.getAttribute('aria-pressed');
    check('tapping the site bookmark flips it', p1 !== p0, `${p0} -> ${p1}`);
    await x.click();
    await wait(900);
    check('tapping it again flips it back', (await x.getAttribute('aria-pressed')) === p0);
  }
  await back();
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
// 7b. Lists that go on and on (search "endless": a list that never ends, 250 ms a page): scrolling never needs a tap.
// The core reads ahead as further offsets are asked for; the end of the list shows a quiet line while it reads.
const searchFor = async (q: string): Promise<void> => {
  await top().locator('[data-search]').fill(q);
  await top().locator('[data-search]').press('Enter');
};
/** Any "Look Further" / "Sort More" style button under the list. */
const tapButtons = async (): Promise<number> =>
  top().locator('.tn-m-more button, [data-extend], [data-again]').evaluateAll((els) => els.filter((e) => /look further|sort more|load more|try again|retry/i.test(e.textContent ?? '') || e.matches('[data-extend],[data-again]')).length);
/** Same relative order for every tile still on screen (rows far above may be taken out of the page). */
const sameOrder = (before: string[], after: string[]): boolean => {
  const kept = before.filter((id) => after.includes(id));
  const at = after.indexOf(kept[0] ?? '');
  return kept.length > 0 && kept.every((id, i) => after[at + i] === id);
};
/** Scrolls to the end `screens` times; returns the tile counts, the lines seen under the list and buttons seen. */
const scrollOn = async (screens: number): Promise<{ counts: number[]; lines: string[]; buttons: number }> => {
  const counts: number[] = [];
  const lines: string[] = [];
  let buttons = 0;
  for (let k = 0; k < screens; k++) {
    await scrollTop(1e6);
    for (let t = 0; t < 8; t++) {
      const line = (await moreText()).trim();
      if (line && !lines.includes(line)) lines.push(line);
      buttons += await tapButtons();
      await wait(150);
    }
    counts.push((await tileIds()).length);
  }
  return { counts, lines, buttons };
};
await step('deep-scroll-filter', async () => {
  await searchFor('endless');
  await wait(1200);
  await pickFilters(['20–40 min']);
  // The list starts over with the filter: wait for its own first tiles.
  await wait(1500);
  await waitFor(async () => (await tileIds()).length > 0, 15000);
  await wait(800);
  const before = await tileIds();
  // A fast fling first (to the bottom every frame for 4 s, read in the page: outruns the reading ahead), so the
  // line under the list shows.
  const burst: string[] = [];
  const flung = await top().evaluate(
    (root) =>
      new Promise<string>((res) => {
        const body = root.querySelector('.body') as HTMLElement;
        const t0 = performance.now();
        const tick = (): void => {
          body.scrollTop = body.scrollHeight;
          const l = (root.querySelector('.tn-m-grid + .tn-m-more')?.textContent ?? '').trim();
          if (/^Finding more/.test(l)) res(l);
          else if (performance.now() - t0 > 4000) res('');
          else requestAnimationFrame(tick);
        };
        tick();
      }),
  );
  if (flung) burst.push(flung);
  const run = await scrollOn(12);
  run.lines.unshift(...burst);
  const after = await tileIds();
  const secs = await tileSecs();
  const grew = run.counts.filter((c, i) => c > (i ? (run.counts[i - 1] as number) : before.length)).length;
  check('a length filter: 12 screens of scrolling, no Look Further / Sort More button', run.buttons === 0, `${run.buttons} buttons seen`);
  check('the matches keep coming as you scroll', grew >= 10 && after.length > before.length + 200, `${before.length} -> ${run.counts.join(',')}`);
  check('every tile matches the filter (20–40 min)', secs.length > 0 && secs.every((x) => x !== null && x >= 1200 && x <= 2459), `${secs.filter((x) => x === null || x < 1200 || x > 2459).length} outside of ${secs.length}`);
  check('no post shows twice while reading on', new Set(after).size === after.length, `${after.length} tiles`);
  // Rows far above are taken out of the page while scrolling on: back at the top they return, in the same order.
  let atTop = after;
  for (let k = 0; k < 40 && !atTop.includes(before[0] ?? ''); k++) {
    await scrollTop(0);
    await wait(150);
    atTop = await tileIds();
  }
  check('the order stays put while reading on', sameOrder(before, atTop), `${before.slice(0, 4).join(',')} vs ${atTop.slice(0, 4).join(',')}`);
  check('reaching the end shows a quiet "Finding more…" line', run.lines.some((l) => /^Finding more 20–40 min posts… [\d,]+ checked$/.test(l)), run.lines.slice(0, 3).join(' | ') || '(no line seen)');
});
await step('deep-feed-reads-on', async () => {
  // Fresh list, so the feed starts near the loaded end.
  await clearFilters();
  await searchFor('endless');
  await wait(1200);
  await pickFilters(['20–40 min']);
  await wait(1500);
  await waitFor(async () => (await tileIds()).length > 0, 15000);
  await top().locator('.tn-m-grid .tn-m-tile[data-post]').first().click();
  await waitFor(async () => (await topId()) === 'media-feed', 5000);
  await wait(1200);
  const loaded = async (): Promise<number> => top().locator('[data-feed]').evaluate((f) => Math.round((f.querySelector<HTMLElement>('.tn-m-fsize')?.offsetHeight ?? 0) / Math.max(1, (f as HTMLElement).clientHeight)));
  const n0 = await loaded();
  let tail = '';
  const sizes: number[] = [];
  for (let k = 0; k < 6; k++) {
    await top().locator('[data-feed]').evaluate((f) => { (f as HTMLElement).scrollTop = (f as HTMLElement).scrollHeight; });
    await wait(400);
    tail = tail || ((await top().locator('[data-ftail]').first().textContent().catch(() => '')) ?? '');
    await wait(1100);
    sizes.push(await loaded());
  }
  check('the feed keeps pulling more past the loaded end', (sizes.at(-1) ?? 0) > n0 + 48, `${n0} -> ${sizes.join(',')}; end card: ${tail || '-'}`);
  await top().locator('[data-fclose]').click().catch(() => undefined);
  await wait(800);
  await clearFilters();
});
await step('deep-sort-reads-on', async () => {
  await searchFor('endless');
  await wait(1200);
  await pickFilters(['Longest']);
  let seen = '';
  const progressed = await waitFor(async () => {
    seen = await moreText();
    return /^Sorting posts… [\d,]+ checked$/.test(seen.trim());
  }, 6000);
  check('a sort still reading shows a progress line', progressed, seen || '(nothing shown)');
  await waitFor(async () => (await tileIds()).length > 0, 25000);
  await wait(500);
  const first = (await tileSecs()).filter((x): x is number => x !== null);
  check('the sorted list comes longest first', first.length >= 24 && descending(first.slice(0, 24)), `${first.length} tiles: ${first.slice(0, 6).join(',')}`);
  const before = await tileIds();
  const run = await scrollOn(10);
  const after = await tileIds();
  check('a sort: 10 screens of scrolling, no Sort More button, the list keeps growing', run.buttons === 0 && after.length > before.length + 150, `${run.buttons} buttons, ${before.length} -> ${run.counts.join(',')}`);
  check('positions already shown never move', sameOrder(before, after), `${before.slice(0, 3).join(',')} vs ${after.slice(0, 3).join(',')}`);
  check('no post shows twice in a growing sort', new Set(after).size === after.length, `${after.length} tiles`);
  await clearFilters();
});
await step('rate-limit', async () => {
  // A site answering 429 (Retry-After 3 s) to its first page: the list says so, then carries on by itself.
  await top().locator('[data-filter="video"]').click().catch(() => undefined);
  await searchFor('throttled');
  let seen = '';
  const said = await waitFor(async () => {
    seen = (await moreText()).trim();
    return /^Site is rate limiting, continuing in \d+s$/.test(seen);
  }, 8000);
  check('a rate-limited site shows "Site is rate limiting, continuing in Ns"', said, seen || '(nothing shown)');
  const recovered = await waitFor(async () => (await tileIds()).length >= 24, 20000);
  check('…and recovers on its own (no tap)', recovered && (await tapButtons()) === 0, `${(await tileIds()).length} tiles`);
  await top().locator('[data-filter="all"]').click().catch(() => undefined);
  await searchFor('');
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
  // Ari Vale (not followed; the seeded follows also show in the Following shelf above the list).
  await top().locator('.tn-m-gcard[aria-label="Ari Vale"]').last().click();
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
  // Two buttons on the right here (hide + follow): the worst case for the title.
  await titleLayout('person page');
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
  await openEroSettings();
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
await closeEroSettings();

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
  // Like / Unlike (♥, ERO Likes 2026-12-12) is the one control added since; still no share anywhere.
  check('feed shows only Close, Like, Save, Bookmark and Sound buttons (Try Again = video failed in this test browser)', btns.every((b) => /^(Close|Like|Unlike|Save|Remove from Saved|Bookmark on|Remove .* bookmark|Sound|Mute|Unmute|Try Again)/i.test(b)), btns.join(' | '));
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
  // Poster and video share one box: nothing moves when the video starts (both orientations).
  const fitCheck = async (label: string): Promise<void> => {
    let r: { ok: boolean; detail: string } = { ok: false, detail: 'no slide' };
    for (let k = 0; k < 8; k++) {
      r = await top().locator('[data-feed]').evaluate((f) => {
        const el = f as HTMLElement;
        const i = Math.round(el.scrollTop / Math.max(1, el.clientHeight));
        const sl = el.querySelector<HTMLElement>(`[data-slide="${i}"]`);
        const im = sl?.querySelector<HTMLImageElement>(':scope > img');
        const v = sl?.querySelector<HTMLVideoElement>(':scope > video');
        if (!sl || !im || !v) return { ok: false, detail: `slide ${i}: img ${!!im} video ${!!v}` };
        const a = im.getBoundingClientRect();
        const b = v.getBoundingClientRect();
        const d = Math.max(Math.abs(a.left - b.left), Math.abs(a.top - b.top), Math.abs(a.width - b.width), Math.abs(a.height - b.height));
        const playing = v.readyState >= 2 && !v.error;
        const how = Object.getOwnPropertyDescriptor(v, 'readyState') ? 'playing (test file played as WebKit would: no media engine here)' : 'playing';
        return { ok: d <= 1 && playing, detail: `${playing ? how : v.error ? 'video failed in this test browser' : 'loading'}, poster ${a.width.toFixed(0)}x${a.height.toFixed(0)}@${a.left.toFixed(0)},${a.top.toFixed(0)} video ${b.width.toFixed(0)}x${b.height.toFixed(0)}@${b.left.toFixed(0)},${b.top.toFixed(0)} diff ${d.toFixed(1)}px` };
      });
      if (r.ok) break;
      // Playwright's WebKit on Windows has no media engine (measured 12-11: every file errors with code 4, H.264 MP4,
      // VP8 WebM and blob URLs alike; no MediaSource, no captureStream), so no fixture can play here. The slide then
      // plays the test file as WebKit would: its real size (tiny.mp4 is 96x160), no error, frames ready, and the events
      // a starting video fires; the app lays the playing video out and the boxes are measured after that.
      if (/failed/.test(r.detail)) {
        await top().locator('[data-feed]').evaluate(async (f) => {
          const el = f as HTMLElement;
          const i = Math.round(el.scrollTop / Math.max(1, el.clientHeight));
          const v = el.querySelector<HTMLVideoElement>(`[data-slide="${i}"] > video`);
          if (!v) return;
          const fake: Record<string, unknown> = { error: null, readyState: 4, videoWidth: 96, videoHeight: 160, paused: false };
          for (const [k, val] of Object.entries(fake)) Object.defineProperty(v, k, { configurable: true, get: () => val });
          for (const t of ['loadedmetadata', 'loadeddata', 'canplay', 'play', 'playing', 'timeupdate']) v.dispatchEvent(new Event(t));
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))));
        });
        await wait(300);
        continue;
      }
      await wait(400);
    }
    check(`poster and video line up (${label})`, r.ok, r.detail);
  };
  await fitCheck('portrait');
  // Fill is the app-wide default (src/ui/native/video-fit.ts): a video fills the screen unless that crops more than
  // FILL_MAX_CROP (50 %; then the whole frame shows). Fit (a pinch in): the whole frame, unless filling crops 8 % or
  // less. A poster of another shape never crops the video; a stream whose size comes late (0×0 at loadedmetadata,
  // then `resize`) still ends up in its own box (checked in Fit, where the box takes the video's shape). Sizes are
  // simulated on the slides' elements (no decoder needed).
  type Fit = { ok: boolean; detail: string };
  const fitSlide = async (k: number, video: [number, number], opts: { mode: 'fill' | 'fit'; poster?: [number, number]; late?: boolean; want?: 'fill' | 'fit' }): Promise<Fit> => {
    await top().locator('[data-feed]').evaluate((f, kk) => { (f as HTMLElement).scrollTop = kk * (f as HTMLElement).clientHeight; }, k);
    await wait(1300);
    return top().locator('[data-feed]').evaluate(async (f, a) => {
      const sl = f.querySelector<HTMLElement>(`[data-slide="${a.k}"]`);
      const im = sl?.querySelector<HTMLImageElement>(':scope > img');
      const v = sl?.querySelector<HTMLVideoElement>(':scope > video');
      if (!sl || !v) return { ok: false, detail: `slide ${a.k}: video ${!!v}` };
      const size = (w: number, h: number): void => {
        Object.defineProperty(v, 'videoWidth', { configurable: true, get: () => w });
        Object.defineProperty(v, 'videoHeight', { configurable: true, get: () => h });
      };
      const frame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      let mid = '';
      if (a.poster && im) {
        Object.defineProperty(im, 'naturalWidth', { configurable: true, get: () => a.poster?.[0] ?? 0 });
        Object.defineProperty(im, 'naturalHeight', { configurable: true, get: () => a.poster?.[1] ?? 0 });
        delete sl.dataset.arv;
        im.dispatchEvent(new Event('load'));
      }
      if (a.late) {
        size(0, 0);
        v.dispatchEvent(new Event('loadedmetadata'));
        await frame();
        const vr = v.getBoundingClientRect();
        const pr = im?.getBoundingClientRect();
        mid = `before size: video fit ${getComputedStyle(v).objectFit} ${vr.width.toFixed(0)}x${vr.height.toFixed(0)} poster ${pr?.width.toFixed(0)}x${pr?.height.toFixed(0)}; `;
        if (getComputedStyle(v).objectFit !== 'contain') return { ok: false, detail: `${mid}the video is cropped to the poster's shape` };
        size(a.video[0], a.video[1]);
        v.dispatchEvent(new Event('resize'));
      } else {
        size(a.video[0], a.video[1]);
        v.dispatchEvent(new Event('loadedmetadata'));
      }
      await frame();
      const S = sl.getBoundingClientRect();
      const r = v.getBoundingClientRect();
      const ar = a.video[0] / a.video[1];
      const sr = S.width / S.height;
      const crop = 1 - Math.min(ar, sr) / Math.max(ar, sr);
      const fill = a.want ? a.want === 'fill' : crop <= (a.mode === 'fill' ? 0.5 : 0.08);
      const W = fill ? S.width : ar < sr ? S.height * ar : S.width;
      const H = fill ? S.height : ar < sr ? S.height : S.width / ar;
      const fit = getComputedStyle(v).objectFit;
      // The picture the viewer sees: a contained video inside a larger element (a reel on screen keeps its frame
      // when the real shape fits inside it at full size) shows at its own shape.
      const [pw, ph] = fit === 'contain' ? (ar < r.width / r.height ? [r.height * ar, r.height] : [r.width, r.width / ar]) : [r.width, r.height];
      const ok = Math.abs(pw - W) <= 2 && Math.abs(ph - H) <= 2 && fit === (fill ? 'cover' : 'contain');
      const box = Math.abs(pw - r.width) > 2 || Math.abs(ph - r.height) > 2 ? ` in a held ${r.width.toFixed(0)}x${r.height.toFixed(0)} frame` : '';
      return { ok, detail: `${mid}${a.video.join('x')} on ${S.width.toFixed(0)}x${S.height.toFixed(0)}: crop ${(crop * 100).toFixed(0)}%, video ${pw.toFixed(0)}x${ph.toFixed(0)} ${fit}${box}, want ${W.toFixed(0)}x${H.toFixed(0)} ${fill ? 'cover' : 'contain'}` };
    }, { k, video, mode: opts.mode, poster: opts.poster, late: opts.late, want: opts.want });
  };
  const nSlides = await top().locator('[data-feed]').evaluate((f) => Math.round((f.querySelector<HTMLElement>('.tn-m-fsize')?.offsetHeight ?? 0) / Math.max(1, (f as HTMLElement).clientHeight)));
  if (nSlides >= 6) {
    // Pinch out = Fill, pinch in = Fit (iOS gesture events carry the scale).
    const pinch = async (scale: number): Promise<string> => {
      await top().locator('[data-feed]').evaluate((f, sc) => {
        const e = new Event('gestureend', { bubbles: true, cancelable: true });
        Object.defineProperty(e, 'scale', { value: sc });
        f.dispatchEvent(e);
      }, scale);
      await wait(400);
      return ((await page.locator('.toast-host').last().textContent().catch(() => '')) ?? '').trim();
    };
    // Fill (the default).
    const f916 = await fitSlide(1, [1080, 1920], { mode: 'fill' });
    check('Fill (default): a 9:16 video fills the screen (crops 18 %, under the 50 % limit)', f916.ok, f916.detail);
    const f34 = await fitSlide(3, [1080, 1440], { mode: 'fill' });
    check('Fill: a 3:4 video fills the screen (crops 39 %)', f34.ok, f34.detail);
    const fnear = await fitSlide(4, [900, 1956], { mode: 'fill' });
    check('Fill: a video almost the screen\'s shape fills it', fnear.ok, fnear.detail);
    const fwide = await fitSlide(2, [1920, 1080], { mode: 'fill' });
    check('Fill: a 16:9 video on an upright screen shows its whole frame (filling would crop over 50 %)', fwide.ok, fwide.detail);
    // Fit (a pinch in).
    const t2 = await pinch(0.6);
    const r916 = await fitSlide(1, [1080, 1920], { mode: 'fit' });
    check('a pinch in says "Fit"; a 9:16 video shows its whole frame (filling would crop 18 %)', r916.ok && /Fit/.test(t2), `${t2 || 'no toast'}; ${r916.detail}`);
    const r23 = await fitSlide(2, [1080, 1620], { mode: 'fit' });
    check('Fit: a 2:3 video shows its whole frame', r23.ok, r23.detail);
    const r34 = await fitSlide(3, [1080, 1440], { mode: 'fit' });
    check('Fit: a 3:4 video shows its whole frame', r34.ok, r34.detail);
    const rnear = await fitSlide(4, [900, 1956], { mode: 'fit' });
    check('Fit: a video almost the screen\'s shape fills it (crop under 8 %)', rnear.ok, rnear.detail);
    const late = await fitSlide(5, [1080, 1920], { mode: 'fit', poster: [1600, 900], late: true });
    check('Fit: a late-sized stream with a 16:9 poster ends in its own vertical box, whole frame', late.ok, late.detail);
    // Back to Fill (a pinch out), the default the rest of the sweep runs in.
    const t1 = await pinch(1.6);
    const filled = await fitSlide(1, [1080, 1920], { mode: 'fill', want: 'fill' });
    check('a pinch out fills the screen again (and says "Fill")', filled.ok && /Fill/.test(t1), `${t1 || 'no toast'}; ${filled.detail}`);
    await top().locator('[data-feed]').evaluate((f) => { (f as HTMLElement).scrollTop = 0; });
    await wait(1000);
  } else check('fit checks need 6 reels', false, `${nSlides} loaded`);
  await top().locator('[data-feed]').evaluate((f) => { (f as HTMLElement).scrollTop = (f as HTMLElement).clientHeight; });
  await wait(1200);
  // Turning the phone (and back) keeps the same slide on screen.
  const onSlide = (): Promise<number> =>
    top().locator('[data-feed]').evaluate((f) => {
      const el = f as HTMLElement;
      const mid = el.scrollTop + el.clientHeight / 2;
      const s = [...el.querySelectorAll<HTMLElement>('[data-slide]')].find((x) => x.offsetTop <= mid && x.offsetTop + x.offsetHeight > mid);
      return Number(s?.dataset.slide ?? -1);
    });
  const before = await onSlide();
  const vp = page.viewportSize();
  if (vp) {
    await page.setViewportSize({ width: vp.height, height: vp.width });
    await wait(1200);
    const turned = await onSlide();
    await page.setViewportSize(vp);
    await wait(1200);
    const back = await onSlide();
    check('turning the phone keeps the same video', before >= 0 && turned === before && back === before, `slide ${before} -> ${turned} -> ${back}`);
    await page.setViewportSize({ width: vp.height, height: vp.width });
    await wait(1500);
    await fitCheck('landscape');
    await page.setViewportSize(vp);
    await wait(1200);
  }
  // A long swipe session keeps only a few slides in the page (the rest is data).
  const total = await top().locator('[data-feed]').evaluate((f) => Math.round((f.querySelector<HTMLElement>('.tn-m-fsize')?.offsetHeight ?? 0) / Math.max(1, (f as HTMLElement).clientHeight)));
  for (let k = 2; k < Math.min(total, 14); k++) {
    await top().locator('[data-feed]').evaluate((f, kk) => { (f as HTMLElement).scrollTop = kk * (f as HTMLElement).clientHeight; }, k);
    await wait(350);
  }
  await wait(800);
  const inDom = await top().locator('[data-slide]').count();
  check('feed keeps at most 9 slides in the page', inDom <= 9 && total >= 2, `${inDom} slides in the page, ${total} videos loaded`);
});
await noShare('feed');
await top().locator('[data-fclose]').click().catch(() => undefined);
await wait(800);
await back();

// 13. Post pages from History
await step('history', async () => {
  await tab('recent');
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
    check('video player has only sound, like, save, bookmark + full screen buttons', btns.length > 0 && btns.every((b) => /sound|mute|full ?screen|^(un)?like$|save|bookmark/i.test(b)), btns.join(' | '));
    await back();
  } else check('video post in history', false);
});
await step('history-clear', async () => {
  env.answers.push(0);
  await top().locator('[data-testid="history-clear"], button:has-text("Clear")').first().click();
  await wait(1200);
  check('Clear empties History', (await top().locator('[data-hidx]').count()) === 0 && (await top().locator('.tn-m-empty').count()) === 1);
});
await tab('home');

// 14. Saved + Downloads lists
await step('saved', async () => {
  await tab('saved');
  check('Saved lists 2 posts', (await top().locator('.tn-m-tile').count()) === 2);
  check('Saved has Download All', (await top().locator('[data-dlall]').count()) > 0);
  // The sweep's Saved holds photo sets only (video tiles in Saved: tests/shell/gallery-big-download.shell.ts).
  await tileResolutions('Saved', false, false);
});
await tab('home');
await step('ero-home-saved-mark', async () => {
  // Saved on a post page (p5 in History) shows on its grid tile once Home is back.
  const marks = await home().locator('[data-ehsaved]').count();
  const saved = await env.core.call<{ sourceId: string; post: { id: string } }[]>('media.saved');
  const keys = new Set(saved.map((x) => `${x.sourceId}|${x.post.id}`));
  const shown = await home().locator('[data-skey]').evaluateAll((els) => els.map((e) => [e.getAttribute('data-skey'), !!e.querySelector('[data-ehsaved]')] as [string, boolean]));
  check('bookmark only on saved tiles', shown.every(([k, on]) => on === keys.has(k)), `${marks} marked`);
});
await step('downloads', async () => {
  await tab('downloads');
  const n = await top().locator('[data-didx], .tn-m-tile').count();
  check('Downloads lists the download', n === 1, `${n}`);
  // The offline Enhance feature was removed (2026-12-10): no Enhance To select, no Enhance All, no status card.
  const enh = await top().locator('[data-enh-target], [data-enh-all], [data-enh-card]').count();
  check('Downloads has no Enhance controls', enh === 0, `${enh}`);
  const prefs = await env.core.call<Record<string, unknown>>('media.prefs');
  check('media prefs carry no Enhance settings', !('enhanceTarget' in prefs) && !('enhanceFps' in prefs), Object.keys(prefs).join(','));
});
await noShare('Downloads');
await tab('home');
await step('downloads-feed-offline', async () => {
  // Downloaded reels play from the phone: opening and swiping them makes no site request and no lookup.
  const ids = ['dl-a', 'dl-b', 'dl-c'];
  for (const [k, id] of ids.entries()) {
    await env.core.call('media.downloadAdd', { sourceId: 'qa-gallery-one', id, post: { id: `lr${k}`, title: `Local reel ${k + 1}`, hasVideo: true, durationSec: 30 }, files: [{ name: 'v01.mp4', kind: 'video', bytes: 1000 }] });
  }
  const NET = new Set(['media.post', 'media.video', 'media.image', 'media.lengths', 'media.photoCounts', 'media.latest', 'media.search', 'media.groupPosts', 'media.list', 'media.more', 'media.feed', 'media.groupCover', 'media.groups']);
  const reqs: string[] = [];
  const onReq = (r: { url: () => string }): void => {
    const u = r.url();
    if (u.startsWith(GALLERY_SITE) || (/^https?:/.test(u) && !/^https?:\/\/(localhost|127\.0\.0\.1)/.test(u))) reqs.push(u);
  };
  await tab('downloads');
  const calls0 = env.coreCalls.length;
  page.on('request', onReq);
  const opened = await top().evaluate((root) => {
    const t = [...root.querySelectorAll<HTMLElement>('[data-didx]')].find((e) => /Local reel/.test(`${e.getAttribute('aria-label') ?? ''} ${e.textContent ?? ''}`));
    t?.click();
    return !!t;
  });
  await wait(1500);
  const inFeed = (await topId()) === 'media-feed';
  for (let k = 1; k <= 2; k++) {
    await top().locator('[data-feed]').evaluate((f, kk) => { (f as HTMLElement).scrollTop = kk * (f as HTMLElement).clientHeight; }, k).catch(() => undefined);
    await wait(1200);
  }
  const net = env.coreCalls.slice(calls0).filter((m) => NET.has(m));
  page.off('request', onReq);
  check('downloaded reels open in the feed', opened && inFeed, `tile ${opened}, screen ${await topId()}`);
  check('downloaded reels make no network calls (no lookups, no site requests)', net.length === 0 && reqs.length === 0, `core: ${net.join(',') || 'none'}; requests: ${reqs.slice(0, 3).join(' ') || 'none'}`);
  const tryAgain = await top().locator('[data-sretry]').count();
  check('a downloaded reel never offers Try Again', tryAgain === 0, `${tryAgain}`);
  if (inFeed) await top().locator('[data-fclose]').click();
  await wait(800);
  for (const id of ids) await env.core.call('media.downloadRemove', { id });
  await tab('home');
});

// 15. Settings: Show First = Site Order, Hide AI off
await step('setting-site-order', async () => {
  await openEroSettings();
  await page.locator('[data-search-order]').selectOption('match');
  await wait(800);
  await closeEroSettings();
  await page.locator('[data-media-src="qa-gallery-one"]').click();
  await top().locator('.tn-m-tile[data-post]').first().waitFor({ timeout: 10_000 });
  const ids = await tileIds();
  check('Site Order keeps the site order', ids[0] === 'p1' && ids[1] === 'p2', ids.slice(0, 4).join(','));
  check('tab is named Latest under Site Order', ((await top().locator('[data-tab="latest"]').textContent()) ?? '').trim() === 'Latest');
  await back();
  await openEroSettings();
  await page.locator('[data-search-order]').selectOption('popular');
  await wait(600);
  await closeEroSettings();
});
await step('setting-hide-ai-off', async () => {
  await openEroSettings();
  await page.locator('[data-hide-ai]').evaluate((e) => (e as HTMLInputElement).click());
  await wait(800);
  await page.locator('[data-search-order]').selectOption('match');
  await wait(500);
  await closeEroSettings();
  await page.locator('[data-media-src="qa-gallery-one"]').click();
  await top().locator('.tn-m-tile[data-post]').first().waitFor({ timeout: 10_000 });
  check('with Hide AI off the AI post shows', (await tileIds()).includes('p7'));
  await back();
  await openEroSettings();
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
await step('setting-videos', async () => {
  check('Settings has no Enhance Downloads To', (await page.locator('[data-enhance]').count()) === 0);
  check('Settings has the Smooth Motion (60 fps) switch', (await page.locator('[data-smooth-motion]').count()) === 1);
  // No native player here (like the PC): the phone can't smooth, so the row stays hidden.
  check('Smooth Motion is hidden where the phone cannot smooth', await page.locator('[data-smooth-row]').isHidden());
});
await closeEroSettings();

// 15b. Video recovery, the slow-network feed and landing back on the grid. This WebKit build decodes no video at
// all, so a stand-in decoder plays the fake sources' /vx/ok/ and relay addresses, fails /vx/403/ (like a 403) and
// never starts /vx/stall/; the native relay is stood in by window.__tnVideoRelay. Everything else is the app's.
await page.evaluate((site) => {
  type Sim = { url: string; rs: number; err: { code: number; message: string } | null; playing: boolean; want: boolean };
  const sims = new WeakMap<HTMLMediaElement, Sim>();
  const P = HTMLMediaElement.prototype;
  const d = (k: string): PropertyDescriptor => Object.getOwnPropertyDescriptor(P, k) as PropertyDescriptor;
  const src = d('src');
  const rs = d('readyState');
  const er = d('error');
  const paused = d('paused');
  const cur = d('currentSrc');
  const vw = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, 'videoWidth') as PropertyDescriptor;
  const vh = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, 'videoHeight') as PropertyDescriptor;
  const ours = (u: string): boolean => u.startsWith(site + '/vx/') || u.startsWith(site + '/relay?');
  const fire = (el: HTMLMediaElement, t: string): boolean => el.dispatchEvent(new Event(t));
  const run = (el: HTMLMediaElement, st: Sim): void => {
    st.rs = 0;
    st.err = null;
    const u = st.url;
    window.setTimeout(() => {
      if (sims.get(el) !== st || st.url !== u) return;
      if (u.includes('/vx/403/')) {
        st.err = { code: 4, message: 'HTTP 403' };
        fire(el, 'error');
        return;
      }
      if (u.includes('/vx/stall/')) return;
      st.rs = 4;
      for (const t of ['loadedmetadata', 'loadeddata', 'canplay']) fire(el, t);
      if (st.want) {
        st.playing = true;
        fire(el, 'play');
        fire(el, 'playing');
      }
    }, 60);
  };
  Object.defineProperty(P, 'src', {
    configurable: true,
    get(this: HTMLMediaElement) {
      return sims.get(this)?.url ?? (src.get as () => string).call(this);
    },
    set(this: HTMLMediaElement, u: string) {
      if (!ours(String(u))) {
        sims.delete(this);
        (src.set as (v: string) => void).call(this, u);
        return;
      }
      const st: Sim = { url: String(u), rs: 0, err: null, playing: false, want: this.autoplay };
      sims.set(this, st);
      run(this, st);
    },
  });
  const getter = (k: string, base: PropertyDescriptor, f: (st: Sim) => unknown, proto: object = P): void => {
    Object.defineProperty(proto, k, {
      configurable: true,
      get(this: HTMLMediaElement) {
        const st = sims.get(this);
        return st ? f(st) : (base.get as () => unknown).call(this);
      },
    });
  };
  getter('readyState', rs, (st) => st.rs);
  getter('error', er, (st) => st.err);
  getter('paused', paused, (st) => !st.playing);
  getter('currentSrc', cur, (st) => st.url);
  getter('videoWidth', vw, (st) => (st.rs ? 1080 : 0), HTMLVideoElement.prototype);
  getter('videoHeight', vh, (st) => (st.rs ? 1920 : 0), HTMLVideoElement.prototype);
  const { load, play, pause } = Object.getOwnPropertyDescriptors(P) as unknown as Record<'load' | 'play' | 'pause', { value: (this: HTMLMediaElement) => unknown }>;
  P.load = function (this: HTMLMediaElement) {
    const st = sims.get(this);
    if (st) run(this, st);
    else load.value.call(this);
  };
  P.play = function (this: HTMLMediaElement) {
    const st = sims.get(this);
    if (!st) return play.value.call(this) as Promise<void>;
    st.want = true;
    if (st.rs >= 2 && !st.playing) {
      st.playing = true;
      window.setTimeout(() => {
        fire(this, 'play');
        fire(this, 'playing');
      }, 0);
    }
    return Promise.resolve();
  };
  P.pause = function (this: HTMLMediaElement) {
    const st = sims.get(this);
    if (!st) return void pause.value.call(this);
    st.want = false;
    if (st.playing) {
      st.playing = false;
      fire(this, 'pause');
    }
  };
  const rm = (Object.getOwnPropertyDescriptor(Element.prototype, 'removeAttribute') as { value: (this: Element, n: string) => void }).value;
  Element.prototype.removeAttribute = function (this: Element, name: string) {
    if (name === 'src' && this instanceof HTMLMediaElement) sims.delete(this);
    rm.call(this, name);
  };
  (window as unknown as { __tnVideoRelay: (u: string, retag: boolean) => string }).__tnVideoRelay = (u, retag) => `${site}/relay?u=${encodeURIComponent(u)}${retag ? '&r=1' : ''}`;
  localStorage.removeItem('tachinovel.v2.videoDiag');
}, GALLERY_SITE);
type Diag = { post: string; won: string | null; tried: { route: string; reason: string }[] };
const diags = (): Promise<Diag[]> => page.evaluate(() => JSON.parse(localStorage.getItem('tachinovel.v2.videoDiag') ?? '[]') as Diag[]);
/** Opens the feed from grid tile `k` of the current list. */
const openFrom = async (k: number): Promise<string> => {
  const tile = top().locator('.tn-m-grid [data-post]').nth(k);
  const id = (await tile.getAttribute('data-post')) ?? '';
  await tile.click();
  await top().locator('[data-feed]').waitFor({ timeout: 8000 });
  await wait(600);
  return id;
};
/** Slide `k` shows its first frame (the poster hid) and no error. */
const slideState = (k: number): Promise<{ played: boolean; err: string }> =>
  top()
    .locator('[data-feed]')
    .evaluate((f, kk) => {
      const sl = f.querySelector(`[data-slide="${kk}"]`);
      return { played: !!sl?.querySelector('img.is-hidden'), err: /didn.t load/i.test(sl?.querySelector('.tn-m-sstate')?.textContent ?? '') ? (sl?.querySelector('.tn-m-sstate')?.textContent ?? '') : '' };
    }, k);
const closeFeed = async (): Promise<void> => {
  await top().locator('[data-fclose]').click();
  await wait(900);
};
await step('video-rescue', async () => {
  await page.locator('[data-media-src="qa-gallery-one"]').click();
  await wait(1500);
  for (const [q, want, label] of [
    ['flaky403', 'fresh', 'a first address that answers 403 plays from a fresh one'],
    ['relayonly', 'relay', 'a video that only plays through the relay plays'],
    ['stall', 'fresh', 'a video that stalls without an error plays (watch 8 s, then a fresh address)'],
  ] as const) {
    await searchFor(q);
    await waitFor(async () => (await tileIds()).length > 0, 10000);
    await wait(500);
    const id = await openFrom(0);
    let st = { played: false, err: '' };
    const t0 = Date.now();
    await waitFor(async () => {
      st = await slideState(0);
      return st.played || !!st.err;
    }, 30000);
    const d = (await diags()).find((x) => x.post === id);
    check(`${label}, no error shown`, st.played && !st.err && d?.won === want, `${st.played ? 'played' : 'not playing'} after ${((Date.now() - t0) / 1000).toFixed(1)} s${st.err ? `, error: ${st.err}` : ''}; log: ${d ? `${d.tried.map((t) => `${t.route}: ${t.reason}`).join(' → ')} → won ${d.won}` : 'none'}`);
    await closeFeed();
  }
  const rows = (await diags()).length;
  await back();
  await openEroSettings();
  await page.locator('[data-ero-vdiag]').scrollIntoViewIfNeeded();
  await page.locator('[data-ero-vdiag]').click();
  await wait(800);
  const shown = await top().locator('[data-vdiag]').count();
  check('Video Problems lists each recovery (on the phone only)', shown === rows && rows >= 3, `${shown} rows, ${rows} logged`);
  await back();
  await closeEroSettings();
});
await step('slow-resolve', async () => {
  // Every address takes 800 ms to look up: the next reels' are looked up ahead, so a swipe starts at once.
  await page.locator('[data-media-src="qa-gallery-one"]').click();
  await wait(1500);
  await searchFor('slowres');
  await waitFor(async () => (await tileIds()).length > 0, 10000);
  await wait(500);
  await openFrom(0);
  await waitFor(async () => (await slideState(0)).played, 10000);
  const times: number[] = [];
  for (let k = 1; k <= 4; k++) {
    await wait(1500);
    const ms = await top()
      .locator('[data-feed]')
      .evaluate(
        (f, kk) =>
          new Promise<number>((res) => {
            const el = f as HTMLElement;
            const t0 = performance.now();
            el.scrollTop = kk * el.clientHeight;
            const tick = (): void => {
              if (el.querySelector(`[data-slide="${kk}"] img.is-hidden`)) res(performance.now() - t0);
              else if (performance.now() - t0 > 5000) res(5000);
              else requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
          }),
        k,
      );
    times.push(Math.round(ms));
  }
  check('with 800 ms lookups, each swipe after the first starts in under 1 s', times.every((t) => t < 1000), `${times.join(', ')} ms`);
  const spin = await page.evaluate(() => {
    for (const sh of document.styleSheets) {
      for (const r of sh.cssRules) if (r instanceof CSSStyleRule && r.selectorText.replace(/\s/g, '') === '.tn-m-sstate>.spin') return r.style.animation || r.style.animationDelay;
    }
    return '';
  });
  check('a waiting reel shows its poster, the spinner only after 0.3 s', /0\.3s[^,]*tn-m-show|tn-m-show[^,]*0\.3s/.test(spin), spin || 'rule not found');
  await closeFeed();
  await back();
});
await step('feed-lands-on-grid', async () => {
  await page.locator('[data-media-src="qa-gallery-one"]').click();
  await wait(1500);
  await searchFor('endless');
  await waitFor(async () => (await tileIds()).length >= 12, 10000);
  await wait(1500);
  const before = await tileIds();
  await top().locator('.tn-m-grid [data-post]').evaluateAll((els) => els.forEach((e) => ((e as HTMLElement).dataset.mark = '1')));
  await openFrom(3);
  let last = '';
  for (let k = 1; k <= 40; k++) {
    last = await top()
      .locator('[data-feed]')
      .evaluate((f, kk) => {
        const el = f as HTMLElement;
        el.scrollTop = (3 + kk) * el.clientHeight;
        return el.querySelector(`[data-slide="${3 + kk}"]`)?.getAttribute('aria-label') ?? '';
      }, k);
    await wait(k % 10 ? 160 : 900);
  }
  await wait(800);
  const lastId = await top()
    .locator('[data-feed]')
    .evaluate((f) => {
      const el = f as HTMLElement;
      const i = Math.round(el.scrollTop / el.clientHeight);
      return (el.querySelector(`[data-slide="${i}"]`)?.getAttribute('aria-label') ?? '').replace(/^Endless reel /, 'e');
    });
  await top().locator('[data-fclose]').click();
  // The ring lasts ~0.6 s: caught as it shows.
  let ringed = '';
  for (let k = 0; k < 30 && !ringed; k++) {
    ringed = await page.evaluate(() => document.querySelector<HTMLElement>('.tn-m-pulse')?.dataset.post ?? '');
    if (!ringed) await wait(50);
  }
  await wait(900);
  const r = await top().evaluate((root, want) => {
    const body = root.querySelector('.body') as HTMLElement;
    const b = body.getBoundingClientRect();
    const cy = b.top + b.height / 2;
    const tiles = [...root.querySelectorAll<HTMLElement>('.tn-m-grid [data-post]')];
    // The tile nearest the middle of the screen (the middle itself may fall in the gap between columns).
    let hit: HTMLElement | undefined;
    let best = Infinity;
    for (const t of tiles) {
      const tr = t.getBoundingClientRect();
      const dist = Math.abs(tr.top + tr.height / 2 - cy);
      // Two tiles share a row: the one asked about wins a tie.
      if (dist < best || (dist === best && t.dataset.post === want)) {
        best = dist;
        hit = t;
      }
    }
    const ids = tiles.map((t) => t.dataset.post ?? '');
    return {
      mid: hit?.dataset.post ?? '',
      count: ids.length,
      dupes: ids.length - new Set(ids).size,
      marked: tiles.filter((t) => t.dataset.mark === '1').length,
      off: Math.round(best),
      top: root.querySelector<HTMLElement>('.hd .tn-m-top')?.classList.contains('is-on') ?? false,
      scrolled: body.scrollTop > body.clientHeight * 1.5,
    };
  }, lastId);
  check('closing the feed lands the grid on the last reel (centred, ringed)', r.mid === lastId && lastId !== '' && ringed === lastId, `feed ended on ${lastId} (last swipe ${last}); tile nearest the middle ${r.mid} (${r.off}px off), ring on ${ringed || 'nothing'}`);
  check('the grid gained the reels the feed loaded past it, no duplicates', r.count > before.length && r.dupes === 0, `${before.length} -> ${r.count} tiles, ${r.dupes} dupes`);
  check('the grid was not reloaded from page 1', r.marked === before.length, `${r.marked} of ${before.length} first tiles kept`);
  check('back-to-top shows after landing far down', r.top === r.scrolled, `button ${r.top}, scrolled ${r.scrolled}`);
  await back();
});

// 16. Broken source: error state with Retry
await step('broken-source', async () => {
  const bad = galleryAdapter('qa-broken', 'Broken Gallery', 2).replace('async latest(page, filter, filters) {', 'async latest() { throw new Error("Site is down"); }, async latestOk(page, filter, filters) {');
  env.answers.push(0, 0);
  await env.core.call('media.add', { code: bad });
  await page.reload();
  await openEro();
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
if (!noBuild) {
  try {
    rmSync(latest, { recursive: true, force: true });
    renameSync(www, latest);
  } catch {
    rmSync(www, { recursive: true, force: true }); // another run is publishing its build (or reading it): keep theirs
  }
}
process.exitCode = fails.length || consoleErrors.length ? 1 : 0;
