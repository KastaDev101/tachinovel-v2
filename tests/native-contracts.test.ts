/**
 * Static contracts between the Swift shell and the TypeScript that talks to it, read from the sources (no Mac here:
 * Swift is only compiled on CI, so a name typo on either side would otherwise first show on the phone):
 * - the packed source folders (NativeHostAPI.swift bundled(), the PC packer, the test harness, the core's reads);
 * - AnimePlayer: the events Swift emits and the options it parses vs player.ts;
 * - every Capacitor plugin's CAPPluginMethod list vs its TS interface;
 * - every CoreHost.request("…") name vs the core's handler tables;
 * - the native host object (NativeHostAPI.swift set(o, "…")) vs the Node mock the core tests run on;
 * - downloaded videos: tnfile:// answers with CORS and the page loads them with crossOrigin (the sharpener).
 */
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { bundledPath, EMBEDDED_ROOT_PREFIXES, startCoreInVm } from './helpers/native-mock.ts';
import { mockTransfers } from './helpers/mock-transfers.ts';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string): string => readFileSync(path.join(root, rel), 'utf8');
const NATIVE = 'ios/App/App/Native';
const walk = (dir: string, ext: string, out: string[] = []): string[] => {
  for (const n of readdirSync(dir)) {
    const p = path.join(dir, n);
    if (statSync(p).isDirectory()) walk(p, ext, out);
    else if (p.endsWith(ext)) out.push(p);
  }
  return out;
};
const swiftFiles = walk(path.join(root, 'ios/App/App'), '.swift').filter((f) => !f.includes(`${path.sep}public${path.sep}`));
const tsFiles = [...walk(path.join(root, 'src'), '.ts'), ...walk(path.join(root, 'src'), '.tsx')];

/** The text between the `{` at/after `from` and its matching `}`. */
function braceBody(src: string, from: number): string {
  let i = src.indexOf('{', from);
  const start = i;
  for (let depth = 0; i >= 0 && i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start + 1, i);
  }
  throw new Error(`no matching brace after ${from}`);
}
/** Member names of `interface Name { … }` (top level of the body only). */
function interfaceMembers(src: string, name: string): string[] {
  const at = src.search(new RegExp(`(?:interface|type) ${name}\\b`));
  if (at < 0) throw new Error(`interface ${name} not found`);
  const body = braceBody(src, at);
  const out = new Set<string>();
  let depth = 0;
  for (const line of body.split('\n')) {
    if (depth === 0) {
      const m = /^\s*(?:readonly\s+)?(\w+)\??\s*[(<:]/.exec(line);
      if (m?.[1]) out.add(m[1]);
    }
    for (const ch of line) {
      if (ch === '{' || ch === '(') depth++;
      else if (ch === '}' || ch === ')') depth--;
    }
  }
  return [...out];
}
const sorted = (xs: Iterable<string>): string[] => [...new Set(xs)].sort();
/** The `__native` object's Swift: NativeHostAPI.swift plus its extension file (bundle, crypto). */
const hostApiSwift = (): string =>
  // NativeHostAPI+Fps60.swift: the 60 fps members of `transfers` (addFps60(to: o)), when that Swift is in the tree.
  [`${NATIVE}/Core/NativeHostAPI.swift`, `${NATIVE}/Core/NativeHostAPI+Bundle.swift`, `${NATIVE}/Core/NativeHostAPI+Transfers.swift`, `${NATIVE}/Core/NativeHostAPI+Fps60.swift`]
    .filter((rel) => existsSync(path.join(root, rel)))
    .map(read)
    .join('\n');

describe('packed sources: where they are packed, read and found', () => {
  const bundledFn = braceBody(hostApiSwift(), hostApiSwift().indexOf('static func bundled('));
  const swiftEmbedded = sorted([...bundledFn.matchAll(/rel\.hasPrefix\("([\w-]+\/)"\)/g)].map((m) => m[1] as string));
  /** Prefixes the core reads packed files under (core.ts readBundled: host.bundle.read(`<prefix>${rel}`)). */
  const coreReads = sorted([...read('src/core/core.ts').matchAll(/readBundled: \(rel\) => host\.bundle\.read\(`([\w-]+\/)\$\{/g)].map((m) => m[1] as string));
  /** Swift bundled(): the embedded public/ root for those prefixes, public/core/ for everything else. */
  const resolve = (rel: string): string => (swiftEmbedded.some((p) => rel.startsWith(p)) ? rel : `core/${rel}`);

  it('Swift bundled() maps exactly the source folders the test harness maps', () => {
    expect(swiftEmbedded.length).toBeGreaterThan(0);
    expect(bundledFn).toMatch(/appendingPathComponent\("core"/);
    expect(swiftEmbedded).toEqual(sorted(EMBEDDED_ROOT_PREFIXES));
    const www = path.join('W');
    expect(bundledPath(www, 'manga-sources/index.json')).toBe(path.join(www, 'manga-sources', 'index.json'));
    expect(bundledPath(www, 'lib/x.js')).toBe(path.join(www, 'core', 'lib', 'x.js'));
    expect(bundledPath(www, '../x')).toBeNull();
  });

  it('every folder the core reads packed sources from is one Swift reads from the app file', () => {
    expect(coreReads).toEqual(['anime-sources/', 'manga-sources/', 'media-sources/']);
    for (const p of coreReads) expect(resolve(p)).toBe(p);
  });

  const packer = path.resolve(root, '..', 'tachinovel-private', 'pack_ipa.py');
  // The private packer lives next to the repo on Kasta's PC only (never on CI).
  it.skipIf(!existsSync(packer))('the PC packer puts every source folder where the core finds it', () => {
    const py = readFileSync(packer, 'utf8');
    const packed = sorted([...py.matchAll(/'Payload\/App\.app\/public\/([^']+\/)'/g)].map((m) => m[1] as string));
    expect(packed.length).toBeGreaterThan(0);
    for (const p of coreReads) expect(packed, `${p} is read from ${resolve(p)}`).toContain(resolve(p));
    // Anything else it packs is the copy under core/ that app builds up to 415 read (harmless extra).
    for (const p of packed) expect(coreReads.includes(p) || coreReads.some((c) => p === `core/${c}`), p).toBe(true);
  });
});

describe('AnimePlayer: Swift and player.ts agree', () => {
  const ts = read('src/ui/anime/player.ts');
  const swift = walk(path.join(root, NATIVE, 'Anime'), '.swift').map((f) => readFileSync(f, 'utf8')).join('\n');
  /** event -> payload keys the TS listener declares. */
  const tsEvents = new Map<string, string[]>();
  for (const m of ts.matchAll(/addListener\(event: '(\w+)', cb: \(([^)]*)\) => void\)/g)) {
    const keys = [...(m[2] ?? '').matchAll(/(\w+)\??:/g)].map((k) => k[1] as string).filter((k) => k !== 'e');
    tsEvents.set(m[1] as string, keys);
  }

  it('every emitted event is listened for, with the payload keys TS declares', () => {
    const emits = [...swift.matchAll(/emit\("(\w+)",\s*\[([^\]]*)\]\)/g)];
    expect(emits.length).toBeGreaterThan(5);
    expect(sorted(emits.map((m) => m[1] as string))).toEqual(sorted(tsEvents.keys()));
    for (const m of emits) {
      const keys = [...(m[2] ?? '').matchAll(/"(\w+)":/g)].map((k) => k[1] as string);
      for (const k of keys) expect(tsEvents.get(m[1] as string), `emit("${m[1]}") sends ${k}`).toContain(k);
    }
  });

  it('AnimeEpisodeConfig.parse reads every option NativeOpenOptions sends, and nothing else', () => {
    const models = read(`${NATIVE}/Anime/AnimePlayerModels.swift`);
    const at = models.indexOf('static func parse(_ o: JSObject)');
    const end = models.indexOf('private static func parseVariant', at);
    const parse = models.slice(at, end);
    const swiftKeys = sorted([...parse.matchAll(/\(o, "(\w+)"[,)]|o\["(\w+)"\]/g)].map((m) => (m[1] ?? m[2]) as string));
    expect(swiftKeys).toEqual(sorted(interfaceMembers(ts, 'NativeOpenOptions')));
    const variant = models.slice(models.indexOf('func parseVariant'), models.indexOf('func parseSkip'));
    const variantKeys = [...variant.matchAll(/\(v, "(\w+)"[,)]|v\["(\w+)"\]/g)].map((m) => (m[1] ?? m[2]) as string);
    const tsVariant = interfaceMembers(ts, 'NativeVariant');
    for (const k of variantKeys) expect(tsVariant, `variant.${k}`).toContain(k);
  });
});

describe('AnimeDownloads: Swift and downloads.ts agree', () => {
  const ts = read('src/ui/anime/downloads.ts');
  const swift = ['AnimeAssetDownloads.swift', 'AnimeDownloadsPlugin.swift', 'AnimeDownloadStore.swift'].map((f) => read(`${NATIVE}/Anime/${f}`)).join('\n');
  const tsEvents = new Map<string, string[]>();
  for (const m of ts.matchAll(/addListener\(event: '(\w+)', cb: \(e: \{([^}]*)\}\) => void\)/g)) {
    tsEvents.set(m[1] as string, [...(m[2] ?? '').matchAll(/(\w+)\??:/g)].map((k) => k[1] as string));
  }

  it('every event Swift sends is listened for, with exactly the payload keys TS declares', () => {
    const sends = [...swift.matchAll(/send\("(\w+)",\s*\[([^\]]*)\]\)/g)];
    expect(sends.length).toBeGreaterThanOrEqual(3);
    expect(sorted(sends.map((m) => m[1] as string))).toEqual(sorted(tsEvents.keys()));
    for (const m of sends) {
      const keys = [...(m[2] ?? '').matchAll(/"(\w+)":/g)].map((k) => k[1] as string);
      for (const k of keys) expect(tsEvents.get(m[1] as string), `send("${m[1]}") sends ${k}`).toContain(k);
    }
  });

  it('state() answers the statuses and keys the page reads', () => {
    const iface = braceBody(ts, ts.indexOf('export interface NativeDownloadState'));
    const statuses = /status: ([^;]*);/.exec(iface)?.[1] ?? '';
    const state = swift.slice(swift.indexOf('func state('), swift.indexOf('// MARK: AVAssetDownloadDelegate'));
    const sent = sorted([...state.matchAll(/"(running|paused|done|failed|missing)"/g)].map((m) => m[1] as string));
    expect(sent).toEqual(sorted([...statuses.matchAll(/'(\w+)'/g)].map((m) => m[1] as string)));
    for (const m of swift.matchAll(/return \["id": id, ([^\]]*)\]/g)) {
      for (const k of [...(m[1] ?? '').matchAll(/"(\w+)":/g)].map((x) => x[1] as string)) expect(iface, `state() key ${k}`).toMatch(new RegExp(`\\b${k}\\??:`));
    }
  });

  it('start() reads the plan the core makes (AnimeDownloadPlan) plus the Wi-Fi rule', () => {
    const plugin = read(`${NATIVE}/Anime/AnimeDownloadsPlugin.swift`);
    const start = plugin.slice(plugin.indexOf('@objc func start('), plugin.indexOf('@objc func pause('));
    // The id is read by the plugin's downloadId(call) helper (getString("id")).
    const helper = start.includes('downloadId(call)') ? [...plugin.matchAll(/getString\("(\w+)"\)/g)].map((m) => m[1] as string) : [];
    const keys = sorted([...[...start.matchAll(/\(o, "(\w+)"[,)]|o\["(\w+)"\]/g)].map((m) => (m[1] ?? m[2]) as string), ...helper]);
    const plan = interfaceMembers(read('src/core/anime/contract.ts'), 'AnimeDownloadPlan');
    expect(keys).toEqual(sorted([...plan, 'cellular']));
    const startArgs = /start\(opts: \{([^}]*)\}\)/.exec(ts)?.[1] ?? '';
    expect(sorted([...startArgs.matchAll(/(\w+)\??:/g)].map((m) => m[1] as string))).toEqual(keys);
  });

  it('a saved episode is opened by the player only from its own folder, and the background session is routed', () => {
    expect(read(`${NATIVE}/Anime/AnimePlayerModels.swift`)).toMatch(/AnimeJS\.https\(raw\) \?\? AnimeDownloadStore\.localURL\(raw\)/);
    expect(read(`${NATIVE}/Shell/GalleryDownloadJob.swift`)).toMatch(/case AnimeAssetDownloads\.sessionId:/); // GalleryBackgroundEvents
    expect(read(`${NATIVE}/Shell/MainViewController.swift`)).toContain('registerPluginInstance(AnimeDownloadsPlugin())');
    expect(swift).toContain('values.isExcludedFromBackup = true');
  });
});

describe('Capacitor plugins: Swift methods = TS interface methods', () => {
  const plugins: { name: string; methods: string[] }[] = [];
  for (const f of swiftFiles) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/jsName = "(\w+)"/g)) {
      const list = /pluginMethods:\s*\[CAPPluginMethod\]\s*=\s*\[([\s\S]*?)\n\s*\]/.exec(src.slice(m.index))?.[1] ?? '';
      plugins.push({ name: m[1] as string, methods: [...list.matchAll(/CAPPluginMethod\(name: "(\w+)"/g)].map((x) => x[1] as string) });
    }
  }

  it('finds the plugins', () => {
    expect(sorted(plugins.map((p) => p.name))).toEqual(expect.arrayContaining(['AnimeDownloads', 'AnimePlayer', 'DiagFolder', 'ExpressiveVoice', 'Narration', 'Store', 'TachiNative']));
  });

  for (const name of ['AnimePlayer', 'AnimeDownloads', 'TachiNative', 'Narration', 'ExpressiveVoice', 'Store', 'DiagFolder', 'Core']) {
    it(`${name}`, () => {
      const p = plugins.find((x) => x.name === name);
      expect(p, `Swift plugin ${name}`).toBeTruthy();
      const reg = new RegExp(`registerPlugin<([^>]+)>\\('${name}'\\)`);
      const file = tsFiles.find((f) => reg.test(readFileSync(f, 'utf8')));
      expect(file, `registerPlugin('${name}')`).toBeTruthy();
      const src = readFileSync(file as string, 'utf8');
      const types = (reg.exec(src)?.[1] ?? '').split('&').map((t) => t.trim());
      const tsMethods = types.flatMap((t) => interfaceMembers(src, t)).filter((x) => x !== 'addListener' && x !== 'removeAllListeners');
      expect(sorted(tsMethods)).toEqual(sorted(p?.methods ?? []));
    });
  }
});

describe('CoreHost.request names exist in the core', () => {
  it('every name the Swift asks for has a handler', () => {
    const names = sorted(swiftFiles.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/CoreHost\.shared\.request\("([\w.]+)"/g)].map((m) => m[1] as string)));
    expect(names.length).toBeGreaterThan(5);
    const tables = [read('src/core/core.ts'), read('vendor/v1/src/script/services/handlers.ts')].join('\n');
    const handlers = new Set([...tables.matchAll(/^\s+'([\w.]+)':\s*(?:async\s*)?\(/gm)].map((m) => m[1] as string));
    for (const n of names) expect(handlers, n).toContain(n);
  });
});

describe('the native host object: NativeHostAPI.swift vs the Node mock', () => {
  const swift = hostApiSwift();
  const make = braceBody(swift, swift.indexOf('func makeObject('));
  const groups = new Map<string, string>(); // key -> builder function
  const rootKeys: string[] = [];
  for (const m of make.matchAll(/set\(obj, "(\w+)", (?:(\w+)\(in: ctx\))?/g)) {
    rootKeys.push(m[1] as string);
    if (m[2]) groups.set(m[1] as string, m[2]);
  }
  /**
   * set(o, "…") keys of a builder function (it ends at the first `}` back at its own 4-space indent), including the
   * helpers it fills the same object with (`addFileContents(to: o)`).
   */
  const groupKeys = (fn: string, signature = 'in ctx: JSContext'): string[] => {
    const at = swift.search(new RegExp(`func ${fn}\\(${signature}`));
    if (at < 0) throw new Error(`func ${fn} not found`);
    const body = swift.slice(at, swift.indexOf('\n    }\n', at));
    const helpers = [...body.matchAll(/^\s+(\w+)\(to: o\)/gm)].map((m) => m[1] as string);
    return [...[...body.matchAll(/set\(o, "(\w+)"/g)].map((m) => m[1] as string), ...helpers.flatMap((h) => groupKeys(h, 'to o: JSVal'))];
  };
  /** Members the contract (native-api.ts) marks optional: older app builds leave them out, so the mock may too. */
  const api = read('src/core/native-api.ts');
  const optional = new Set([...api.matchAll(/^\s+(?:readonly\s+)?(\w+)\?\s*[(:]/gm)].map((m) => m[1] as string));

  it('has the same keys at every level (the mock may leave out optional ones)', () => {
    expect(rootKeys.length).toBeGreaterThan(8);
    const www = mkdtempSync(path.join(tmpdir(), 'tn2-host-keys-'));
    try {
      mkdirSync(path.join(www, 'core'));
      writeFileSync(path.join(www, 'core', 'core.js'), '/* nothing: only the host object is looked at */');
      const core = startCoreInVm({ wwwDir: www, routes: {}, ...mockTransfers() });
      const host = (core.context as { __native?: Record<string, unknown> }).__native as Record<string, unknown>;
      const compare = (label: string, swiftKeys: string[], mockKeys: string[]): void => {
        for (const k of mockKeys) expect(swiftKeys, `${label}.${k} is in the mock but not in Swift`).toContain(k);
        for (const k of swiftKeys) if (!mockKeys.includes(k)) expect(optional.has(k), `${label}.${k} is in Swift but not in the mock`).toBe(true);
      };
      compare('__native', rootKeys, Object.keys(host));
      for (const [key, fn] of groups) compare(key, groupKeys(fn), Object.keys(host[key] as Record<string, unknown>));
      core.dispose();
    } finally {
      rmSync(www, { recursive: true, force: true });
    }
  });
});

describe('downloaded videos can be sharpened (tnfile:// CORS)', () => {
  it('the tnfile handler sends Access-Control-Allow-Origin on every answer, ranges included', () => {
    const swift = read(`${NATIVE}/Shell/GalleryLocalFiles.swift`);
    expect(swift).toMatch(/corsHeaders = \[\s*"Access-Control-Allow-Origin": "\*"/);
    // The one headers dictionary every answer (200, 206, 416) is built from includes them.
    const readFn = swift.slice(swift.indexOf('private static func read('));
    expect(readFn).toMatch(/var headers = \[[^\n]*\]\.merging\(corsHeaders\)/);
    expect(readFn).toMatch(/status = 206/);
  });

  it('the page loads tnfile videos with crossOrigin="anonymous" (set before src), and only those', () => {
    const ui = read('src/ui/media/media-ui.ts');
    const fn = braceBody(ui, ui.indexOf('function corsForLocal('));
    expect(fn).toMatch(/url\.startsWith\('tnfile:'\)\)\s*v\.crossOrigin = 'anonymous'/);
    expect(fn).not.toMatch(/tnvid/);
    const set = ui.indexOf('corsForLocal(v, playUrl);');
    expect(set).toBeGreaterThan(0);
    expect(ui.indexOf('v.src = playUrl;', set)).toBeGreaterThan(set);
    expect(ui).toMatch(/vv\.crossOrigin === 'anonymous'/); // the sharpener's own check
    expect(ui).toMatch(/src: `tnfile:\/\/d\//); // downloads play from tnfile://
  });
});
