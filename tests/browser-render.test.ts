/**
 * ctx.browser.render (the hidden web view builds a page with the site's own script), with mocks only (fake hosts,
 * never a real site):
 *   - the options that reach the native side (selector, clamped timeout, allowed headers, scroll);
 *   - a bot check that stays up is the app's verify error, and verify then opens that page;
 *   - a timeout still answers the page (the adapter reads whether its selector made it);
 *   - one render at a time per source; no native render (app builds up to 415) = no ctx.browser.
 */
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import * as lib from '../src/core/lazy/manga-host.ts';
import { createMediaContext, RENDER_DEFAULT_MS, RENDER_MAX_MS, type MediaHostDeps, type RenderOptions } from '../src/core/media/host.ts';
import { MangaService, type MangaServiceDeps } from '../src/core/manga/service.ts';

type RenderAnswer = { url: string; html: string; found: boolean; challenge: boolean };

function deps(render?: MediaHostDeps['render']): MediaHostDeps {
  return {
    get: (url) => Promise.reject(new Error(`no network in tests: ${url}`)),
    loadHtml: () => {
      throw new Error('not used');
    },
    wrapHtml: () => {
      throw new Error('not used');
    },
    aesCbcDecrypt: () => new Uint8Array(),
    log: () => undefined,
    ...(render ? { render } : {}),
  };
}

const page = (html: string, extra: Partial<RenderAnswer> = {}): RenderAnswer => ({ url: 'https://render.test/x', html, found: true, challenge: false, ...extra });

describe('ctx.browser.render: what reaches the native side', () => {
  it('passes the selector, a clamped timeout, only page-load headers, and scroll', async () => {
    const calls: { url: string; opts: RenderOptions }[] = [];
    const ctx = createMediaContext(
      deps((url, opts) => {
        calls.push({ url, opts });
        return Promise.resolve(page('<html><body><ul class="list"></ul></body></html>'));
      }),
      'test',
    );
    const html = await ctx.browser?.render('https://render.test/x', {
      waitFor: 'ul.list',
      timeoutMs: 120_000,
      headers: { Referer: 'https://render.test/', 'User-Agent': 'nope', Cookie: 'a=b', 'Accept-Language': 'en' },
      scroll: true,
      challenge: '.captcha-dialog',
    });
    expect(html).toContain('class="list"');
    expect(calls).toEqual([
      {
        url: 'https://render.test/x',
        opts: { waitFor: 'ul.list', timeoutMs: RENDER_MAX_MS, headers: { Referer: 'https://render.test/', 'Accept-Language': 'en' }, scroll: true, challenge: '.captcha-dialog' },
      },
    ]);
    await ctx.browser?.render('https://render.test/y', { waitFor: '.a' });
    await ctx.browser?.render('https://render.test/z', { waitFor: '.a', timeoutMs: 10 });
    expect(calls[1]?.opts).toEqual({ waitFor: '.a', timeoutMs: RENDER_DEFAULT_MS });
    expect(calls[2]?.opts.timeoutMs).toBe(1000);
  });

  it('refuses non-http pages, ad hosts and a missing selector before anything loads', async () => {
    let n = 0;
    const ctx = createMediaContext(
      deps(() => {
        n++;
        return Promise.resolve(page(''));
      }),
      'test',
    );
    await expect(ctx.browser?.render('file:///etc/hosts', { waitFor: 'a' })).rejects.toThrow(/http\(s\)/);
    await expect(ctx.browser?.render('https://doubleclick.net/x', { waitFor: 'a' })).rejects.toThrow(/ad or tracking/);
    await expect(ctx.browser?.render('https://render.test/x', { waitFor: '' })).rejects.toThrow(/waitFor/);
    await expect(ctx.browser?.render('https://render.test/x', { waitFor: 'a'.repeat(501) })).rejects.toThrow(/waitFor/);
    await expect(ctx.browser?.render('https://render.test/x', { waitFor: 'a', challenge: 'b'.repeat(501) })).rejects.toThrow(/challenge/);
    expect(n).toBe(0);
  });

  it('https only (http is upgraded); local, private and link-local hosts are refused (audit L4)', async () => {
    const urls: string[] = [];
    const ctx = createMediaContext(
      deps((url) => {
        urls.push(url);
        return Promise.resolve(page('<p></p>'));
      }),
      'test',
    );
    await ctx.browser?.render('http://render.test/plain?x=1', { waitFor: 'p' });
    expect(urls).toEqual(['https://render.test/plain?x=1']);
    for (const bad of ['http://192.168.1.10/', 'https://10.0.0.2/a', 'https://127.0.0.1/', 'https://169.254.169.254/latest', 'https://172.20.1.1/', 'https://100.64.0.1/', 'https://localhost/', 'https://printer.local/', 'https://[::1]/', 'https://user@[fe80::1]/']) {
      await expect(ctx.browser?.render(bad, { waitFor: 'p' }), bad).rejects.toThrow(/local or private|IP addresses/);
    }
    expect(urls).toHaveLength(1);
    const { isLocalHost } = await import('../src/core/media/host.ts');
    expect(['8.8.8.8', 'example.test', '172.32.0.1', '11.0.0.1'].map(isLocalHost)).toEqual([false, false, false, false]);
  });

  it('a bot check that stays up rejects with the verify error for that page', async () => {
    const ctx = createMediaContext(deps(() => Promise.resolve(page('', { found: false, challenge: true }))), 'test');
    await expect(ctx.browser?.render('https://render.test/s/1', { waitFor: '.list' })).rejects.toMatchObject({
      code: 'CLOUDFLARE',
      reason: 'bot-check',
      retryable: true,
      url: 'https://render.test/s/1',
    });
  });

  it('a timeout still answers the page as it stands (found is the adapter’s to read from the DOM)', async () => {
    const ctx = createMediaContext(deps(() => Promise.resolve(page('<html><body>loading</body></html>', { found: false }))), 'test');
    await expect(ctx.browser?.render('https://render.test/x', { waitFor: '.list', timeoutMs: 2000 })).resolves.toBe('<html><body>loading</body></html>');
  });

  it('a native failure (timed out in the background, no window) rejects unchanged', async () => {
    const ctx = createMediaContext(deps(() => Promise.reject(new Error('browserFetch timed out'))), 'test');
    await expect(ctx.browser?.render('https://render.test/x', { waitFor: '.list' })).rejects.toThrow('browserFetch timed out');
  });

  it('runs one render at a time per source', async () => {
    let active = 0;
    let most = 0;
    const ctx = createMediaContext(
      deps(async () => {
        active++;
        most = Math.max(most, active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        return page('<p>ok</p>');
      }),
      'test',
    );
    const browser = ctx.browser;
    if (!browser) throw new Error('ctx.browser missing');
    const all = await Promise.all([1, 2, 3].map((i) => browser.render(`https://render.test/${i}`, { waitFor: 'p' })));
    expect(all).toEqual(['<p>ok</p>', '<p>ok</p>', '<p>ok</p>']);
    expect(most).toBe(1);
  });

  it('is missing when the app has no native render (builds up to 415)', () => {
    expect(createMediaContext(deps(), 'test').browser).toBeUndefined();
  });
});

function store(): FileStore {
  const files = new Map<string, string>();
  return {
    root: '/mem',
    isSynced: false,
    readText: (p) => Promise.resolve(files.get(p) ?? null),
    writeText: (p, t) => {
      files.set(p, t);
      return Promise.resolve();
    },
    readBase64: () => Promise.resolve(null),
    writeBase64: () => Promise.resolve(),
    exists: (p) => files.has(p),
    remove: (p) => {
      files.delete(p);
    },
    move: () => undefined,
    list: () => [],
    size: () => 0,
    modifiedAt: () => 0,
    mkdirp: () => undefined,
    absolute: (p) => `/mem/${p}`,
  };
}

/** A source whose chapter list exists only in the page its script builds (falls back to one chapter without render). */
const RENDERED = `module.exports = { format: 'tachinovel-manga/1', create(ctx) { return {
  id: 'test.render', name: 'Render Demo', site: 'https://render.test', version: '1.0', lang: 'en', adult: false,
  async popular() { return { items: [], hasNext: false }; },
  async latest() { return { items: [], hasNext: false }; },
  async search() { return { items: [], hasNext: false }; },
  async details(key) { return { key, title: key, genres: [], status: 'ongoing' }; },
  async chapters(key) {
    if (!ctx.browser) return [{ key: key + '/1', name: 'One', number: 1 }];
    var $ = ctx.html.load(await ctx.browser.render('https://render.test' + key, { waitFor: 'li.ch' }));
    return $('li.ch a').toArray().map(function (a, i) { return { key: $(a).attr('href'), name: $(a).text(), number: Number($(a).attr('href').split('/').pop()) || i + 1 }; });
  },
  async pages() { return []; },
}; } };`;

function service(render?: MangaServiceDeps['render']) {
  const sheets: string[] = [];
  const svc = new MangaService({
    local: store(),
    synced: store(),
    loadLib: () => Promise.resolve(lib),
    get: (url) => Promise.reject(new Error(`no network in tests: ${url}`)),
    getBytes: (req) => Promise.reject(new Error(`no network in tests: ${req.url}`)),
    pickFile: () => Promise.resolve(null),
    readAbsolute: () => null,
    readAbsoluteBase64: () => null,
    confirm: () => Promise.resolve(true),
    log: () => undefined,
    now: () => Date.UTC(2026, 11, 10, 12),
    warmBrowser: () => Promise.reject(new Error('the render path never warms')),
    solveChallenge: (url) => {
      sheets.push(url);
      return Promise.resolve(true);
    },
    ...(render ? { render } : {}),
  });
  return { svc, sheets };
}

describe('ctx.browser.render through the manga engine', () => {
  it('an adapter reads the chapter list from the rendered page', async () => {
    const { svc } = service(() => Promise.resolve(page('<ul><li class="ch"><a href="/s/a/2">Two</a></li><li class="ch"><a href="/s/a/1">One</a></li></ul>')));
    await svc.add({ code: RENDERED });
    const list = await svc.chapters('test.render', { key: '/s/a', title: 'A' });
    expect(list.map((c) => [c.key, c.title])).toEqual([
      ['/s/a/2', 'Two'],
      ['/s/a/1', 'One'],
    ]);
  });

  it('without a native render the adapter keeps its old behaviour', async () => {
    const { svc } = service();
    await svc.add({ code: RENDERED });
    expect((await svc.chapters('test.render', { key: '/s/a', title: 'A' })).map((c) => c.key)).toEqual(['/s/a/1']);
  });

  it('a bot check during a render is the verify error, and verify opens the page that was rendering', async () => {
    const { svc, sheets } = service(() => Promise.resolve(page('', { found: false, challenge: true })));
    await svc.add({ code: RENDERED });
    const err = await svc.chapters('test.render', { key: '/s/a', title: 'A' }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'CLOUDFLARE', reason: 'bot-check', retryable: true });
    expect(await svc.verify('test.render')).toEqual({ passed: true });
    expect(sheets).toEqual(['https://render.test/s/a']);
  });
});
