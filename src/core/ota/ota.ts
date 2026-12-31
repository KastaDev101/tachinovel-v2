/**
 * Over-the-air web updates (personal flavor only; compiled out of the store flavor, see core.ts).
 *
 * Most changes are web UI and core JS, so new web bundles are published with each release (tools/ota-pack.ts,
 * release workflow) on the rolling release "ota": `manifest.json` (signed, Ed25519) and the pack it names. A second,
 * private source is the owner's PC on home Wi-Fi (tools/ota-lan.ts, lan.ts, lan-poller.ts): same manifest and pack
 * format, its own key (OTA_LAN_PUBLIC_KEY), checked at launch, on every return to the app and every 15 s while on
 * screen. A third, the paired home server (vault-source.ts), serves the PC's same signed files over Tailscale: once
 * this iPhone is paired it is asked first and the PC is the fallback (checkPrivate). The newest bundle (builtAt) wins
 * across all sources; nothing older than what runs or is staged is taken.
 *
 *   check   fetch the manifest; verify the signature with that source's public key (native CryptoKit); accept it
 *           only for this flavor and NATIVE_LEVEL (the native↔JS contract it was built for), when it is newer than
 *           the bundle running now (and the one staged), is not the code already running (`sourceId`) and is not
 *           marked bad;
 *   stage   download the pack (UTF-8 JSON of the www/ files), check its SHA-256 and size against the
 *           signed manifest, write ota/bundles/<id>/ (via a temp folder), make it `state.active`;
 *   switch  the NEXT launch: WebBundle.swift loads it (UI and core) if it passes the same checks; or right away
 *           (`applyNow`, "Update Now" or a return to the app): WebBundle.swift restarts the core and reloads the page
 *           from it, with the same attempt counting;
 *   health  each launch of an OTA bundle (cold, or switched in) counts an attempt (ota/launch.json, written by Swift);
 *           the core confirms it once the UI's app.boot is answered within BOOT_DEADLINE_MS. Two unconfirmed
 *           launches in a row (or a switched-in bundle unconfirmed after the deadline) and Swift goes back to what ran
 *           before (rolledBack); the core then marks that bundle bad so it is never staged again.
 *
 * Files (local store, <Application Support>/TachiNovel/ota/; device-only, not in the app's backups):
 *   state.json   { version: 1, active: Staged | null, bad: string[], lastCheck?, lastError? }   (core)
 *   launch.json  { id: string | null, attempt: number, at: number, confirmed?: boolean, rolledBack?: string } (Swift; core sets confirmed)
 *   lan.json     { version: 1, url, etag?, lastOk?, lastError? }   the private source (lan.ts)
 *   vault.json   { version: 1, key, etag?, lastOk?, lastError?, refused? }   the home server source (vault-source.ts)
 *   bundles/<id>/index.html, core/core.js, …
 */
import type { NativeHost } from '../native-api.ts';
import type { NativePlatform } from '../platform.ts';
import {
  LAN_MANIFEST_TIMEOUT_MS,
  LAN_MAX_PACK_BYTES,
  LAN_PACK_TIMEOUT_MS,
  LAN_STATE_FILE,
  type LanState,
  lanSourceLabel,
  lanSourceProblem,
  parseHttpUrl,
  resolveLanPackUrl,
} from './lan.ts';
import { NATIVE_LEVEL } from './native-level.ts';
import { OTA_LAN_PUBLIC_KEY, OTA_PUBLIC_KEY } from './public-key.ts';
import {
  maskUrlsIn,
  readVaultPairing,
  resolveVaultPackUrl,
  VAULT_OTA_STATE_FILE,
  VAULT_PAIRING_FILE,
  vaultAuthFor,
  vaultBackoffMs,
  vaultManifestUrl,
  type VaultOtaState,
  type VaultPairing,
} from './vault-source.ts';

export const MANIFEST_URL = 'https://github.com/KastaDev101/tachinovel-v2/releases/download/ota/manifest.json';
export const MANIFEST_FORMAT = 'tachinovel-ota/1';
export const PACK_FORMAT = 'tachinovel-ota-pack/1';
/** The UI must have booted within this long after launch for the launch to count as healthy. */
export const BOOT_DEADLINE_MS = 30_000;
/** Unconfirmed launches of one bundle before Swift falls back to the embedded bundle (WebBundle.swift). */
export const MAX_ATTEMPTS = 2;
/** Background checks at most this often. */
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const MAX_PACK_BYTES = 12 * 1024 * 1024;

export type OtaSource = 'github' | 'lan' | 'vault';

export interface Manifest {
  format: string;
  id: string;
  version: string;
  build: string;
  /** ISO time of the web build (bundles are compared by it). */
  builtAt: string;
  flavor: 'personal' | 'store';
  nativeLevel: number;
  /** GitHub: an https URL. LAN: a file name next to the manifest, or a URL on its origin. */
  pack: { url: string; sha256: string; size: number };
  notes?: string;
  /** The build's source fingerprint (www/build-info.json `sourceId`, tools/build.ts): equal = the same code. */
  sourceId?: string;
  /** Ed25519 over canonicalJson(manifest without `signature`), base64. */
  signature: string;
}

export interface Staged {
  id: string;
  version: string;
  build: string;
  builtAt: string;
  nativeLevel: number;
  stagedAt: number;
  source?: OtaSource;
}

export interface OtaState {
  version: 1;
  active: Staged | null;
  bad: string[];
  lastCheck?: number;
  lastError?: string;
}

export interface LaunchRecord {
  /** OTA bundle this launch runs, or null (embedded). */
  id: string | null;
  attempt: number;
  at: number;
  confirmed?: boolean;
  /** Set by Swift when it gave up on a bundle (too many unconfirmed launches). */
  rolledBack?: string | null;
}

export interface Running {
  source: 'embedded' | 'ota';
  id: string | null;
  version: string;
  builtAt: string;
}

export interface CheckResult {
  status: 'up-to-date' | 'staged' | 'not-configured' | 'error';
  message: string;
  version?: string;
}

export interface ApplyResult {
  /** True: the app is switching to the update now (the core restarts and the page reloads). */
  switching: boolean;
  message: string;
}

/** JSON with sorted keys and no whitespace: what is signed and verified. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(',')}}`;
}

export function signedPayload(m: Manifest): string {
  const { signature: _signature, ...rest } = m;
  return canonicalJson(rest);
}

const ID_RE = /^[A-Za-z0-9._-]{1,80}$/;

export interface RejectOptions {
  verify: (payload: string, sig: string) => boolean;
  flavor: string;
  runningBuiltAt: string;
  bad: readonly string[];
  /** The running code's fingerprint: a manifest with the same `sourceId` is the code already running. */
  runningSourceId?: string;
  /** Set for the private LAN source: its manifest URL (the pack must be next to it, or on its origin). */
  lanManifestUrl?: string;
}

/** Why a manifest can't be used here, or null when it can. */
export function rejectReason(m: Manifest, opts: RejectOptions): string | null {
  if (m.format !== MANIFEST_FORMAT) return `unknown manifest format ${String(m.format)}`;
  if (!ID_RE.test(m.id)) return 'bad bundle id';
  if (typeof m.signature !== 'string' || !opts.verify(signedPayload(m), m.signature)) return 'signature does not verify';
  if (m.flavor !== opts.flavor) return `bundle is for the ${m.flavor} flavor`;
  if (m.nativeLevel !== NATIVE_LEVEL) return `bundle needs native level ${m.nativeLevel}, this app has ${NATIVE_LEVEL}`;
  if (opts.bad.includes(m.id)) return 'bundle was rolled back before';
  if (!(Date.parse(m.builtAt) > Date.parse(opts.runningBuiltAt))) return 'not newer than the running bundle';
  if (opts.runningSourceId && typeof m.sourceId === 'string' && m.sourceId === opts.runningSourceId) return 'not newer: the same code is running';
  const pack = m.pack as Partial<Manifest['pack']> | undefined;
  if (!pack || typeof pack.url !== 'string' || typeof pack.sha256 !== 'string' || typeof pack.size !== 'number') return 'bad pack reference';
  const max = opts.lanManifestUrl ? LAN_MAX_PACK_BYTES : MAX_PACK_BYTES;
  if (!/^[0-9a-f]{64}$/.test(pack.sha256) || !(pack.size > 0 && pack.size <= max)) return 'bad pack reference';
  if (opts.lanManifestUrl) {
    if (!resolveLanPackUrl(opts.lanManifestUrl, pack.url)) return 'bad pack reference (not next to its manifest)';
  } else if (!/^https:\/\//.test(pack.url)) {
    return 'bad pack reference';
  }
  return null;
}

/** Pack → files, rejecting anything that isn't a plain relative path inside the bundle. */
export function parsePack(text: string): Record<string, string> {
  const pack = JSON.parse(text) as { format?: string; files?: Record<string, unknown> };
  if (pack.format !== PACK_FORMAT || !pack.files || typeof pack.files !== 'object') throw new Error('not a web bundle pack');
  const files: Record<string, string> = {};
  for (const [p, content] of Object.entries(pack.files)) {
    if (typeof content !== 'string') throw new Error(`pack entry ${p} is not text`);
    if (!/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(p) || p.split('/').some((s) => s === '..' || s === '.')) throw new Error(`unsafe path in pack: ${p}`);
    files[p] = content;
  }
  if (!files['index.html'] || !files['core/core.js']) throw new Error('pack lacks index.html or core/core.js');
  return files;
}

const join = (a: string, b: string): string => (a.endsWith('/') ? a + b : `${a}/${b}`);
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
/** Problems that mean the source itself is wrong (logged as errors), not "nothing new". */
const isHardReason = (reason: string): boolean => reason.startsWith('signature') || reason.startsWith('unknown') || reason.startsWith('bad');

export interface OtaOptions {
  flavor: string;
  version: string;
  builtAt: string;
  now: number;
  /** Defaults to the committed GitHub key (tests pass their own). */
  publicKey?: string;
  /** Defaults to the committed LAN key (tests pass their own). */
  lanPublicKey?: string;
  /** The running code's fingerprint (__BUILD_SOURCE__). */
  sourceId?: string;
  /**
   * Fingerprint of the private sources packed with the running code (media-sources/pack.json `privateId`, written by
   * pack_ipa.py and tools/ota-lan.ts). A PC manifest's `sourceId` is "<code>+<private>".
   */
  privateId?: string;
}

export class Ota {
  private readonly host: NativeHost;
  private readonly platform: Pick<NativePlatform, 'http' | 'local' | 'log'>;
  private readonly dir: string;
  private readonly running: Running;
  private readonly flavor: string;
  private readonly launchAt: number;
  private readonly publicKey: string;
  private readonly lanPublicKey: string;
  private readonly sourceId: string | undefined;
  private readonly privateId: string;
  private checking: Promise<CheckResult> | null = null;
  private checkingLan: Promise<CheckResult> | null = null;
  private checkingPrivate: Promise<CheckResult> | null = null;
  /** Failed vault checks in a row and until when the vault is skipped (memory only: a launch tries it again). */
  private vaultFailures = 0;
  private vaultSkipUntil = 0;
  private vaultFailKey = '';
  /** state.json and bundles/ are changed by one check at a time (GitHub and LAN share them). */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(host: NativeHost, platform: Pick<NativePlatform, 'http' | 'local' | 'log'>, opts: OtaOptions) {
    this.host = host;
    this.platform = platform;
    this.flavor = opts.flavor;
    this.launchAt = opts.now;
    this.publicKey = opts.publicKey ?? OTA_PUBLIC_KEY;
    this.lanPublicKey = opts.lanPublicKey ?? OTA_LAN_PUBLIC_KEY;
    this.sourceId = opts.sourceId || undefined;
    this.privateId = opts.privateId ?? '';
    this.dir = platform.local.absolute('ota');
    const id = host.info.webBundle ?? null;
    this.running = { source: id ? 'ota' : 'embedded', id, version: opts.version, builtAt: opts.builtAt };
  }

  get configured(): boolean {
    return this.publicKey.length > 0;
  }

  /** A private LAN source is saved (and this build has its key). */
  get lanConfigured(): boolean {
    return this.lanPublicKey.length > 0 && this.lanSource() !== null;
  }

  /** The paired home server can serve updates (this build has the PC key, and the iPhone is paired over https). */
  get vaultConfigured(): boolean {
    return this.lanPublicKey.length > 0 && this.vaultPairing() !== null;
  }

  /** Any private source (the home server or the PC) is set: what lan-poller.ts polls. */
  get privateConfigured(): boolean {
    return this.lanConfigured || this.vaultConfigured;
  }

  private path(rel: string): string {
    return join(this.dir, rel);
  }

  private readJson<T>(rel: string): T | null {
    try {
      const t = this.host.fs.readText(this.path(rel));
      return t ? (JSON.parse(t) as T) : null;
    } catch {
      return null;
    }
  }

  private writeJson(rel: string, value: unknown): void {
    this.host.fs.mkdirp(this.dir);
    const tmp = this.path(`${rel}.tmp`);
    this.host.fs.writeText(tmp, JSON.stringify(value));
    if (this.host.fs.exists(this.path(rel))) this.host.fs.remove(this.path(rel));
    this.host.fs.move(tmp, this.path(rel));
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  state(): OtaState {
    const s = this.readJson<OtaState>('state.json');
    return s && s.version === 1 ? { ...s, bad: Array.isArray(s.bad) ? s.bad : [] } : { version: 1, active: null, bad: [] };
  }

  launch(): LaunchRecord | null {
    return this.readJson<LaunchRecord>('launch.json');
  }

  // ---- the private LAN source ----

  lanSource(): LanState | null {
    const s = this.readJson<LanState>(LAN_STATE_FILE);
    return s && s.version === 1 && typeof s.url === 'string' && lanSourceProblem(s.url) === null ? s : null;
  }

  /**
   * Send a small diagnostics line to the owner's PC (the same paired build server as the private updates:
   * POST <base>/diag). Only when a LAN source is set; 4 s timeout; never throws: true when the PC took it. Callers mask URLs first.
   */
  async sendDiag(entry: Record<string, unknown>): Promise<boolean> {
    const lan = this.lanSource();
    if (!lan || !/\/ota\/manifest\.json$/.test(lan.url)) return false;
    const url = lan.url.replace(/ota\/manifest\.json$/, 'diag');
    try {
      const res = await this.platform.http.request({ url, method: 'POST', timeoutMs: LAN_MANIFEST_TIMEOUT_MS, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(entry).slice(0, 60_000) });
      return res.status >= 200 && res.status < 300;
    } catch {
      // the PC is off or away from home: diagnostics are best effort
      return false;
    }
  }

  /** Save the PC's manifest URL (from the deep link). Throws with the reason when it isn't a LAN source. */
  setLanSource(url: string): void {
    const problem = lanSourceProblem(url);
    if (problem) throw Object.assign(new Error(`Private updates: ${problem}`), { code: 'INVALID_ARGS' });
    this.writeJson(LAN_STATE_FILE, { version: 1, url } satisfies LanState);
    this.platform.log('info', `Private updates on (PC ${lanSourceLabel(url) ?? '?'})`);
  }

  // ---- the home server source ----

  /** The paired home server (read each time: pairing and unpairing take effect by themselves). */
  vaultPairing(): VaultPairing | null {
    let text: string | null;
    try {
      text = this.host.fs.readText(this.platform.local.absolute(VAULT_PAIRING_FILE));
    } catch {
      return null;
    }
    return readVaultPairing(text, (token) => this.host.crypto.sha256Hex(token).slice(0, 12));
  }

  /** This pairing's update state (a new pairing starts fresh: no ETag, not refused). */
  private vaultState(p: VaultPairing): VaultOtaState {
    const s = this.readJson<VaultOtaState>(VAULT_OTA_STATE_FILE);
    return s && s.version === 1 && s.key === p.key ? s : { version: 1, key: p.key };
  }

  /** Off: forget the source (a bundle it staged stays; it is a normal signed update). */
  clearLanSource(): void {
    const p = this.path(LAN_STATE_FILE);
    if (this.host.fs.exists(p)) this.host.fs.remove(p);
    this.platform.log('info', 'Private updates off');
  }

  // ---- launches ----

  /** At startup: take note of a rollback Swift did (mark the bundle bad, drop it). */
  reconcile(): void {
    const launch = this.launch();
    if (!launch?.rolledBack) return;
    const s = this.state();
    const bad = launch.rolledBack;
    if (!s.bad.includes(bad)) s.bad.push(bad);
    if (s.active?.id === bad) {
      // A bundle switched in while the app ran failed: Swift went back to the web update that ran before, which stays
      // the one launches open (else the next launch would fall back to the app's own copy).
      s.active =
        this.running.source === 'ota' && this.running.id && this.running.id !== bad
          ? { id: this.running.id, version: this.running.version, build: '', builtAt: this.running.builtAt, nativeLevel: NATIVE_LEVEL, stagedAt: Date.now() }
          : null;
    }
    s.lastError = `bundle ${bad} did not start: back to the one before`;
    this.writeJson('state.json', s);
    this.writeJson('launch.json', { ...launch, rolledBack: null });
    this.removeBundle(bad);
    this.platform.log('warn', `Web update ${bad} failed to start; rolled back to the bundle before it`);
  }

  /** The UI booted: this launch is healthy if it happened within the deadline. Older bundles' folders can go then. */
  confirmBoot(now: number): void {
    const launch = this.launch();
    if (!launch || !launch.id || launch.confirmed || launch.id !== this.running.id) return;
    if (now - this.launchAt > BOOT_DEADLINE_MS) {
      this.platform.log('warn', `Web update ${launch.id} booted after ${Math.round((now - this.launchAt) / 1000)} s: not counted as healthy`);
      return;
    }
    this.writeJson('launch.json', { ...launch, confirmed: true, attempt: 0 });
    this.prune();
  }

  /** Keep only the running bundle and the staged one (a switched-in bundle's predecessor is no longer needed). */
  private prune(): void {
    const keep = new Set([this.running.id, this.state().active?.id].filter((x): x is string => !!x));
    const bundles = this.path('bundles');
    try {
      if (!this.host.fs.exists(bundles)) return;
      for (const name of this.host.fs.list(bundles)) if (!keep.has(name)) this.host.fs.remove(join(bundles, name));
    } catch {
      // left for the next confirmed launch
    }
  }

  /** The staged bundle when it is newer than the one running (it would run at the next launch), else null. */
  pending(): Staged | null {
    const a = this.state().active;
    if (!a || a.id === this.running.id || a.nativeLevel !== NATIVE_LEVEL) return null;
    return Date.parse(a.builtAt) > Date.parse(this.running.builtAt) ? a : null;
  }

  status(): {
    configured: boolean;
    running: Running;
    active: Staged | null;
    pending: Staged | null;
    lastCheck: number | null;
    lastError: string | null;
    lan: { on: boolean; pc: string | null; lastOk: number | null; lastError: string | null };
    vault: { on: boolean; refused: boolean; lastOk: number | null; lastError: string | null };
    /** Where the staged (or running) web update came from. */
    lastSource: OtaSource | null;
    canApplyNow: boolean;
  } {
    const s = this.state();
    const lan = this.lanPublicKey ? this.lanSource() : null;
    const pairing = this.lanPublicKey ? this.vaultPairing() : null;
    const v = pairing ? this.vaultState(pairing) : null;
    return {
      configured: this.configured,
      running: this.running,
      active: s.active,
      pending: this.pending(),
      lastCheck: s.lastCheck ?? null,
      lastError: s.lastError ?? null,
      lan: { on: lan !== null, pc: lan ? lanSourceLabel(lan.url) : null, lastOk: lan?.lastOk ?? null, lastError: lan?.lastError ?? null },
      vault: { on: v !== null && !v.refused, refused: v?.refused === true, lastOk: v?.lastOk ?? null, lastError: v?.lastError ?? null },
      lastSource: s.active?.source ?? null,
      canApplyNow: typeof this.host.ui?.applyWebUpdate === 'function',
    };
  }

  /**
   * Switch to the staged update now: WebBundle.swift restarts the core and reloads the page from it (same health
   * rules as a launch). Builds without that answer `switching: false` (it applies at the next launch).
   */
  applyNow(): ApplyResult {
    const p = this.pending();
    if (!p) return { switching: false, message: 'No update is waiting.' };
    if (typeof this.host.ui?.applyWebUpdate !== 'function') return { switching: false, message: `Version ${p.version} applies when TachiNovel next starts.` };
    let refused: string;
    try {
      refused = this.host.ui.applyWebUpdate(p.id);
    } catch (err) {
      refused = errorText(err);
    }
    if (refused) {
      this.platform.log('warn', `Web update ${p.id} not switched in now: ${refused}`);
      return { switching: false, message: `${refused}. It applies when TachiNovel next starts.` };
    }
    this.platform.log('info', `Switching to web update ${p.id} now`);
    return { switching: true, message: `Updating to ${p.version}…` };
  }

  // ---- checks ----

  check(opts: { force?: boolean; now: number }): Promise<CheckResult> {
    this.checking ??= this.exclusive(() => this.doCheck(opts)).finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  /** The private LAN source (no pacing here: lan-poller.ts decides when). */
  checkLan(opts: { now: number }): Promise<CheckResult> {
    this.checkingLan ??= this.exclusive(() => this.doCheckLan(opts)).finally(() => {
      this.checkingLan = null;
    });
    return this.checkingLan;
  }

  /**
   * The private sources: the paired home server first; the PC when the server is not paired, didn't answer, answered
   * anything but 2xx/304, sent something that doesn't verify, or refused this iPhone (401). When the server has
   * nothing new (304, or not newer) the PC is asked too: it can be ahead of the server until the next sync, and the
   * newer signed manifest wins (rejectReason against the newest staged/running bundle). No pacing here.
   */
  checkPrivate(opts: { now: number }): Promise<CheckResult> {
    this.checkingPrivate ??= (async () => {
      const vault = this.vaultConfigured ? await this.exclusive(() => this.doCheckVault(opts)) : null;
      if (vault?.status === 'staged') return vault;
      if (vault?.status === 'up-to-date') {
        if (!this.lanConfigured) return vault;
        const lan = await this.checkLan(opts);
        // The PC away (error) or with nothing newer: the server's answer stands.
        return lan.status === 'staged' ? lan : vault;
      }
      if (this.lanConfigured) return this.checkLan(opts);
      return vault ?? { status: 'not-configured' as const, message: 'Private updates are off.' };
    })().finally(() => {
      this.checkingPrivate = null;
    });
    return this.checkingPrivate;
  }

  private async doCheckVault(opts: { now: number }): Promise<CheckResult> {
    const p = this.lanPublicKey ? this.vaultPairing() : null;
    if (!p) return { status: 'not-configured', message: 'Not paired with a home server.' };
    const v = this.vaultState(p);
    if (v.refused) return { status: 'error', message: 'Pairing ended. Pair again to get updates from the server.' };
    if (this.vaultFailKey !== p.key) {
      this.vaultFailKey = p.key;
      this.vaultFailures = 0;
      this.vaultSkipUntil = 0;
    }
    if (opts.now < this.vaultSkipUntil) return { status: 'error', message: 'The home server didn’t answer; trying it again later.' };
    const remember = (change: Partial<VaultOtaState>): void => {
      const cur = this.vaultPairing();
      if (cur && cur.key === p.key) this.writeJson(VAULT_OTA_STATE_FILE, { ...this.vaultState(cur), ...change });
    };
    const url = vaultManifestUrl(p);
    try {
      const res = await this.platform.http.request({
        url,
        timeoutMs: LAN_MANIFEST_TIMEOUT_MS,
        headers: { 'Cache-Control': 'no-cache', ...(v.etag ? { 'If-None-Match': v.etag } : {}), ...vaultAuthFor(url, p) },
      });
      if (res.status === 401) {
        remember({ refused: true, etag: undefined, lastError: 'Pairing ended. Pair again to get updates from the server.' });
        this.platform.log('warn', 'Web updates: the home server refused this iPhone (pair again); using the PC');
        return { status: 'error', message: 'Pairing ended. Pair again to get updates from the server.' };
      }
      if (res.status === 304) {
        this.vaultOk();
        remember({ lastOk: opts.now, lastError: undefined });
        return { status: 'up-to-date', message: 'Up to date (the home server has nothing new).' };
      }
      if (res.status !== 200) throw new Error(`home server manifest: HTTP ${res.status}`);
      const m = JSON.parse(res.body) as Manifest;
      const s = this.state();
      const reason = rejectReason(m, {
        verify: (payload, sig) => this.host.crypto.verifyEd25519(this.lanPublicKey, payload, sig),
        flavor: this.flavor,
        runningBuiltAt: this.newest(s),
        bad: s.bad,
        lanManifestUrl: url,
        ...(this.sourceId ? { runningSourceId: `${this.sourceId}+${this.privateId}` } : {}),
      });
      const etag = res.headers.etag;
      if (reason) {
        if (isHardReason(reason)) throw new Error(reason);
        this.vaultOk();
        remember({ lastOk: opts.now, lastError: undefined, ...(etag ? { etag } : {}) });
        return { status: 'up-to-date', message: `Up to date (${reason}).` };
      }
      const packUrl = resolveVaultPackUrl(url, m.pack.url, p);
      if (!packUrl) throw new Error('bad pack reference (not next to its manifest)');
      await this.stage(m, packUrl, s, { now: opts.now, source: 'vault', timeoutMs: LAN_PACK_TIMEOUT_MS, headers: vaultAuthFor(packUrl, p) });
      this.vaultOk();
      remember({ lastOk: opts.now, lastError: undefined, ...(etag ? { etag } : {}) });
      return { status: 'staged', message: `Version ${m.version} (${m.build}) from your home server is ready.`, version: m.version };
    } catch (err) {
      const message = maskUrlsIn(errorText(err));
      this.vaultFailures += 1;
      this.vaultSkipUntil = opts.now + vaultBackoffMs(this.vaultFailures);
      remember({ lastError: message, etag: undefined });
      return { status: 'error', message };
    }
  }

  private vaultOk(): void {
    this.vaultFailures = 0;
    this.vaultSkipUntil = 0;
  }

  /** What a new manifest must beat: the running bundle, or the staged one when that is newer. */
  private newest(s: OtaState): string {
    return s.active && Date.parse(s.active.builtAt) > Date.parse(this.running.builtAt) ? s.active.builtAt : this.running.builtAt;
  }

  private async doCheck(opts: { force?: boolean; now: number }): Promise<CheckResult> {
    if (!this.configured) return { status: 'not-configured', message: 'Web updates are not set up in this build (no public key).' };
    const s = this.state();
    if (!opts.force && s.lastCheck && opts.now - s.lastCheck < CHECK_INTERVAL_MS) {
      return { status: 'up-to-date', message: 'Checked recently.' };
    }
    s.lastCheck = opts.now;
    try {
      const res = await this.platform.http.request({ url: MANIFEST_URL, timeoutMs: 20_000 });
      if (res.status === 404) {
        delete s.lastError;
        this.writeJson('state.json', s);
        return { status: 'up-to-date', message: 'No web updates published yet.' };
      }
      if (res.status !== 200) throw new Error(`manifest: HTTP ${res.status}`);
      const m = JSON.parse(res.body) as Manifest;
      const reason = rejectReason(m, {
        verify: (payload, sig) => this.host.crypto.verifyEd25519(this.publicKey, payload, sig),
        flavor: this.flavor,
        runningBuiltAt: this.newest(s),
        bad: s.bad,
        ...(this.sourceId ? { runningSourceId: this.sourceId } : {}),
      });
      if (reason) {
        if (isHardReason(reason)) throw new Error(reason);
        delete s.lastError;
        this.writeJson('state.json', s);
        return { status: 'up-to-date', message: `Up to date (${reason}).` };
      }
      await this.stage(m, m.pack.url, s, { now: opts.now, source: 'github', timeoutMs: 120_000 });
      return { status: 'staged', message: `Version ${m.version} is ready and applies when TachiNovel next starts.`, version: m.version };
    } catch (err) {
      const message = errorText(err);
      s.lastError = message;
      this.writeJson('state.json', s);
      this.platform.log('warn', `Web update check failed: ${message}`);
      return { status: 'error', message };
    }
  }

  private async doCheckLan(opts: { now: number }): Promise<CheckResult> {
    const lan = this.lanSource();
    if (!this.lanPublicKey || !lan) return { status: 'not-configured', message: 'Private updates are off.' };
    const remember = (change: Partial<LanState>): void => {
      const cur = this.lanSource();
      if (cur && cur.url === lan.url) this.writeJson(LAN_STATE_FILE, { ...cur, ...change });
    };
    try {
      const res = await this.platform.http.request({
        url: lan.url,
        timeoutMs: LAN_MANIFEST_TIMEOUT_MS,
        headers: { 'Cache-Control': 'no-cache', ...(lan.etag ? { 'If-None-Match': lan.etag } : {}) },
      });
      if (res.status === 304) {
        remember({ lastOk: opts.now, lastError: undefined });
        return { status: 'up-to-date', message: 'Up to date (PC has nothing new).' };
      }
      if (res.status === 404) {
        remember({ lastOk: opts.now, lastError: undefined });
        return { status: 'up-to-date', message: 'The PC has not published an update yet.' };
      }
      if (res.status !== 200) throw new Error(`PC manifest: HTTP ${res.status}`);
      const m = JSON.parse(res.body) as Manifest;
      const s = this.state();
      const reason = rejectReason(m, {
        verify: (payload, sig) => this.host.crypto.verifyEd25519(this.lanPublicKey, payload, sig),
        flavor: this.flavor,
        runningBuiltAt: this.newest(s),
        bad: s.bad,
        lanManifestUrl: lan.url,
        ...(this.sourceId ? { runningSourceId: `${this.sourceId}+${this.privateId}` } : {}),
      });
      const etag = res.headers.etag;
      if (reason) {
        if (isHardReason(reason)) throw new Error(reason);
        remember({ lastOk: opts.now, lastError: undefined, ...(etag ? { etag } : {}) });
        return { status: 'up-to-date', message: `Up to date (${reason}).` };
      }
      const packUrl = resolveLanPackUrl(lan.url, m.pack.url) as string; // checked by rejectReason
      await this.stage(m, packUrl, s, { now: opts.now, source: 'lan', timeoutMs: LAN_PACK_TIMEOUT_MS });
      remember({ lastOk: opts.now, lastError: undefined, ...(etag ? { etag } : {}) });
      return { status: 'staged', message: `Version ${m.version} (${m.build}) from your PC is ready.`, version: m.version };
    } catch (err) {
      const message = errorText(err);
      remember({ lastError: message, etag: undefined });
      return { status: 'error', message };
    }
  }

  /** Download, verify and install the pack, then make it the staged bundle. Throws on any mismatch. */
  private async stage(m: Manifest, packUrl: string, s: OtaState, o: { now: number; source: OtaSource; timeoutMs: number; headers?: Record<string, string> }): Promise<void> {
    if (o.source !== 'github' && !parseHttpUrl(packUrl)) throw new Error('bad pack reference');
    const pack = await this.platform.http.request({ url: packUrl, timeoutMs: o.timeoutMs, ...(o.headers && Object.keys(o.headers).length ? { headers: o.headers } : {}) });
    if (pack.status !== 200) throw new Error(`pack: HTTP ${pack.status}`);
    if (this.host.crypto.sha256Hex(pack.body) !== m.pack.sha256) throw new Error('pack checksum does not match the signed manifest');
    const files = parsePack(pack.body);
    // Another check may have staged something newer while this pack downloaded: newest wins.
    const now = this.state();
    if (now.active && Date.parse(now.active.builtAt) >= Date.parse(m.builtAt)) throw new Error('a newer update was staged meanwhile');
    this.install(m.id, files);
    const previous = now.active?.id;
    const next: OtaState = { ...now, lastCheck: s.lastCheck ?? now.lastCheck, active: { id: m.id, version: m.version, build: m.build, builtAt: m.builtAt, nativeLevel: m.nativeLevel, stagedAt: o.now, source: o.source } };
    delete next.lastError;
    if (next.lastCheck === undefined) delete next.lastCheck;
    this.writeJson('state.json', next);
    if (previous && previous !== m.id && previous !== this.running.id) this.removeBundle(previous);
    this.platform.log('info', `Web update ${m.version} (${m.build}) from ${o.source === 'lan' ? 'the PC' : o.source === 'vault' ? 'the home server' : 'GitHub'} downloaded`);
  }

  private install(id: string, files: Record<string, string>): void {
    const fs = this.host.fs;
    const bundles = this.path('bundles');
    const tmp = join(bundles, `${id}.tmp`);
    const final = join(bundles, id);
    fs.mkdirp(bundles);
    if (fs.exists(tmp)) fs.remove(tmp);
    for (const [rel, content] of Object.entries(files)) {
      const abs = join(tmp, rel);
      fs.mkdirp(abs.slice(0, abs.lastIndexOf('/')));
      fs.writeText(abs, content);
    }
    if (fs.exists(final)) {
      if (id === this.running.id) throw new Error('that bundle is running now');
      fs.remove(final);
    }
    fs.move(tmp, final);
  }

  private removeBundle(id: string): void {
    const p = join(this.path('bundles'), id);
    try {
      if (this.host.fs.exists(p) && id !== this.running.id) this.host.fs.remove(p);
    } catch {
      // left for the next cleanup
    }
  }
}
