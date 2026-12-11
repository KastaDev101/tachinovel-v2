/**
 * Live Reload (`npm run dev:phone`) builds in a fresh child process and watches tools/ too, so a change to
 * tools/build.ts, ui-chunk.ts, v1*.ts… reaches the phone without restarting the server (2026-12-11: a new lazy chunk,
 * ui-ero-home.js, was missing until a manual restart). tools/live-reload/child-build.ts.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CHILD_BUILD_SCRIPT, childBuildArgs, runChildBuild, watchVerdict } from '../tools/live-reload/child-build.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'tn-child-build-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const script = (name: string, body: string): string => {
  const file = path.join(tmp, name);
  writeFileSync(file, body);
  return file;
};

describe('Live Reload: what a file change does', () => {
  it('rebuilds on the build tools under tools/ (both slash styles)', () => {
    for (const f of ['build.ts', 'ui-chunk.ts', 'v1.ts', 'v1-design.ts', 'third-party.ts', 'live-reload/child-build.ts', 'sub\\thing.mjs', 'data.json']) {
      expect(watchVerdict('tools', f), f).toBe('rebuild');
    }
  });

  it("asks for a restart (no rebuild) when the server's own code changes", () => {
    for (const f of ['dev-phone.ts', 'live-reload/server.ts', 'live-reload\\server.ts', 'live-reload/firewall.ts', 'live-reload/qr.ts']) {
      expect(watchVerdict('tools', f), f).toBe('restart');
    }
  });

  it('ignores dotfiles, node_modules and non-code files in tools/', () => {
    for (const f of ['.DS_Store', 'live-reload/.tmp.ts', 'node_modules/x/index.js', 'notes.txt', 'build.ts~']) expect(watchVerdict('tools', f), f).toBeNull();
  });

  it('src/ and vendor/ rebuild on anything but dotfiles and node_modules, as before', () => {
    expect(watchVerdict('src', 'ui/media/ero-home.tsx')).toBe('rebuild');
    expect(watchVerdict('vendor', 'v1\\src\\ui\\app.tsx')).toBe('rebuild');
    expect(watchVerdict('src', '.git/x')).toBeNull();
    expect(watchVerdict('vendor', 'v1/node_modules/a.js')).toBeNull();
  });

  it('an unnamed change (fs.watch gave no file) rebuilds', () => {
    expect(watchVerdict('src', null)).toBe('rebuild');
    expect(watchVerdict('tools', null)).toBe('rebuild');
  });

  it('the repo root only rebuilds for the root-level build inputs', () => {
    expect(watchVerdict('.', 'THIRD_PARTY_NOTICES.md')).toBe('rebuild');
    for (const f of ['README.md', 'package-lock.json', '.cache', 'www', null]) expect(watchVerdict('.', f), String(f)).toBeNull();
  });
});

describe('Live Reload: one build per child process', () => {
  it('passes flavor, output folder and the session stamp to the child script', () => {
    expect(childBuildArgs({ outDir: 'C:/x/www', infoFile: 'C:/x/info.json' })).toEqual([CHILD_BUILD_SCRIPT, '--flavor=personal', '--out=C:/x/www', '--info=C:/x/info.json']);
  });

  it('a child that exits 0 is a good build; it ran with the given arguments', async () => {
    const seen = path.join(tmp, 'seen.json');
    const ok = script('ok.mjs', `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(seen)}, JSON.stringify(process.argv.slice(2)));`);
    const r = await runChildBuild({ outDir: path.join(tmp, 'www'), infoFile: path.join(tmp, 'info.json'), script: ok });
    expect(r).toEqual({ ok: true });
    expect(JSON.parse(readFileSync(seen, 'utf8'))).toEqual(['--flavor=personal', `--out=${path.join(tmp, 'www')}`, `--info=${path.join(tmp, 'info.json')}`]);
  });

  it('a failing child returns its error text instead of throwing', async () => {
    const bad = script('bad.mjs', `console.error('ui-chunk.ts: Unexpected token'); process.exit(1);`);
    const r = await runChildBuild({ outDir: tmp, infoFile: tmp, script: bad });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('Unexpected token');
  });

  it('a child that hangs is stopped after the timeout', async () => {
    const hang = script('hang.mjs', `setInterval(() => {}, 1000);`);
    const r = await runChildBuild({ outDir: tmp, infoFile: tmp, script: hang, timeoutMs: 300 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/longer than/);
  });

  it('the real child script refuses to build without the session stamp', async () => {
    const r = await runChildBuild({ outDir: path.join(tmp, 'never'), infoFile: '', script: CHILD_BUILD_SCRIPT });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('--info=');
  });

  it('dev:phone never builds in its own process (that is what kept stale tools code) and watches tools/', () => {
    const src = readFileSync('tools/dev-phone.ts', 'utf8');
    expect(src).not.toMatch(/\bbuildAll\b/);
    expect(src).toContain('runChildBuild(');
    expect(src).toMatch(/\['src', 'vendor', 'tools'\]/);
  });
});
