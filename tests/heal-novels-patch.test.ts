/**
 * Self-healing, Web Novels: v1's update check reports each library novel its source answers "not found" for
 * (tools/v1-heal.ts patches vendor/v1's NovelService at build time; the core turns it into a gone-series signal). This
 * bundles the REAL v1 service with the same patch plugin the core build uses and drives its update check with stub
 * services (no network, no site): only not-found reaches the hook, a source that is down does not.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seriesGoneError } from '../src/core/heal/store.ts';
import { healCorePatches } from '../tools/v1-heal.ts';
import { v1PatchPlugin, v1Src } from '../tools/v1.ts';

interface Service {
  onSeriesGone?: (key: string, err: unknown) => void;
  refreshLibraryNovel: (key: string) => Promise<{ newChapters: unknown[] }>;
  checkUpdates(keys?: string[]): Promise<{ newChapters: number; failed: number }>;
}
type Ctor = new (ctx: unknown, deps: unknown) => Service;
interface Errors {
  SourceError: new (code: string, message: string, reason?: string) => Error;
}

let dir = '';
let NovelService: Ctor;
let errors: Errors;

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'tn-heal-novels-'));
  const out = path.join(dir, 'novels.mjs');
  const entry = path.join(v1Src(), 'script/services/novels.ts').replace(/\\/g, '/');
  const errs = path.join(v1Src(), 'shared/contracts/plugin-host.ts').replace(/\\/g, '/');
  await esbuild.build({
    stdin: { contents: `export { NovelService } from '${entry}';\nexport { SourceError } from '${errs}';`, resolveDir: v1Src(), loader: 'ts' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: out,
    logLevel: 'silent',
    plugins: [v1PatchPlugin(healCorePatches())],
  });
  writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  const mod = (await import(pathToFileURL(out).href)) as { NovelService: Ctor } & Errors;
  NovelService = mod.NovelService;
  errors = mod;
}, 60_000);

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function service(): Service {
  const files = new Map<string, string>();
  const local = {
    root: '/mem',
    isSynced: false,
    readText: (p: string) => Promise.resolve(files.get(p) ?? null),
    writeText: (p: string, t: string) => Promise.resolve(void files.set(p, t)),
    exists: (p: string) => files.has(p),
    remove: (p: string) => void files.delete(p),
    move: (a: string, b: string) => {
      files.set(b, files.get(a) ?? '');
      files.delete(a);
    },
    list: () => [],
    size: () => 0,
    modifiedAt: () => 0,
    mkdirp: () => undefined,
    absolute: (p: string) => `/mem/${p}`,
  };
  const entries = ['demo-a:/n/gone', 'demo-a:/n/fine', 'demo-b:/n/down'].map((key) => ({ key, name: key }));
  const ctx = { platform: { local, synced: local, log: () => undefined, now: () => Date.now() }, env: { sleep: () => Promise.resolve(), now: () => Date.now(), log: () => undefined }, events: { emit: () => undefined }, timing: { indexWriteMs: 0 }, settings: () => ({}) };
  const library = { all: () => entries, has: (k: string) => entries.some((e) => e.key === k), get: (k: string) => entries.find((e) => e.key === k), notifyChanged: () => undefined };
  const sources = { updateCheckPaused: () => false, recordUpdateCheck: () => undefined };
  return new NovelService(ctx, { sources, store: {}, library, progress: {}, updates: {}, covers: {}, downloads: {} });
}

describe('Web Novels update check reports novels gone from their source (v1 patch)', () => {
  it('every patch matches the vendored v1 file exactly once', () => {
    const text = readFileSync(path.join(v1Src(), 'script/services/novels.ts'), 'utf8').replace(/\r\n/g, '\n');
    for (const p of healCorePatches()) expect(text.match(new RegExp(p.find.source, 'g'))?.length, p.why).toBe(1);
  });

  it('a not-found novel reaches onSeriesGone (and counts as a gone series); a source that is down does not', async () => {
    const s = service();
    s.refreshLibraryNovel = (key) =>
      key.endsWith('/gone')
        ? Promise.reject(new errors.SourceError('NOT_FOUND', 'demo-a: novel not found: /n/gone (HTTP 404)', 'not-found'))
        : key.endsWith('/down')
          ? Promise.reject(new errors.SourceError('NETWORK', 'The site isn’t answering'))
          : Promise.resolve({ newChapters: [] });
    const gone: { key: string; err: unknown }[] = [];
    s.onSeriesGone = (key, err) => gone.push({ key, err });
    const r = await s.checkUpdates();
    expect(r.failed).toBe(2);
    expect(gone.map((g) => g.key)).toEqual(['demo-a:/n/gone']);
    expect(seriesGoneError({ code: (gone[0]?.err as { code?: string }).code, reason: 'not-found', message: 'novel not found' })).toBe(true);
  });
});
