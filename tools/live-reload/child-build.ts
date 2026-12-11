/**
 * Live Reload's builds run in a short-lived child process (tools/dev-phone.ts calls `runChildBuild`), so every rebuild
 * loads the CURRENT tools/build.ts, tools/ui-chunk.ts, tools/v1*.ts… A long-running dev:phone server that had imported
 * them once kept building with stale tools code (2026-12-11: a new lazy chunk, ui-ero-home.js, never appeared until a
 * manual restart). The server process, port, pairing code and phone connection stay up; only the build is fresh.
 *
 *   node tools/live-reload/child-build.ts --flavor=personal --out=<dir> --info=<build-info.json>
 *
 * `--info`: the session's fixed BuildInfo (one stamp per dev:phone session, so core.js only changes when core code
 * does). Exit 0 = the build is in <dir>; anything else = failed, the reason on stderr.
 *
 * Also here: `watchVerdict`, which file changes rebuild (src/, vendor/, tools/, THIRD_PARTY_NOTICES.md) and which only
 * need the server itself restarted (dev-phone.ts and its live-reload server code).
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { BuildInfo } from '../build.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
export const CHILD_BUILD_SCRIPT = path.join(import.meta.dirname, 'child-build.ts');

export type WatchedDir = 'src' | 'vendor' | 'tools' | '.';
export type WatchVerdict = 'rebuild' | 'restart' | null;

/** Server-process code under tools/: a change there can't be picked up by a rebuild, only by restarting dev:phone. */
const SERVER_FILES = new Set(['dev-phone.ts', 'live-reload/server.ts', 'live-reload/firewall.ts', 'live-reload/qr.ts']);
/** Root-level files the build reads (watched non-recursively). */
const ROOT_INPUTS = new Set(['THIRD_PARTY_NOTICES.md']);
const CODE = /\.(ts|tsx|mts|cts|js|mjs|cjs|json|css|html)$/i;

/**
 * What a change reported by fs.watch on `dir` (relative to the repo root) means. `file` is relative to `dir`, as
 * fs.watch reports it (either slash; null when the OS doesn't say, which rebuilds to be safe).
 */
export function watchVerdict(dir: WatchedDir, file: string | null): WatchVerdict {
  const rel = file === null ? null : file.replace(/\\/g, '/');
  if (rel !== null && /(^|\/)(\.|node_modules(\/|$))/.test(rel)) return null;
  if (dir === '.') return rel !== null && ROOT_INPUTS.has(rel) ? 'rebuild' : null;
  if (dir !== 'tools' || rel === null) return 'rebuild';
  if (SERVER_FILES.has(rel)) return 'restart';
  return CODE.test(rel) ? 'rebuild' : null;
}

export interface ChildBuildOptions {
  outDir: string;
  /** JSON file holding the session's BuildInfo. */
  infoFile: string;
  flavor?: 'personal' | 'store';
  /** Overrides for tests. */
  script?: string;
  timeoutMs?: number;
}

export type ChildBuildResult = { ok: true } | { ok: false; error: string };

export function childBuildArgs(o: ChildBuildOptions): string[] {
  return [o.script ?? CHILD_BUILD_SCRIPT, `--flavor=${o.flavor ?? 'personal'}`, `--out=${o.outDir}`, `--info=${o.infoFile}`];
}

/** Runs one build in a fresh, hidden node process. Never rejects: a failure comes back as `{ ok: false, error }`. */
export function runChildBuild(o: ChildBuildOptions): Promise<ChildBuildResult> {
  return new Promise((resolve) => {
    let output = '';
    let settled = false;
    const done = (r: ChildBuildResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const child = spawn(process.execPath, childBuildArgs(o), { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const keep = (chunk: Buffer): void => {
      output += chunk.toString('utf8');
      if (output.length > 64_000) output = output.slice(-64_000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timeoutMs = o.timeoutMs ?? 5 * 60_000;
    const timer = setTimeout(() => {
      child.kill();
      done({ ok: false, error: `the build took longer than ${Math.round(timeoutMs / 1000)} s and was stopped\n${output.trim()}`.trim() });
    }, timeoutMs);
    child.on('error', (err) => done({ ok: false, error: `couldn't start the build process: ${err.message}` }));
    child.on('close', (code, signal) => {
      if (code === 0) done({ ok: true });
      else done({ ok: false, error: output.trim() || `the build process exited with ${code ?? signal ?? 'no code'}` });
    });
  });
}

if (import.meta.main) {
  try {
    const argv = process.argv.slice(2);
    const infoFile = argv.find((a) => a.startsWith('--info='))?.slice('--info='.length);
    if (!infoFile) throw new Error('child-build: --info=<build-info.json> is required');
    // Imported here, in the child, so this process always loads the current tools code.
    const { buildAll, parseArgs } = await import('../build.ts');
    const info = JSON.parse(readFileSync(infoFile, 'utf8')) as BuildInfo;
    await buildAll(parseArgs(argv.filter((a) => !a.startsWith('--info='))), info);
    process.exit(0);
  } catch (err) {
    console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
    process.exit(1);
  }
}
