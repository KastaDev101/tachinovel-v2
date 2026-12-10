/**
 * WebAssembly feasibility probe (manhwa plan §5): can this JavaScriptCore run WASM without JIT? The same 170-byte module
 * is embedded in ios/App/App/Native/Manga/WasmProbe.swift (a fresh JSContext made like the core's); a test keeps the
 * two byte lists equal. The module (hand-assembled, validated in tests/manga-wasm-probe.test.ts):
 *   add(a, b) = a + b
 *   spin(n): acc = 0; for i = n..1: acc = (acc * 31 + i) ^ (acc >>> 3)   (an interpreter-speed loop, checked in JS)
 *   grow(pages) = memory.grow, pages() = memory.size, touch(addr) stores addr at addr and loads it back
 *   memory: 1 page, max 512 (32 MB)
 * No network, no files: core.ts's diagnostics.wasmProbe saves the report to logs/wasm-probe.json.
 */
import type { WasmProbeReport, WasmProbeResult } from './contract.ts';

// prettier-ignore
export const PROBE_WASM: readonly number[] = [
  0, 97, 115, 109, 1, 0, 0, 0, 1, 16, 3, 96, 2, 127, 127, 1, 127, 96, 1, 127, 1, 127, 96, 0, 1, 127, 3, 6, 5, 0, 1, 1, 2, 1,
  5, 5, 1, 1, 1, 128, 4, 7, 46, 6, 3, 97, 100, 100, 0, 0, 4, 115, 112, 105, 110, 0, 1, 4, 103, 114, 111, 119, 0, 2, 5, 112,
  97, 103, 101, 115, 0, 3, 5, 116, 111, 117, 99, 104, 0, 4, 6, 109, 101, 109, 111, 114, 121, 2, 0, 10, 79, 5, 7, 0, 32, 0,
  32, 1, 106, 11, 42, 1, 1, 127, 2, 64, 3, 64, 32, 0, 69, 13, 1, 32, 1, 65, 31, 108, 32, 0, 106, 32, 1, 65, 3, 118, 115, 33,
  1, 32, 0, 65, 1, 107, 33, 0, 12, 0, 11, 11, 32, 1, 11, 6, 0, 32, 0, 64, 0, 11, 4, 0, 63, 0, 11, 14, 0, 32, 0, 32, 0, 54,
  2, 0, 32, 0, 40, 2, 0, 11,
];

/** The subset of the WebAssembly namespace the probe and the Aidoku host use (ES2023 lib has no WASM types). */
export interface WasmApi {
  validate(bytes: Uint8Array): boolean;
  Module: {
    new (bytes: Uint8Array): object;
    imports(mod: object): { module: string; name: string; kind: string }[];
    exports(mod: object): { name: string; kind: string }[];
  };
  Instance: new (mod: object, imports: Record<string, Record<string, unknown>>) => { exports: Record<string, unknown> };
  Memory: new (desc: { initial: number }) => { buffer: ArrayBuffer };
  instantiate(bytes: Uint8Array, imports?: Record<string, Record<string, unknown>>): Promise<{ instance: { exports: Record<string, unknown> } }>;
}

export function wasmApi(): WasmApi | null {
  const w = (globalThis as { WebAssembly?: unknown }).WebAssembly;
  return w && typeof w === 'object' ? (w as WasmApi) : null;
}

/** The spin loop in JS (the probe's correctness check). */
export function spinReference(n: number): number {
  let acc = 0;
  for (let i = n; i > 0; i--) acc = (Math.imul(acc, 31) + i) ^ (acc >>> 3);
  return acc | 0;
}

const describe = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err));

/**
 * Runs the probe synchronously in this context. `now` is a millisecond clock. The spin runs 1M iterations, then more
 * until a run takes at least 50 ms (at most 64M), so the per-million figure is not clock noise.
 */
export function runWasmProbe(context: WasmProbeResult['context'], now: () => number): WasmProbeResult {
  const api = wasmApi();
  const out: WasmProbeResult = { context, supported: false, hasGlobal: api !== null, asyncInstantiate: 'not-run' };
  if (!api) return { ...out, error: 'WebAssembly is not defined in this context' };
  try {
    const bytes = new Uint8Array(PROBE_WASM);
    out.validate = api.validate(bytes);
    const t0 = now();
    const mod = new api.Module(bytes);
    const inst = new api.Instance(mod, {});
    out.compileMs = now() - t0;
    const x = inst.exports as { add: (a: number, b: number) => number; spin: (n: number) => number; grow: (p: number) => number; pages: () => number; touch: (a: number) => number };
    out.addOk = x.add(2, 40) === 42;
    out.spinOk = x.spin(1000) === spinReference(1000);
    let n = 1_000_000;
    let ms = 0;
    for (;;) {
      const s = now();
      x.spin(n);
      ms = now() - s;
      if (ms >= 50 || n >= 64_000_000) break;
      n *= 4;
    }
    out.iterations = n;
    out.msPer1M = Math.round((ms / (n / 1_000_000)) * 1000) / 1000;
    const startPages = x.pages();
    let touchOk = true;
    for (let i = 0; i < 15; i++) {
      if (x.grow(16) < 0) {
        touchOk = false;
        break;
      }
      const last = x.pages() * 65536 - 8;
      if (x.touch(last) !== last) touchOk = false;
    }
    out.memory = { startPages, endPages: x.pages(), touchOk };
    out.supported = out.validate && out.addOk && out.spinOk && touchOk;
  } catch (err) {
    out.error = describe(err);
  }
  return out;
}

/** Also checks the promise API (instantiate), which a JSC build can reject even when the sync API works. */
export async function runWasmProbeAsync(context: WasmProbeResult['context'], now: () => number): Promise<WasmProbeResult> {
  const r = runWasmProbe(context, now);
  const api = wasmApi();
  if (!api) return r;
  try {
    const { instance } = await api.instantiate(new Uint8Array(PROBE_WASM));
    r.asyncInstantiate = (instance.exports.add as (a: number, b: number) => number)(1, 2) === 3 ? 'ok' : 'failed';
  } catch (err) {
    r.asyncInstantiate = 'failed';
    r.error = r.error ?? `instantiate: ${describe(err)}`;
  }
  return r;
}

export const PROBE_FILE = 'logs/wasm-probe.json';

export interface ProbeReportDeps {
  now(): number;
  /** The native fresh-context probe (NativeHostAPI wasmProbe); undefined on app builds without it. */
  native?: (cb: (error: string | null, json: string | null) => void) => void;
  write(path: string, text: string): Promise<void>;
  mkdirp(dir: string): void;
  log(this: void, level: 'info' | 'warn', message: string): void;
}

/** diagnostics.wasmProbe: core context + fresh context, saved to logs/wasm-probe.json and logged in one line. */
export async function wasmProbeReport(d: ProbeReportDeps): Promise<WasmProbeReport> {
  const core = await runWasmProbeAsync('core', () => d.now());
  let fresh: WasmProbeResult | null = null;
  let freshError: string | undefined;
  if (!d.native) freshError = 'This app build has no fresh-context probe';
  else {
    const native = d.native;
    try {
      const json = await new Promise<string>((resolve, reject) => native((e, r) => (e !== null || r === null ? reject(new Error(e ?? 'no result')) : resolve(r))));
      fresh = JSON.parse(json) as WasmProbeResult;
    } catch (err) {
      freshError = describe(err);
    }
  }
  const report: WasmProbeReport = { at: new Date(d.now()).toISOString(), core, fresh, ...(freshError ? { freshError } : {}), file: PROBE_FILE };
  d.mkdirp('logs');
  await d.write(PROBE_FILE, JSON.stringify(report, null, 2));
  d.log(core.supported ? 'info' : 'warn', `WASM probe: ${probeLine(report)}`);
  return report;
}

/** One line for the Developer screen and the log. */
export function probeLine(r: WasmProbeReport): string {
  const one = (x: WasmProbeResult | null, label: string, why?: string): string => {
    if (!x) return `${label}: not run${why ? ` (${why})` : ''}`;
    if (!x.supported) return `${label}: no (${x.error ?? (x.hasGlobal ? 'checks failed' : 'no WebAssembly')})`;
    return `${label}: works, ${x.msPer1M ?? '?'} ms per 1M loops`;
  };
  return `${one(r.core, 'Core')} · ${one(r.fresh, 'Fresh context', r.freshError)}`;
}
