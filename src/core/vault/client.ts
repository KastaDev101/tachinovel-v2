/**
 * The home server (vault) client: pairing, the device token and every API call (CONTRACT.md "Pairing and auth",
 * "API v1"). State lives in the LOCAL store (device-only, never synced, never in the app's backups):
 *   vault/state.json  { version: 1, url, token, scopes, pairedAt, name }
 * The token is never logged, never shown, never put in a URL; log lines mask every address (<url>).
 */
import { canonicalUrl, maskUrls, vaultBase, vaultLabel, vaultUrlProblem, type VaultUrlOptions } from './url.ts';

export const STATE_FILE = 'vault/state.json';
/** A request the reader waits on: past this the site is used instead (task rule: never block the UI on the vault). */
export const FAST_TIMEOUT_MS = 2_500;
export const SYNC_TIMEOUT_MS = 20_000;
/** After the server didn't answer, fast calls skip it this long (away from the tailnet, box off). */
export const DOWN_MS = 60_000;

export interface VaultHttpRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  /** Binary body (uploads): needs the native `bodyBase64` support (VaultClient.binaryBodies). */
  bodyBase64?: string;
  timeoutMs: number;
  responseType?: 'text' | 'base64';
}

export interface VaultHttpResponse {
  status: number;
  headers: Record<string, string>;
  body?: string;
  base64?: string;
}

export type VaultHttp = (req: VaultHttpRequest) => Promise<VaultHttpResponse>;

/** The local store (async like the platform's FileStore). */
export interface VaultStore {
  read(path: string): Promise<string | null>;
  write(path: string, text: string): Promise<void>;
  remove(path: string): void;
}

export interface VaultState {
  version: 1;
  url: string;
  token: string;
  scopes: string[];
  pairedAt: number;
  name: string;
}

export interface VaultClientDeps {
  http: VaultHttp;
  store: VaultStore;
  now(): number;
  log(level: 'info' | 'warn' | 'error', message: string): void;
  /** The native HTTP takes `bodyBase64` (needs the CI build with NativeHTTP.swift's bodyBase64). */
  binaryBodies: boolean;
  urlOptions?: VaultUrlOptions;
}

export type VaultErrorCode = 'UNAUTHORIZED' | 'FORBIDDEN_SCOPE' | 'NOT_FOUND' | 'FULL' | 'BUSY' | 'BAD_REQUEST' | 'NOT_PAIRED' | 'UNREACHABLE' | 'TIMEOUT' | 'SERVER' | 'UNSUPPORTED';

export class VaultError extends Error {
  readonly code: VaultErrorCode;
  readonly status: number;
  /** The answer's headers (lowercased), e.g. X-Received on a 409 to an upload. */
  readonly headers: Record<string, string>;
  constructor(code: VaultErrorCode, message: string, status = 0, headers: Record<string, string> = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.headers = headers;
  }
}

/** Plain words for the settings screen. */
export function vaultErrorText(err: unknown): string {
  const code = (err as { code?: unknown })?.code;
  switch (code) {
    case 'UNAUTHORIZED':
      return 'The home server doesn’t know this iPhone any more. Pair again.';
    case 'FORBIDDEN_SCOPE':
      return 'The home server hasn’t allowed Spicy for this iPhone (allow it on the dashboard).';
    case 'FULL':
      return 'The home server is full.';
    case 'BUSY':
      return 'The home server is busy. It will try again later.';
    case 'NOT_PAIRED':
      return 'Not paired with a home server.';
    case 'UNREACHABLE':
    case 'TIMEOUT':
      return 'The home server didn’t answer (is Tailscale on?).';
    case 'UNSUPPORTED':
      return 'This needs a newer app build.';
    default:
      return maskUrls(err instanceof Error ? err.message : String(err)).slice(0, 200);
  }
}

const CODES = new Set<VaultErrorCode>(['UNAUTHORIZED', 'FORBIDDEN_SCOPE', 'NOT_FOUND', 'FULL', 'BUSY', 'BAD_REQUEST']);

function statusCode(status: number): VaultErrorCode {
  if (status === 401) return 'UNAUTHORIZED';
  if (status === 403) return 'FORBIDDEN_SCOPE';
  if (status === 404) return 'NOT_FOUND';
  if (status === 507 || status === 413) return 'FULL';
  if (status === 429 || status === 503) return 'BUSY';
  if (status >= 400 && status < 500) return 'BAD_REQUEST';
  return 'SERVER';
}

export interface RequestOptions {
  json?: unknown;
  query?: Record<string, string | number | undefined>;
  timeoutMs?: number;
  headers?: Record<string, string>;
  bodyBase64?: string;
  responseType?: 'text' | 'base64';
  /** Skip at once while the server is marked down (reader calls); background sync always tries. */
  fast?: boolean;
}

export class VaultClient {
  private readonly d: VaultClientDeps;
  private state: VaultState | null = null;
  private loaded: Promise<VaultState | null> | null = null;
  private downUntil = 0;
  lastOkAt = 0;
  lastProblem: string | null = null;

  constructor(d: VaultClientDeps) {
    this.d = d;
  }

  get binaryBodies(): boolean {
    return this.d.binaryBodies;
  }

  load(): Promise<VaultState | null> {
    this.loaded ??= (async () => {
      const text = await this.d.store.read(STATE_FILE).catch(() => null);
      try {
        const o = text ? (JSON.parse(text) as Partial<VaultState>) : null;
        if (o && o.version === 1 && typeof o.url === 'string' && typeof o.token === 'string' && o.token && !vaultUrlProblem(o.url, this.d.urlOptions)) {
          this.state = { version: 1, url: o.url, token: o.token, scopes: Array.isArray(o.scopes) ? o.scopes.filter((s): s is string => typeof s === 'string') : ['main'], pairedAt: typeof o.pairedAt === 'number' ? o.pairedAt : 0, name: typeof o.name === 'string' ? o.name : '' };
        }
      } catch {
        this.state = null;
      }
      return this.state;
    })();
    return this.loaded;
  }

  get paired(): boolean {
    return this.state !== null;
  }

  /** The server's host for the screen (never the token). */
  get label(): string {
    return this.state ? vaultLabel(this.state.url) : '';
  }

  hasScope(scope: 'main' | 'ero'): boolean {
    return !!this.state?.scopes.includes(scope);
  }

  /** True while the last call failed to reach the server (fast calls go to the site without trying). */
  get down(): boolean {
    return this.d.now() < this.downUntil;
  }

  /** The API base (scheme://host:port[/path]); null when not paired. */
  get base(): string | null {
    return this.state ? vaultBase(this.state.url) : null;
  }

  /** The base URL of server files (pages come back with absolute URLs on this origin). */
  owns(url: string): boolean {
    if (!this.state) return false;
    const base = vaultBase(this.state.url);
    const u = canonicalUrl(url);
    return u !== null && (u === base || u.startsWith(`${base}/`));
  }

  /** The token as a header (image relay, page lists): never logged. */
  authHeader(): Record<string, string> {
    return this.state ? { Authorization: `Bearer ${this.state.token}` } : {};
  }

  /** POST /v1/pair with the one-time code; keeps the device token. */
  async pair(url: string, code: string, name: string): Promise<VaultState> {
    const problem = vaultUrlProblem(url, this.d.urlOptions);
    if (problem) throw new VaultError('BAD_REQUEST', `That link isn’t your home server: ${problem}.`);
    if (typeof code !== 'string' || !/^[A-Za-z0-9-]{4,64}$/.test(code)) throw new VaultError('BAD_REQUEST', 'That pairing code isn’t valid.');
    const base = vaultBase(url);
    let r: VaultHttpResponse;
    try {
      r = await this.send(`${base}/v1/pair`, 'POST', { 'Content-Type': 'application/json' }, { body: JSON.stringify({ code, device: 'iphone', name: name.slice(0, 60) }) }, SYNC_TIMEOUT_MS);
    } catch (err) {
      // The server answers 401 to a wrong or used code (CONTRACT.md "Changes": auth) and 429 after 10 tries.
      if (err instanceof VaultError && err.code === 'UNAUTHORIZED') throw new VaultError('BAD_REQUEST', 'That pairing code is wrong or has expired. Make a new one on the homelab app.', err.status);
      if (err instanceof VaultError && err.code === 'BUSY') throw new VaultError('BUSY', 'Too many pairing tries. Wait 10 minutes, then make a new code.', err.status);
      throw err;
    }
    const o = this.json(r) as { token?: unknown; scopes?: unknown } | null;
    if (!o || typeof o.token !== 'string' || !o.token) throw new VaultError('SERVER', 'The home server didn’t send a token.');
    const state: VaultState = { version: 1, url: base, token: o.token, scopes: Array.isArray(o.scopes) ? o.scopes.filter((s): s is string => typeof s === 'string') : ['main'], pairedAt: this.d.now(), name: name.slice(0, 60) };
    await this.d.store.write(STATE_FILE, JSON.stringify(state));
    this.state = state;
    this.loaded = Promise.resolve(state);
    this.downUntil = 0;
    this.d.log('info', `vault: paired (${state.scopes.join(',')})`);
    return state;
  }

  /** Forget the server and the token on this phone (the dashboard can revoke it there too). */
  unpair(): void {
    this.d.store.remove(STATE_FILE);
    this.state = null;
    this.loaded = Promise.resolve(null);
    this.d.log('info', 'vault: unpaired');
  }

  /** Scopes the server reports for this token (a grant on the dashboard shows up here). */
  setScopes(scopes: string[]): void {
    if (!this.state || scopes.join() === this.state.scopes.join()) return;
    this.state = { ...this.state, scopes };
    void this.d.store.write(STATE_FILE, JSON.stringify(this.state)).catch(() => undefined);
  }

  /** An API call (path starts with /v1/). JSON in, JSON out (or the raw response for files). */
  async request(method: string, path: string, o: RequestOptions = {}): Promise<VaultHttpResponse> {
    const s = (await this.load()) ?? null;
    if (!s) throw new VaultError('NOT_PAIRED', 'Not paired with a home server.');
    if (o.fast && this.down) throw new VaultError('UNREACHABLE', 'The home server didn’t answer.');
    const q = o.query ? Object.entries(o.query).filter(([, v]) => v !== undefined && v !== '') : [];
    const url = `${vaultBase(s.url)}${path}${q.length ? `?${q.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&')}` : ''}`;
    const headers: Record<string, string> = { ...(o.headers ?? {}), Authorization: `Bearer ${s.token}` };
    const extra: { body?: string; bodyBase64?: string; responseType?: 'text' | 'base64' } = {};
    if (o.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      extra.body = JSON.stringify(o.json);
    }
    if (o.bodyBase64 !== undefined) {
      if (!this.d.binaryBodies) throw new VaultError('UNSUPPORTED', 'Uploading needs a newer app build.');
      extra.bodyBase64 = o.bodyBase64;
    }
    if (o.responseType) extra.responseType = o.responseType;
    return this.send(url, method, headers, extra, o.timeoutMs ?? (o.fast ? FAST_TIMEOUT_MS : SYNC_TIMEOUT_MS));
  }

  /** request() + the JSON body. */
  async call<T>(method: string, path: string, o: RequestOptions = {}): Promise<T> {
    return this.json(await this.request(method, path, o)) as T;
  }

  private json(r: VaultHttpResponse): unknown {
    if (!r.body) return null;
    try {
      return JSON.parse(r.body) as unknown;
    } catch {
      throw new VaultError('SERVER', 'The home server sent something that isn’t JSON.');
    }
  }

  private async send(url: string, method: string, headers: Record<string, string>, extra: { body?: string; bodyBase64?: string; responseType?: 'text' | 'base64' }, timeoutMs: number): Promise<VaultHttpResponse> {
    let r: VaultHttpResponse;
    try {
      r = await this.d.http({ url, method, headers, timeoutMs, ...extra });
    } catch (err) {
      this.downUntil = this.d.now() + DOWN_MS;
      const msg = err instanceof Error ? err.message : String(err);
      this.lastProblem = /timed out|timeout/i.test(msg) ? 'TIMEOUT' : 'UNREACHABLE';
      throw new VaultError(this.lastProblem as VaultErrorCode, `The home server didn’t answer (${maskUrls(msg).slice(0, 120)})`);
    }
    // 0: no answer at all. 502/504 with no body: `tailscale serve` in front of the server got nothing back (the
    // server is down, or it closed the socket on a request without a token): not an error of the server's own.
    if (r.status === 0 || ((r.status === 502 || r.status === 504) && !(r.body ?? '').trim() && !r.base64)) {
      this.downUntil = this.d.now() + DOWN_MS;
      this.lastProblem = 'UNREACHABLE';
      throw new VaultError('UNREACHABLE', 'The home server didn’t answer.');
    }
    this.downUntil = 0;
    if (r.status >= 200 && r.status < 300) {
      this.lastOkAt = this.d.now();
      this.lastProblem = null;
      return r;
    }
    let code = statusCode(r.status);
    let message = `The home server answered ${r.status}`;
    try {
      const e = r.body ? (JSON.parse(r.body) as { error?: { code?: unknown; message?: unknown } }).error : undefined;
      if (e && typeof e.code === 'string' && CODES.has(e.code as VaultErrorCode)) code = e.code as VaultErrorCode;
      if (e && typeof e.message === 'string') message = maskUrls(e.message).slice(0, 200);
    } catch {
      // not JSON: the status code says enough
    }
    this.lastProblem = code;
    if (code === 'UNAUTHORIZED') this.d.log('warn', 'vault: the server refused this device token');
    throw new VaultError(code, message, r.status, r.headers);
  }
}
