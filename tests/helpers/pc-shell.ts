/**
 * "PC shell": the closest thing to the iOS app that runs on Windows.
 *
 *   WebKit (Playwright) page            Node
 *   ───────────────────────────         ─────────────────────────────────────────────
 *   www/index.html (built UI)    ◄────  tiny HTTP server (also serves /covers/*, /cache/img-* like TachiRouter)
 *   Capacitor's REAL native-bridge.js   ← injected exactly like CAPBridgeViewController does
 *   window.webkit.messageHandlers ───►  fake CAPBridge: routes plugin calls
 *        .bridge.postMessage                Core.call → the BUILT core.js in a vm (native-mock)
 *   Capacitor.fromNative(...)    ◄────      core events → the "event" listener (like CorePlugin)
 *
 * Only the Swift layer is replaced; UI, transport protocol and core are the real artifacts.
 */
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { webkit, devices, type Browser, type Page } from 'playwright-core';
import type { CoreHarness, MockOptions } from './native-mock.ts';
import { startCoreInVm } from './native-mock.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
export const nativeBridgeJs = path.join(root, 'node_modules', '@capacitor', 'ios', 'Capacitor', 'Capacitor', 'assets', 'native-bridge.js');

type Rtype = 'promise' | 'callback' | null;
/** Plugin headers as JSExport.swift builds them (base methods + the plugin's own). */
/** `CAPPluginMethod(name: "…")` entries of a native plugin under ios/App/App/Native. */
function swiftPluginMethods(rel: string): string[] {
  const src = readFileSync(path.join(import.meta.dirname, '..', '..', 'ios', 'App', 'App', 'Native', rel), 'utf8');
  return [...src.matchAll(/CAPPluginMethod\(name: "([A-Za-z]+)"/g)].map((m) => m[1] as string);
}

/** The methods of the plugin with this jsName inside a Swift file that holds several plugins. */
function swiftJsPluginMethods(rel: string, jsName: string): string[] {
  const src = readFileSync(path.join(import.meta.dirname, '..', '..', 'ios', 'App', 'App', 'Native', rel), 'utf8');
  const at = src.indexOf(`jsName = "${jsName}"`);
  // From the jsName to the end of its pluginMethods array (its own line "    ]").
  const block = at < 0 ? '' : src.slice(at, src.indexOf('\n    ]', at));
  return [...block.matchAll(/CAPPluginMethod\(name: "([A-Za-z]+)"/g)].map((m) => m[1] as string);
}

export const PLUGINS: Record<string, Record<string, Rtype>> = {
  Core: { call: 'promise' },
  // Exactly the methods CorePlugin.swift's TachiNative registers (keep-awake, recovery, gallery player + downloads).
  TachiNative: Object.fromEntries(swiftJsPluginMethods('Shell/CorePlugin.swift', 'TachiNative').map((m) => [m, 'promise'])),
  // Exactly the methods DiagFolderPlugin.swift registers (status, menu, storage, cleanStorage).
  DiagFolder: Object.fromEntries(swiftPluginMethods('Shell/DiagFolderPlugin.swift').map((m) => [m, 'promise'])),
  // Exactly the methods NarrationPlugin.swift registers (read from the Swift source, so they can't drift).
  Narration: Object.fromEntries(swiftPluginMethods('Narration/NarrationPlugin.swift').map((m) => [m, 'promise'])),
  // Her model, packs and voice tests (ExpressiveVoicePlugin.swift).
  ExpressiveVoice: Object.fromEntries(swiftPluginMethods('Voice/Expressive/ExpressiveVoicePlugin.swift').map((m) => [m, 'promise'])),
  Haptics: { impact: 'promise', notification: 'promise', vibrate: 'promise', selectionStart: 'promise', selectionChanged: 'promise', selectionEnd: 'promise' },
  Store: { products: 'promise', purchase: 'promise', restore: 'promise', entitlements: 'promise', manageSubscriptions: 'promise', redeemOfferCode: 'promise' },
  SplashScreen: { show: 'promise', hide: 'promise' },
  StatusBar: { setStyle: 'promise', setBackgroundColor: 'promise', show: 'promise', hide: 'promise', getInfo: 'promise', setOverlaysWebView: 'promise' },
};

export function headersScript(): string {
  const base = [
    { name: 'addListener', rtype: null },
    { name: 'removeListener', rtype: null },
    { name: 'removeAllListeners', rtype: 'promise' },
    { name: 'checkPermissions', rtype: 'promise' },
    { name: 'requestPermissions', rtype: 'promise' },
  ];
  const headers = Object.entries(PLUGINS).map(([name, methods]) => ({
    name,
    methods: [...base, ...Object.entries(methods).map(([m, rtype]) => ({ name: m, rtype }))],
  }));
  return `(function(w){var a=(w.Capacitor=w.Capacitor||{});a.PluginHeaders=(a.PluginHeaders||[]).concat(${JSON.stringify(headers)});})(window);`;
}

/**
 * A canned reply (PcShell.pluginReplies) that never answers: the call stays pending, like a native method stuck on a
 * system service (build 437: Narration.voiceSettings waited forever on iOS's voice list in the CI simulator).
 */
export const NO_REPLY = Symbol('no reply');

export interface PluginCall {
  pluginId: string;
  methodName: string;
  options: Record<string, unknown>;
}

export interface PcShell {
  readonly page: Page;
  readonly core: CoreHarness;
  /** Every non-Core plugin call the UI made (Narration.play, SplashScreen.hide, …). */
  readonly pluginCalls: PluginCall[];
  readonly pageErrors: string[];
  readonly consoleErrors: string[];
  /** Push a plugin event to the page's listeners, like CAPPlugin.notifyListeners. */
  emitPluginEvent(plugin: string, event: string, data: Record<string, unknown>): void;
  /** Canned answers for non-Core plugin methods (default: {}); a canned function that throws rejects the call. */
  readonly pluginReplies: Map<string, (options: Record<string, unknown>) => unknown>;
  /**
   * Developer options as native keeps them (DeveloperOptions.swift): null until set here or by the page
   * (Narration.setVoiceSettings {developer}); while set, every Narration.voiceSettings answer carries them.
   */
  developer: DeveloperOptions | null;
  close(): Promise<void>;
}

/** Developer options as native keeps them (DeveloperOptions.swift; src/ui/native/dev-flags.ts). */
export interface DeveloperOptions {
  on: boolean;
  playerDetails: boolean;
  phonemes: boolean;
}

export async function startPcShell(opts: {
  wwwDir: string;
  core: Omit<MockOptions, 'wwwDir' | 'onEmit'>;
  beforeLoad?: (core: CoreHarness) => Promise<void>;
  /** localStorage entries set before the UI boots (e.g. v1's one-time reader tips). */
  initStorage?: Record<string, string>;
  /** Extra script run before the page's own (e.g. timer and listener counters, tests/shell/robustness.shell.ts). */
  initScript?: string;
}): Promise<PcShell> {
  let page: Page | null = null;
  let developer: DeveloperOptions | null = null;
  const listeners = new Map<string, string>(); // `${plugin}:${event}` → callbackId
  const fromNative = (result: Record<string, unknown>): void => {
    void page?.evaluate((r) => (window as unknown as { Capacitor: { fromNative(x: unknown): void } }).Capacitor.fromNative(r), result).catch(() => undefined);
  };
  const core = startCoreInVm({
    ...opts.core,
    wwwDir: opts.wwwDir,
    onEmit(event, payload) {
      const id = listeners.get('Core:event');
      if (id) fromNative({ callbackId: id, pluginId: 'Core', methodName: 'addListener', success: true, data: { event, payload }, save: true });
    },
  });
  await opts.beforeLoad?.(core);

  const html = readFileSync(path.join(opts.wwwDir, 'index.html'), 'utf8');
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    // Lazy UI scripts next to index.html (www/ui-manga.js), like Capacitor serves the web folder.
    if (/^\/[a-z0-9-]+\.js$/.test(url.pathname)) {
      try {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(readFileSync(path.join(opts.wwwDir, url.pathname.slice(1))));
      } catch {
        res.writeHead(404).end();
      }
      return;
    }
    if (url.pathname.startsWith('/covers/') && !url.pathname.slice(8).includes('/')) {
      try {
        res.writeHead(200).end(readFileSync(path.join(core.localAppDir, 'covers', url.pathname.slice(8))));
      } catch {
        res.writeHead(404).end();
      }
      return;
    }
    // Chapter illustrations the core fetched (v1 images.fetch → "cache/img-<hash>.<ext>"), like TachiRouter.
    const img = /^\/cache\/(img-[A-Za-z0-9_-]+\.[A-Za-z0-9]+)$/.exec(url.pathname);
    if (img?.[1]) {
      try {
        res.writeHead(200).end(readFileSync(path.join(core.localAppDir, 'cache', img[1])));
      } catch {
        res.writeHead(404).end();
      }
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  const browser: Browser = await webkit.launch();
  const context = await browser.newContext({ ...devices['iPhone 15 Pro'], colorScheme: 'dark' });
  page = await context.newPage();
  const pluginCalls: PluginCall[] = [];
  const pluginReplies = new Map<string, (options: Record<string, unknown>) => unknown>();
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  // No real network from the page (the UI never fetches; remote covers fail → covers.fetch, like CORP sites).
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.fulfill({ status: 403, body: 'blocked' }));

  await page.exposeBinding('__capPost', (_src, json: string) => {
    const msg = JSON.parse(json) as { callbackId: string; pluginId: string; methodName: string; options: Record<string, unknown> };
    const reply = (success: boolean, data: unknown): void => fromNative({ callbackId: msg.callbackId, pluginId: msg.pluginId, methodName: msg.methodName, success, data });
    if (msg.methodName === 'addListener') {
      listeners.set(`${msg.pluginId}:${String(msg.options.eventName)}`, msg.callbackId);
      return;
    }
    if (msg.pluginId === 'Core' && msg.methodName === 'call') {
      void core.callJson(String(msg.options.json)).then((res) => reply(true, { json: res }));
      return;
    }
    pluginCalls.push({ pluginId: msg.pluginId, methodName: msg.methodName, options: msg.options });
    // Developer options, kept like native keeps them (only the keys sent change).
    if (msg.pluginId === 'Narration' && msg.methodName === 'setVoiceSettings' && msg.options.developer && typeof msg.options.developer === 'object') {
      developer = { ...(developer ?? { on: false, playerDetails: false, phonemes: true }), ...(msg.options.developer as Partial<DeveloperOptions>) };
    }
    const withDeveloper = (data: unknown): unknown =>
      msg.pluginId === 'Narration' && msg.methodName === 'voiceSettings' && developer ? { ...(data as Record<string, unknown> | undefined), developer } : data;
    const canned = pluginReplies.get(`${msg.pluginId}.${msg.methodName}`);
    if (canned) {
      // A canned reply that throws is a rejected call, like CAPPluginCall.reject(message, code).
      let data: unknown;
      try {
        data = canned(msg.options);
      } catch (err) {
        const code = err && typeof err === 'object' && 'code' in err && typeof err.code === 'string' ? err.code : 'ERROR';
        fromNative({ callbackId: msg.callbackId, pluginId: msg.pluginId, methodName: msg.methodName, success: false, error: { message: err instanceof Error ? err.message : String(err), code } });
        return;
      }
      if (data === NO_REPLY) return;
      return reply(true, withDeveloper(data));
    }
    if (msg.pluginId === 'Narration' && msg.methodName === 'state') return reply(true, { status: 'idle' });
    if (msg.pluginId === 'Store' && msg.methodName === 'entitlements') return reply(true, { pro: false, source: null });
    reply(true, withDeveloper({}));
  });
  // Same injection order as CAPBridgeViewController: Capacitor global → native bridge → plugin headers.
  await page.addInitScript(`window.Capacitor={DEBUG:false,isLoggingEnabled:false,Plugins:{}};window.WEBVIEW_SERVER_URL=location.origin;` +
    `window.webkit={messageHandlers:{bridge:{postMessage:function(m){window.__capPost(JSON.stringify(m));}}}};`);
  await page.addInitScript({ path: nativeBridgeJs });
  if (opts.initStorage) {
    await page.addInitScript((entries: Record<string, string>) => {
      for (const [k, v] of Object.entries(entries)) localStorage.setItem(k, v);
    }, opts.initStorage);
  }
  await page.addInitScript(headersScript());
  if (opts.initScript) await page.addInitScript(opts.initScript);
  await page.goto(`http://127.0.0.1:${port}/`);

  const shell: PcShell = {
    page,
    core,
    pluginCalls,
    pageErrors,
    consoleErrors,
    pluginReplies,
    get developer() {
      return developer;
    },
    set developer(d: DeveloperOptions | null) {
      developer = d;
    },
    emitPluginEvent(plugin, event, data) {
      const id = listeners.get(`${plugin}:${event}`);
      if (id) fromNative({ callbackId: id, pluginId: plugin, methodName: 'addListener', success: true, data, save: true });
    },
    async close() {
      await browser.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      core.dispose();
    },
  };
  return shell;
}

/**
 * Turns Developer options on (or as given) the way native would answer them (shell.developer), and has the page read
 * its voice settings again, so More › Developer, About's switch and the player's voice details follow at once. Call
 * after the page has booted.
 */
export async function setDeveloperOptions(shell: PcShell, developer: Partial<DeveloperOptions> = {}): Promise<void> {
  shell.developer = { ...(shell.developer ?? { on: true, playerDetails: false, phonemes: true }), on: true, ...developer };
  await shell.page.evaluate(() => window.dispatchEvent(new Event('tn-voice-settings')));
}

/**
 * The Settings section (section switcher › Settings): the app-wide rows (General, Appearance, Backup, Storage, Help,
 * About, Developer) live there since the sections (2026-12-10). From any section, with the tabs on screen.
 */
export async function openAppSettings(page: Page): Promise<void> {
  // The sections row is in the bar but faded out (.is-off) until the switcher opens it (Settings always shows it).
  if (await page.locator('.sb-sections.is-off').count()) await page.getByTestId('section-switcher').click();
  await page.getByTestId('section-settings').click();
  await page.locator('[data-section="settings"].section-pane.is-active [data-testid="screen-settings"]').waitFor({ timeout: 5000 });
}

/** Web Novels › More, from any section (Developer and the app-wide rows live in Settings). */
export async function openNovelsMore(page: Page): Promise<void> {
  if (await page.locator('.sb-sections.is-off').count()) await page.getByTestId('section-switcher').click();
  await page.getByTestId('section-novels').click();
  await page.locator('.section-pane.is-active[data-section="novels"]').waitFor({ timeout: 5000 });
  await page.getByTestId('tab-more').click();
  await page.locator('.section-pane.is-active [data-testid="screen-more"]').waitFor({ timeout: 5000 });
}

/** Settings › Developer, from any section (Developer options must be on). */
export async function openDeveloper(shell: PcShell): Promise<void> {
  await openAppSettings(shell.page);
  await shell.page.getByTestId('more-developer-options').click();
  await shell.page.locator('[data-testid="screen-developer"]:not([inert])').waitFor({ timeout: 5000 });
}
