// The core's boot work, timed (tools/perf-ui.ts runs this under `node --jitless`, close to the app's JavaScriptCore,
// which has no JIT, and plain `node` for comparison). On a copy of a seeded store (demo data only):
//   1. evaluate core.js (parse + top-level code, what CoreHost does at launch);
//   2. the calls the UI made during a cold launch, in order (recorded by perf-ui.ts), each timed;
//   3. app.boot again (warm: what a second launch of the UI against a running core costs).
// Prints one JSON line.
//
//   node --jitless tools/perf-core.ts --www=<build dir> --store=<seeded store dir> --calls=<boot-calls.json>
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { startCoreInVm } from '../tests/helpers/native-mock.ts';
import { createFakeWeb } from '../tests/crawler/fake-web.ts';

const args = process.argv.slice(2);
const arg = (name: string): string => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? '';
const www = arg('www');
const store = arg('store');
const calls = JSON.parse(readFileSync(arg('calls'), 'utf8')) as { method: string; json: string | null }[];

const dir = mkdtempSync(path.join(tmpdir(), 'tn2-perf-core-'));
for (const name of readdirSync(store)) cpSync(path.join(store, name), path.join(dir, name), { recursive: true });
const web = createFakeWeb(7);
const core = startCoreInVm({ wwwDir: www, dataDir: dir, deferEvaluate: true, router: (req) => web.route(req) });

const round = (n: number): number => Math.round(n * 10) / 10;
const t0 = performance.now();
core.evaluate();
const evaluateMs = performance.now() - t0;

const timed: { method: string; ms: number; bytes: number }[] = [];
for (const c of calls) {
  if (!c.json) continue;
  const t = performance.now();
  const res = await core.callJson(c.json);
  timed.push({ method: c.method, ms: round(performance.now() - t), bytes: res.length });
}
const t1 = performance.now();
const again = await core.callJson(JSON.stringify({ kind: 'req', id: 999_001, method: 'app.boot', args: null }));
const bootWarm = performance.now() - t1;

const first = timed.find((c) => c.method === 'app.boot');
console.log(
  JSON.stringify({
    jitless: process.execArgv.includes('--jitless'),
    coreJsKB: round(readFileSync(path.join(www, 'core', 'core.js')).length / 1024),
    evaluateMs: round(evaluateMs),
    appBootFirstMs: first?.ms ?? null,
    appBootWarmMs: round(bootWarm),
    appBootBytes: again.length,
    bootCallsMs: round(timed.reduce((a, c) => a + c.ms, 0)),
    calls: timed,
  }),
);
core.dispose();
rmSync(dir, { recursive: true, force: true });
process.exit(0);
