/**
 * Media adapter host (portable: the core's lazy media-host bundle and the PC tests). Evaluates an adapter file
 * (contract.ts, format tachinovel-media/1) in v1's plugin scope (sandbox.ts: free names resolve to our values, Scriptable
 * and native globals blocked) and hands it a MediaContext built from injected dependencies.
 *
 * Like v1's plugin host this is defense in depth, not a sandbox: adapters are files the user adds themself.
 */
import { hostOf, isBlockedHost } from './blocklist.ts';
import { createPluginScope, SCOPE_PARAM } from '@v1/plugin-host/sandbox.ts';
import { createConsole } from '@v1/plugin-host/polyfills/console.ts';
import { URL, URLSearchParams } from '@v1/plugin-host/polyfills/url.ts';
import type { LogLevel } from '@v1/shared/contracts/platform.ts';
import { MEDIA_FORMAT, type MediaAdapter, type MediaContext, type MediaDocument, type MediaHttpResponse, type MediaModule, type MediaSelection } from './contract.ts';

/** Native and Scriptable globals an adapter has no business touching. */
export const MEDIA_BLOCKED_GLOBALS: readonly string[] = [
  '__native',
  '__core',
  'FileManager',
  'Keychain',
  'Pasteboard',
  'Request',
  'WebView',
  'importModule',
  'Safari',
  'Device',
  'require',
];

const REQUIRED: readonly (keyof MediaAdapter)[] = ['latest', 'search', 'groups', 'groupPosts', 'post', 'resolveVideo'];

export interface MediaHostDeps {
  /** HTTP GET (or POST when `body` is given) without CORS (the core's URLSession). Headers come back lower-cased. */
  get(url: string, headers: Record<string, string>, body?: string): Promise<MediaHttpResponse>;
  loadHtml(html: string): MediaDocument;
  wrapHtml(el: unknown): MediaSelection;
  aesCbcDecrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array;
  /** SHA-256 hex of UTF-8 text (missing: adapters get an error when they call it). */
  sha256Hex?(text: string): string;
  /** A cookie of an https URL's site ('' when none or unavailable). */
  cookie?(url: string, name: string): string;
  log(level: LogLevel, message: string): void;
  /** Requests in flight per adapter (default 4). */
  maxConcurrent?: number;
  /** The adapter's small on-device values (ctx.storage; keys already checked). Missing: kept in memory. */
  storage?: { get(key: string): Promise<string | null>; set(key: string, value: string | null): Promise<void> };
  /** A timer (ctx.sleep). Missing: adapters get no ctx.sleep. */
  sleep?(ms: number): Promise<void>;
  /** The hidden web view's page render (ctx.browser.render; platform.ts browserRender). Missing: no ctx.browser. */
  render?(url: string, opts: RenderOptions): Promise<{ url: string; html: string; found: boolean; challenge: boolean }>;
}

/** ctx.browser.render options as they reach the host (checked and clamped). */
export interface RenderOptions {
  waitFor: string;
  timeoutMs: number;
  headers?: Record<string, string>;
  scroll?: boolean;
  /** The site's own security check (a CAPTCHA dialog), as a CSS selector: a match is the verify error at once. */
  challenge?: string;
  /**
   * Set by the service, never by an adapter: 'background' (Browse's merged home) waits behind 'user' renders (the
   * reader, a series page, verify) in the core's render queue (src/core/render-queue.ts). Default 'user'.
   */
  priority?: 'user' | 'background';
}

export class MediaAdapterError extends Error {
  readonly code = 'MEDIA_ADAPTER';
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Runs adapter code and returns module.exports. */
export function evaluateMediaModule(code: string, label: string, log: (level: LogLevel, message: string) => void): unknown {
  if (typeof code !== 'string' || code.trim() === '') throw new MediaAdapterError(`${label}: the file is empty`);
  const module: { exports: unknown } = { exports: {} };
  const scope = createPluginScope(
    { URL, URLSearchParams, console: createConsole(log, () => label) },
    MEDIA_BLOCKED_GLOBALS,
  );
  const body = `with (${SCOPE_PARAM}) { return (function (module, exports) {\n${code}\n}).call(this, module, exports); }`;
  let fn: (...args: unknown[]) => unknown;
  try {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval -- evaluating the user's adapter file is this module's job
    fn = new Function(SCOPE_PARAM, 'module', 'exports', body) as (...args: unknown[]) => unknown;
  } catch (err) {
    throw new MediaAdapterError(`${label}: the file is not valid JavaScript (${describe(err)})`);
  }
  try {
    fn.apply(module.exports, [scope, module, module.exports]);
  } catch (err) {
    throw new MediaAdapterError(`${label}: the file threw while loading (${describe(err)})`);
  }
  return module.exports;
}

/** Problems with an adapter object (empty = usable). */
export function adapterProblems(a: unknown): string[] {
  if (!a || typeof a !== 'object') return ['create() did not return an object'];
  const o = a as Record<string, unknown>;
  const out: string[] = [];
  for (const k of ['id', 'name', 'site', 'version'] as const) if (typeof o[k] !== 'string' || !o[k]) out.push(`missing ${k}`);
  if (typeof o.id === 'string' && !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(o.id)) out.push('id must be lower-case letters, digits, . _ - (max 64)');
  if (typeof o.site === 'string' && !/^https?:\/\/[^/]+/.test(o.site)) out.push('site must be an http(s) origin');
  for (const m of REQUIRED) if (typeof o[m] !== 'function') out.push(`missing ${m}()`);
  return out;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i;
  t['-'.charCodeAt(0)] = 62; // base64url
  t['_'.charCodeAt(0)] = 63;
  return t;
})();

/** Base64 (or base64url) → bytes; whitespace and padding ignored. Throws on other characters. */
export function base64ToBytes(b64: string): Uint8Array {
  const s = b64.replace(/[\s=]/g, '');
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let buf = 0;
  let bits = 0;
  let o = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const v = c < 128 ? (B64_INDEX[c] ?? -1) : -1;
    if (v < 0) throw new Error('invalid base64');
    buf = (buf << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (buf >> bits) & 0xff;
    }
  }
  return out.subarray(0, o);
}

export function utf8Encode(s: string): Uint8Array {
  const out: number[] = [];
  for (const ch of s) {
    let c = ch.codePointAt(0) ?? 0;
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else {
      c = Math.min(c, 0x10ffff);
      out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
  }
  return Uint8Array.from(out);
}

export function utf8Decode(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; ) {
    const c = b[i] ?? 0;
    let cp: number;
    let n: number;
    if (c < 0x80) [cp, n] = [c, 1];
    else if (c >> 5 === 6) [cp, n] = [c & 31, 2];
    else if (c >> 4 === 14) [cp, n] = [c & 15, 3];
    else if (c >> 3 === 30) [cp, n] = [c & 7, 4];
    else [cp, n] = [0xfffd, 1];
    if (n > 1) {
      for (let k = 1; k < n; k++) {
        const cc = b[i + k];
        if (cc === undefined || cc >> 6 !== 2) {
          cp = 0xfffd;
          n = k;
          break;
        }
        cp = (cp << 6) | (cc & 63);
      }
    }
    s += String.fromCodePoint(cp > 0x10ffff ? 0xfffd : cp);
    i += n;
  }
  return s;
}

/** A counting semaphore: at most `max` tasks run at once, the rest wait in order. */
export function limiter(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const queue: (() => void)[] = [];
  const next = (): void => {
    active--;
    queue.shift()?.();
  };
  return <T>(task: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const run = (): void => {
        active++;
        task().then(resolve, reject).finally(next);
      };
      if (active < max) run();
      else queue.push(run);
    });
}

/** A page or API answer bigger than this is refused (about 8 MB of text). */
export const MAX_RESPONSE_CHARS = 8_000_000;
/** An adapter's POST body (a "load more" form) at most this long. */
export const MAX_POST_CHARS = 65_536;
/** ctx.storage: key format and the largest value. */
export const STORAGE_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const MAX_STORAGE_CHARS = 2_000_000;
/** ctx.sleep waits at most this long. */
export const MAX_SLEEP_MS = 60_000;
/** ctx.browser.render: default and largest wait, longest selector; headers a page load may carry. */
export const RENDER_DEFAULT_MS = 15_000;
export const RENDER_MAX_MS = 20_000;
const MAX_SELECTOR_CHARS = 500;
const RENDER_HEADER = /^(referer|accept-language)$/i;

/** The app's verify error (code CLOUDFLARE, reason bot-check): the screens offer the check sheet for `url`. */
export function botCheckError(url: string): Error {
  return Object.assign(new Error('The site shows a check a person has to pass: open it once, then try again'), {
    code: 'CLOUDFLARE',
    reason: 'bot-check',
    retryable: true,
    url,
  });
}

/**
 * A host a page render may never load (the page's own script runs there with the app's cookie jar): this device, the
 * local network, link-local and carrier-NAT addresses, local names. The native side checks again after resolving the
 * name (RenderHostGuard.swift).
 */
export function isLocalHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (!h || h === 'localhost' || /\.(?:localhost|local|internal|lan|home\.arpa)$/.test(h)) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return h.includes(':') || h.startsWith('[');
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
}

/** ctx.browser over deps.render: arguments checked, one render at a time per adapter, a bot check → verify error. */
function adapterBrowser(deps: MediaHostDeps, label: string): NonNullable<MediaContext['browser']> | undefined {
  const render = deps.render?.bind(deps);
  if (!render) return undefined;
  const one = limiter(1);
  return {
    render: (address, opts) => {
      if (typeof address !== 'string' || !/^https?:\/\//i.test(address)) return Promise.reject(new MediaAdapterError(`${label}: only http(s) pages can be rendered`));
      // https only: a plain-http page is asked for over https.
      const url = /^http:/i.test(address) ? `https:${address.slice(5)}` : address;
      if (/^https:\/\/(?:[^/?#@]*@)?\[/i.test(url)) return Promise.reject(new MediaAdapterError(`${label}: IP addresses can't be rendered`));
      const host = hostOf(url);
      if (host && isLocalHost(host)) return Promise.reject(new MediaAdapterError(`${label}: ${host} is a local or private address`));
      if (!host || isBlockedHost(host)) return Promise.reject(new MediaAdapterError(`${label}: ${host ?? 'that address'} is an ad or tracking server`));
      const o: Partial<RenderOptions> = opts && typeof opts === 'object' ? opts : {};
      if (typeof o.waitFor !== 'string' || !o.waitFor.trim() || o.waitFor.length > MAX_SELECTOR_CHARS) {
        return Promise.reject(new MediaAdapterError(`${label}: render needs waitFor, a CSS selector (max ${MAX_SELECTOR_CHARS} characters)`));
      }
      if (o.challenge !== undefined && (typeof o.challenge !== 'string' || o.challenge.length > MAX_SELECTOR_CHARS)) {
        return Promise.reject(new MediaAdapterError(`${label}: render's challenge is a CSS selector (max ${MAX_SELECTOR_CHARS} characters)`));
      }
      const ms = typeof o.timeoutMs === 'number' && Number.isFinite(o.timeoutMs) ? Math.min(RENDER_MAX_MS, Math.max(1000, o.timeoutMs)) : RENDER_DEFAULT_MS;
      const headers: Record<string, string> = {};
      if (o.headers && typeof o.headers === 'object') for (const [k, v] of Object.entries(o.headers)) if (RENDER_HEADER.test(k) && typeof v === 'string') headers[k] = v;
      const req: RenderOptions = {
        waitFor: o.waitFor,
        timeoutMs: ms,
        ...(Object.keys(headers).length ? { headers } : {}),
        ...(o.scroll === true ? { scroll: true } : {}),
        ...(o.challenge?.trim() ? { challenge: o.challenge } : {}),
      };
      return one(() => render(url, req)).then((r) => {
        if (r.challenge) throw botCheckError(url);
        if (r.html.length > MAX_RESPONSE_CHARS) throw new MediaAdapterError(`${label}: the page is ${Math.round(r.html.length / 1e6)} MB, too big`);
        return r.html;
      });
    },
  };
}

/** ctx.storage over the host's store (or memory), with keys and sizes checked. */
function adapterStorage(deps: MediaHostDeps, label: string): NonNullable<MediaContext['storage']> {
  const memory = new Map<string, string>();
  const backing = deps.storage ?? {
    get: (k: string) => Promise.resolve(memory.get(k) ?? null),
    set: (k: string, v: string | null) => {
      if (v === null) memory.delete(k);
      else memory.set(k, v);
      return Promise.resolve();
    },
  };
  const checkKey = (key: unknown): string => {
    if (typeof key !== 'string' || !STORAGE_KEY_RE.test(key)) throw new MediaAdapterError(`${label}: storage keys are lower-case letters, digits, . _ - (max 64)`);
    return key;
  };
  return {
    get: async (key) => backing.get(checkKey(key)),
    set: async (key, value) => {
      const k = checkKey(key);
      if (value !== null && (typeof value !== 'string' || value.length > MAX_STORAGE_CHARS)) throw new MediaAdapterError(`${label}: a stored value must be text under 2 MB`);
      await backing.set(k, value);
    },
  };
}

export function createMediaContext(deps: MediaHostDeps, label: string): MediaContext {
  const limit = limiter(Math.max(1, deps.maxConcurrent ?? 4));
  const browser = adapterBrowser(deps, label);
  const get = (url: string, headers: Record<string, string> = {}, body?: string): Promise<MediaHttpResponse> => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return Promise.reject(new MediaAdapterError(`${label}: only http(s) URLs can be fetched`));
    const host = hostOf(url);
    if (!host || isBlockedHost(host)) return Promise.reject(new MediaAdapterError(`${label}: ${host ?? 'that address'} is an ad or tracking server`));
    if (body !== undefined && (typeof body !== 'string' || body.length > MAX_POST_CHARS)) return Promise.reject(new MediaAdapterError(`${label}: a request body must be text under 64 KB`));
    return limit(() => deps.get(url, headers, body)).then((r) => {
      // Pages and API answers only: anything this big is a file the source should hand to the player instead.
      if (r.text.length > MAX_RESPONSE_CHARS) throw new MediaAdapterError(`${label}: the site sent ${Math.round(r.text.length / 1e6)} MB, too big for a page`);
      return r;
    });
  };
  return {
    http: {
      get: (url, opts) => get(url, opts?.headers ?? {}),
      post: (url, body, opts) => get(url, opts?.headers ?? {}, body),
      async json<T>(url: string, opts?: { headers?: Record<string, string> }) {
        const r = await get(url, { Accept: 'application/json', ...(opts?.headers ?? {}) });
        if (r.status < 200 || r.status >= 300) throw new MediaAdapterError(`The site answered ${r.status}`);
        try {
          return { data: JSON.parse(r.text) as T, headers: r.headers };
        } catch {
          throw new MediaAdapterError('The site sent something that is not JSON');
        }
      },
    },
    html: { load: (html) => deps.loadHtml(html), wrap: (el) => deps.wrapHtml(el) },
    crypto: {
      base64ToBytes,
      utf8Encode,
      utf8Decode,
      aesCbcDecrypt: (k, iv, d) => deps.aesCbcDecrypt(k, iv, d),
      sha256Hex: (text) => {
        if (!deps.sha256Hex) throw new MediaAdapterError(`${label}: SHA-256 is not available in this app version`);
        return deps.sha256Hex(String(text));
      },
    },
    cookie: (url, name) => {
      if (typeof url !== 'string' || !/^https:\/\//i.test(url) || typeof name !== 'string' || !name) return '';
      return deps.cookie ? String(deps.cookie(url, name) ?? '') : '';
    },
    log: (message) => deps.log('info', `[${label}] ${String(message)}`),
    storage: adapterStorage(deps, label),
    ...(deps.sleep
      ? {
          sleep: (ms: number) => {
            const n = typeof ms === 'number' && Number.isFinite(ms) ? Math.min(MAX_SLEEP_MS, Math.max(0, ms)) : 0;
            return deps.sleep?.(n) ?? Promise.resolve();
          },
        }
      : {}),
    ...(browser ? { browser } : {}),
  };
}

/** Evaluates an adapter file and creates its adapter; throws MediaAdapterError with a readable reason. */
export function createMediaAdapter(code: string, deps: MediaHostDeps, label = 'media source'): MediaAdapter {
  const mod = evaluateMediaModule(code, label, (level, message) => deps.log(level, message)) as Partial<MediaModule> | null;
  if (!mod || typeof mod !== 'object') throw new MediaAdapterError(`${label}: the file exports nothing`);
  if (mod.format !== MEDIA_FORMAT) throw new MediaAdapterError(`${label}: not a TachiNovel media source (format "${String(mod.format)}", expected "${MEDIA_FORMAT}")`);
  if (typeof mod.create !== 'function') throw new MediaAdapterError(`${label}: missing create()`);
  let adapter: unknown;
  try {
    adapter = mod.create(createMediaContext(deps, label));
  } catch (err) {
    throw new MediaAdapterError(`${label}: create() threw (${describe(err)})`);
  }
  const problems = adapterProblems(adapter);
  if (problems.length > 0) throw new MediaAdapterError(`${label}: ${problems.join('; ')}`);
  return adapter as MediaAdapter;
}
