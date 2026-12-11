/**
 * The manga engine's browser route, with mocks only (fake hosts, never a real site):
 *   - a source's session cookie reaches the hidden web view's warm-up (it waits for that cookie before copying);
 *   - a warm-up that fails ends in the verify error (CLOUDFLARE bot-check), never a plain failure;
 *   - chapters that read only on the site come back as one "Read in App" page, and verify opens that chapter's page;
 *   - the UI side: verify helpers, the site-only chapter rule, and "Open site to verify" on every single-source screen.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import * as lib from '../src/core/lazy/manga-host.ts';
import { MangaService, mangaWireError, type MangaServiceDeps } from '../src/core/manga/service.ts';
import { coreAnswer } from '../src/ui/manga/core-adapter.ts';
import { webOnlyChapter } from '../src/ui/manga/reader-logic.ts';

vi.mock('../src/ui/manga/data.ts', () => ({ mangaCall: vi.fn() }));
const { needsVerify, readOnSite, verifyThen } = await import('../src/ui/manga/verify.ts');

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
    readBase64: (p) => Promise.resolve(files.get(`b64:${p}`) ?? null),
    writeBase64: (p, t) => {
      files.set(`b64:${p}`, t);
      return Promise.resolve();
    },
    exists: (p) => files.has(p) || files.has(`b64:${p}`),
    remove: (p) => {
      files.delete(p);
      files.delete(`b64:${p}`);
    },
    move: () => undefined,
    list: () => [],
    size: () => 0,
    modifiedAt: () => 0,
    mkdirp: () => undefined,
    absolute: (p) => `/mem/${p}`,
  };
}

/** A session-gated adapter (like a browser: 'all' site) and a reader-only one (browser: 'pages'). */
const sessionSource = (cookieName: string): string => `module.exports = { format: 'tachinovel-manga/1', create(ctx) { return {
  id: 'test.session', name: 'Session Demo', site: 'https://session.test', version: '1.0', lang: 'en', adult: false,
  browser: 'all', sessionCookie: ${JSON.stringify(cookieName)},
  async popular() { if (!ctx.cookie('https://session.test/', 'sess')) throw new Error('NEEDS_BROWSER: https://session.test/');
    return { items: [{ key: 'a', title: 'A' }], hasNext: false }; },
  async latest() { return this.popular(); },
  async search(q) { return { items: [{ key: q, title: q }], hasNext: false }; },
  async details(key) { if (!ctx.cookie('https://session.test/', 'sess')) throw new Error('NEEDS_BROWSER: https://session.test/s/' + key);
    return { key, title: 'S ' + key, genres: [], status: 'ongoing' }; },
  async chapters() { return [{ key: 'c1', name: 'One', number: 1 }]; },
  async pages() { return [{ url: 'https://session.test/p1.jpg' }]; },
}; } };`;

const READER_ONLY = `module.exports = { format: 'tachinovel-manga/1', create() { return {
  id: 'test.reader', name: 'Reader Demo', site: 'https://reader.test', version: '1.0', lang: 'en', adult: false, browser: 'pages',
  async popular() { return { items: [], hasNext: false }; },
  async latest() { return { items: [], hasNext: false }; },
  async search() { return { items: [], hasNext: false }; },
  async details(key) { return { key, title: key, genres: [], status: 'ongoing' }; },
  async chapters() { return [{ key: '/s/1', name: 'One', number: 1 }]; },
  async pages(ch) { throw new Error('NEEDS_BROWSER: https://reader.test' + ch); },
}; } };`;

function setup(warm: (url: string, opts?: { cookie?: string }) => Promise<void>) {
  const cookies = new Map<string, string>();
  const warmCalls: { url: string; opts?: { cookie?: string } }[] = [];
  const sheets: string[] = [];
  const deps: MangaServiceDeps = {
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
    cookie: (_u, n) => cookies.get(n) ?? '',
    warmBrowser: (url, opts) => {
      warmCalls.push({ url, ...(opts ? { opts } : {}) });
      return warm(url, opts);
    },
    solveChallenge: (url) => {
      sheets.push(url);
      cookies.set('sess', '1');
      return Promise.resolve(true);
    },
  };
  return { svc: new MangaService(deps), cookies, warmCalls, sheets };
}

describe('manga browser route: session cookie settle', () => {
  it('passes the adapter’s session cookie to the warm-up, and the retry works once it is set', async () => {
    let ctx: ReturnType<typeof setup> | null = null;
    // Like the native settle: the cookie arrives only when the warm-up waited for it by name.
    ctx = setup((_url, opts) => {
      if (opts?.cookie === 'sess') ctx?.cookies.set('sess', '1');
      return Promise.resolve();
    });
    const info = await ctx.svc.add({ code: sessionSource('sess') });
    expect(info?.sessionCookie).toBe('sess');
    const r = await ctx.svc.list({ sourceId: 'test.session', listing: 'popular' });
    expect(r.entries.map((e) => e.key)).toEqual(['a']);
    expect(ctx.warmCalls).toEqual([{ url: 'https://session.test/', opts: { cookie: 'sess' } }]);
  });

  it('drops a session cookie that is not a cookie name; the warm-up then waits for the cookies to settle', async () => {
    const ctx = setup(() => Promise.resolve());
    const info = await ctx.svc.add({ code: sessionSource('bad name;') });
    expect(info?.sessionCookie).toBeUndefined();
    await expect(ctx.svc.list({ sourceId: 'test.session', listing: 'popular' })).rejects.toMatchObject({ code: 'CLOUDFLARE' });
    expect(ctx.warmCalls[0]).toEqual({ url: 'https://session.test/' });
  });
});

describe('manga browser route: verify everywhere', () => {
  it('a warm-up that fails (timed out on a check) is the verify error, and verify opens the page that asked', async () => {
    const ctx = setup(() => Promise.reject(new Error('browserFetch timed out')));
    await ctx.svc.add({ code: sessionSource('sess') });
    const err = (await ctx.svc.details('test.session', { key: 'x', title: '' }).catch((e: unknown) => e)) as { code?: string; reason?: string; retryable?: boolean };
    expect(err).toMatchObject({ code: 'CLOUDFLARE', reason: 'bot-check', retryable: true });
    expect(await ctx.svc.verify('test.session')).toEqual({ passed: true });
    expect(ctx.sheets).toEqual(['https://session.test/s/x']);
    expect((await ctx.svc.details('test.session', { key: 'x', title: '' })).title).toBe('S x');
  });

  it('a chapter that reads only on the site: one web page; verify with that URL opens it in the in-app sheet', async () => {
    const ctx = setup(() => Promise.resolve());
    await ctx.svc.add({ code: READER_ONLY });
    const pages = await ctx.svc.pages('test.reader', { key: 's', title: 's' }, { key: '/s/1' });
    expect(pages).toEqual([{ index: 0, web: 'https://reader.test/s/1' }]);
    expect(ctx.warmCalls).toEqual([]);
    await ctx.svc.verify('test.reader', pages[0]?.web);
    expect(ctx.sheets).toEqual(['https://reader.test/s/1']);
  });

  it('an adapter NEEDS_BROWSER on the wire is a retryable bot-check (the screens offer the sheet)', () => {
    const e = Object.assign(new Error('x'), { name: 'MangaSourceError', kind: 'NEEDS_BROWSER' });
    expect(mangaWireError(e)).toMatchObject({ code: 'CLOUDFLARE', reason: 'bot-check', retryable: true });
  });
});

describe('manga browser route: UI side', () => {
  it('core adapter passes an https chapter URL to manga.verify and drops anything else', async () => {
    const seen: unknown[] = [];
    const call = <T,>(m: string, a?: unknown): Promise<T> => {
      seen.push([m, a]);
      return Promise.resolve({ passed: true } as T);
    };
    await coreAnswer(call, 'manga.verify', { sourceId: 's', url: 'https://site.test/read/1' });
    await coreAnswer(call, 'manga.verify', { sourceId: 's', url: 'javascript:alert(1)' });
    await coreAnswer(call, 'manga.verify', { sourceId: 's' });
    expect(seen).toEqual([
      ['manga.verify', { sourceId: 's', url: 'https://site.test/read/1' }],
      ['manga.verify', { sourceId: 's' }],
      ['manga.verify', { sourceId: 's' }],
    ]);
  });

  it('verifyThen retries only after the sheet let the app through; a failing call is not an error', async () => {
    const retry = vi.fn();
    let passed = false;
    let fail = false;
    const calls: unknown[][] = [];
    const call = <T,>(method: string, args?: unknown): Promise<T> => {
      calls.push([method, args]);
      return fail ? Promise.reject(new Error('gone')) : Promise.resolve({ passed } as T);
    };
    await verifyThen('src', retry, call)();
    expect(retry).not.toHaveBeenCalled();
    passed = true;
    await verifyThen('src', retry, call)();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(calls.at(-1)).toEqual(['manga.verify', { sourceId: 'src' }]);
    fail = true;
    await verifyThen('src', retry, call)();
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('readOnSite opens the chapter URL; true once the sheet closed, false when it could not open', async () => {
    const calls: unknown[][] = [];
    const ok = <T,>(method: string, args?: unknown): Promise<T> => {
      calls.push([method, args]);
      return Promise.resolve({ passed: false } as T);
    };
    expect(await readOnSite('src', 'https://site.test/read/1', ok)).toBe(true);
    expect(calls).toEqual([['manga.verify', { sourceId: 'src', url: 'https://site.test/read/1' }]]);
    expect(await readOnSite('src', 'https://site.test/read/1', () => Promise.reject(new Error('old build')))).toBe(false);
  });

  it('needsVerify and webOnlyChapter', () => {
    expect(needsVerify({ code: 'CLOUDFLARE' })).toBe(true);
    expect(needsVerify({ code: 'NETWORK' })).toBe(false);
    expect(needsVerify(null)).toBe(false);
    expect(webOnlyChapter([{ index: 0, url: '', web: 'https://site.test/read/1' }])).toBe(true);
    expect(webOnlyChapter([{ index: 0, url: 'https://site.test/1.jpg' }])).toBe(false);
    expect(webOnlyChapter([{ index: 0, url: '', web: 'https://a.test/1' }, { index: 1, url: 'https://a.test/2.jpg' }])).toBe(false);
    expect(webOnlyChapter([])).toBe(false);
  });

  it('every screen that loads one source’s data offers "Open site to verify" on its errors', () => {
    const dir = path.resolve(import.meta.dirname, '../src/ui/manga');
    for (const f of ['source.tsx', 'series.tsx', 'reader.tsx']) {
      const text = readFileSync(path.join(dir, f), 'utf8');
      const states = text.match(/<ErrorState\b[\s\S]*?\/>/g) ?? [];
      expect(states.length, f).toBeGreaterThan(0);
      for (const s of states) expect(s, `${f}: ${s}`).toMatch(/\bonSolve=\{/);
    }
    // The reader's error toast (a later chapter failed while reading) has the same action.
    expect(readFileSync(path.join(dir, 'reader.tsx'), 'utf8')).toMatch(/needsVerify\(error\)[\s\S]{0,200}manga-reader-verify/);
    // The "reads on the site" card opens the in-app sheet, never Safari.
    expect(readFileSync(path.join(dir, 'page-img.tsx'), 'utf8')).not.toMatch(/openInSafari/);
  });
});

describe('manga downloads: the current chapter (audit M3)', () => {
  it('currentChapter reads the site’s list (cached a few minutes), null when the chapter is no longer listed', async () => {
    const ctx = setup(() => Promise.resolve());
    await ctx.svc.add({ code: READER_ONLY });
    const entry = { key: 's', title: 's' };
    expect(await ctx.svc.currentChapter('test.reader', entry, '/s/1')).toMatchObject({ key: '/s/1', number: 1 });
    expect(await ctx.svc.currentChapter('test.reader', entry, '/s/404')).toBeNull();
  });
});
