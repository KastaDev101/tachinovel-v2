// Core hot-path bench on a no-JIT engine (demo data only). Bundles tools/bench/core-hot.ts (Node's TypeScript
// stripping needs WebAssembly, which --jitless turns off) and runs it under `node --jitless` (≈ the app's
// JavaScriptCore core, no JIT) and, for comparison, plain node.
//
//   node tools/bench-core.ts [--out=<file.json>] [--jit] [--base=<git rev>]      (npm run bench:core)
// --base=HEAD: the src/ files as they are at that commit (the "before" column), the bench itself as it is now.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';
import { v1AliasPlugin } from './v1.ts';

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const outArg = args.find((a) => a.startsWith('--out='))?.slice(6);
const base = args.find((a) => a.startsWith('--base='))?.slice(7);
const script = path.join(root, '.cache', 'bench', base ? 'core-hot-base.mjs' : 'core-hot.mjs');
const git = (...a: string[]): string => execFileSync('git', a, { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 64 << 20 });
const changed = new Set(base ? git('diff', '--name-only', base, '--', 'src').split('\n').filter(Boolean) : []);
const baseFiles: esbuild.Plugin = {
  name: 'base-files',
  setup(b) {
    b.onLoad({ filter: /[\\/]src[\\/].*\.ts$/ }, (a) => {
      const rel = path.relative(root, a.path).split(path.sep).join('/');
      return changed.has(rel) ? { contents: git('show', `${base}:${rel}`), loader: 'ts' } : undefined;
    });
  },
};
mkdirSync(path.dirname(script), { recursive: true });
await esbuild.build({ entryPoints: [path.join(root, 'tools', 'bench', 'core-hot.ts')], bundle: true, platform: 'node', format: 'esm', target: 'node24', outfile: script, logLevel: 'error', plugins: [v1AliasPlugin(), ...(base ? [baseFiles] : [])] });

const modes = args.includes('--jit') ? ['--jitless', ''] : ['--jitless'];
const results: Record<string, unknown> = {};
for (const mode of modes) {
  const r = spawnSync(process.execPath, [...(mode ? [mode] : []), script], { encoding: 'utf8', windowsHide: true, timeout: 600_000 });
  const line = r.stdout.split('\n').find((l) => l.startsWith('{'));
  if (!line) {
    console.error(r.stderr.slice(0, 2000));
    process.exit(1);
  }
  const parsed = JSON.parse(line) as { cases: Record<string, { ms: number; runs: number; note?: string }> };
  results[mode || 'jit'] = parsed.cases;
  console.log(`\n${mode || 'jit'}`);
  for (const [name, c] of Object.entries(parsed.cases)) console.log(`  ${name.padEnd(36)} ${String(c.ms).padStart(9)} ms  (median of ${c.runs})${c.note ? `  ${c.note}` : ''}`);
}
if (outArg) {
  mkdirSync(path.dirname(path.resolve(root, outArg)), { recursive: true });
  writeFileSync(path.resolve(root, outArg), JSON.stringify(results, null, 1));
}
