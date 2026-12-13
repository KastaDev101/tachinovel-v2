/**
 * `npm run bench:reels`: the ERO players' bench (2026-12-12). Runs tests/shell/reels.shell.ts (PC shell, demo
 * galleries only, 393×852) with its pictures on, then prints the numbers: taps to start a video, time to its first
 * frame, how far anything moved (px), swipe end → next reel playing (ms; negative = playing before the swipe ended),
 * elements alive in the feed, the app's own script time per swipe. Pictures go to docs/design/reels/, the numbers to
 * .cache/bench-reels.json; docs/perf/2026-12-12/REELS.md explains them.
 * Note: this PC paints without a GPU (~200 ms a frame on a playing reel), so frame gaps are not measured: the app's own
 * script time is (no callback may hold a frame).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const json = path.join(root, '.cache', 'bench-reels.json');
const shots = path.join(root, 'docs', 'design', 'reels');
const run = spawnSync(process.execPath, [path.join(root, 'node_modules', 'vitest', 'vitest.mjs'), 'run', '--config', 'vitest.shell.config.ts', 'tests/shell/reels.shell.ts'], {
  cwd: root,
  env: { ...process.env, REELS_SHOTS: shots, REELS_OUT: json },
  stdio: 'inherit',
  windowsHide: true,
});
if (!existsSync(json)) process.exit(run.status ?? 1);
type Shift = Record<string, number>;
const r = JSON.parse(readFileSync(json, 'utf8')) as {
  postBothSlow?: { taps: number; firstFrameMs: number; shift: Shift };
  postHistory?: { first: { taps: number; firstFrameMs: number; shift: Shift }; second: { taps: number; firstFrameMs: number; shift: Shift } };
  feedFast?: { shifts: number[]; toPlay: number[]; js: { totalMs: number; worstMs: number; over16: number }; census: { slides: number; videos: number; nodes: number }[] };
  feedSlow?: { shifts: number[]; toPlay: number[]; js: { totalMs: number; worstMs: number; over16: number }; census: { slides: number; videos: number; nodes: number }[] };
  forYou?: { picks: number; firstReel: string; watched: number };
};
const worst = (s?: Shift): number => Math.max(0, ...Object.values(s ?? {}));
const rows: [string, string][] = [];
if (r.postBothSlow) rows.push(['Photo+video post, slow site', `${r.postBothSlow.taps} tap, first frame ${r.postBothSlow.firstFrameMs} ms, moved ${worst(r.postBothSlow.shift)} px`]);
if (r.postHistory) rows.push(['Video post from History', `${r.postHistory.first.taps} tap, first frame ${r.postHistory.first.firstFrameMs} ms, moved ${worst(r.postHistory.first.shift)} px (again: ${worst(r.postHistory.second.shift)} px)`]);
for (const [name, f] of [['Reels, fast site', r.feedFast], ['Reels, slow site', r.feedSlow]] as const) {
  if (!f) continue;
  const n = f.shifts.length;
  rows.push([name, `${n} swipes: moved ${Math.max(...f.shifts)} px; next reel playing ${Math.min(...f.toPlay)}..${Math.max(...f.toPlay)} ms from the swipe's end; videos alive ≤ ${Math.max(...f.census.map((c) => c.videos))}, slides ≤ ${Math.max(...f.census.map((c) => c.slides))}, nodes ≤ ${Math.max(...f.census.map((c) => c.nodes))}; script ${Math.round(f.js.totalMs / n)} ms a swipe, longest ${f.js.worstMs} ms, over 16 ms: ${f.js.over16}`]);
}
if (r.forYou) rows.push(['Watch tab (For You)', `first reel ${r.forYou.firstReel} = best pick of ${r.forYou.picks}; ${r.forYou.watched} watched left out`]);
console.log('\nERO players bench (demo galleries, 393×852)');
for (const [k, v] of rows) console.log(`  ${k.padEnd(28)} ${v}`);
console.log(`  pictures: ${shots}`);
process.exit(run.status ?? 0);
