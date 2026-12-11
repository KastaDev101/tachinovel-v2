/**
 * UI crawler (docs/qa.md): taps every control of every reachable screen of the built app in WebKit
 * (iPhone 16 Pro, PC shell + mock native host, seeded synthetic library) and reports what broke.
 *
 * Usage: node tools/ui-crawler.ts [--flavor=personal|store] [--scheme=dark|light|both] [--seed=1]
 *          [--out=.cache/crawler] [--workers=4] [--max-actions=N] [--max-states=N] [--max-minutes=N] [--no-build] [--quiet]
 *          [--sections=novels,manhwa,anime,ero,settings]   one crawl per section, opened on it and kept inside it
 *          [--buttons-from=.cache/a,.cache/b]   no crawl: write BUTTONS.md from earlier runs' report.json
 *          [--buttons[=file]]   also write every activated control (element → screen → result → evidence); the default
 *                               file is docs/qa/<today>/BUTTONS.md
 *        `npm run crawl:app` = the whole app (all five sections, demo sources only), 2 workers, dark, BUTTONS.md.
 *        QA_VERBOSE=1 logs every action.
 * Exit code: 1 if there are failures that are not in tests/crawler/known-issues.json, else 0.
 * Output: <out>/report.md, <out>/report.json, <out>/<scheme>/states/*.png, <out>/<scheme>/failures/*.png
 */
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { buildAll, type Flavor } from './build.ts';
import { Crawler } from '../tests/crawler/crawler.ts';
import { CrawlEnv, DEVICE, type Scheme } from '../tests/crawler/env.ts';
import { buildReport, loadKnownIssues, writeButtons, writeReports, type RunReport } from '../tests/crawler/report.ts';

const root = path.resolve(import.meta.dirname, '..');

function arg(name: string, fallback: string): string {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : fallback;
}

const flavor = arg('flavor', 'personal') as Flavor;
const schemeArg = arg('scheme', 'both');
const schemes: Scheme[] = schemeArg === 'both' ? ['dark', 'light'] : [schemeArg as Scheme];
const seed = Number(arg('seed', '1'));
const outDir = path.resolve(root, arg('out', '.cache/crawler'));
const quiet = process.argv.includes('--quiet');
const wwwDir = path.join(root, '.cache', `crawl-www-${flavor}`);
const workers = Math.max(1, Number(arg('workers', '4')));

const today = new Date();
const stamp = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
const buttons = arg('buttons', process.argv.includes('--buttons') ? `docs/qa/${stamp}/BUTTONS.md` : '');

// --buttons-from=dirA,dirB: no crawl, (re)write BUTTONS.md from earlier runs' report.json (crawls done in batches).
const from = arg('buttons-from', '');
if (from) {
  const all = from.split(',').flatMap((d) => JSON.parse(readFileSync(path.resolve(root, d.trim(), 'report.json'), 'utf8')) as RunReport[]);
  const file = path.resolve(root, buttons || `docs/qa/${stamp}/BUTTONS.md`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeButtons(file, all);
  console.log(`buttons: ${path.relative(root, file)} (${all.length} crawl reports)`);
  process.exit(0);
}

const t0 = Date.now();
if (!process.argv.includes('--no-build')) {
  const { info } = await buildAll({ flavor, ads: false, dev: false, outDir: wwwDir });
  console.log(`built ${flavor} ${info.hash} in ${Date.now() - t0} ms`);
}
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
const known = loadKnownIssues(path.join(root, 'tests', 'crawler', 'known-issues.json'));

/** --sections=manhwa,anime: one crawl per section, opened on it and kept inside it (default: one crawl of the whole app). */
const SECTION_LABELS: Record<string, string> = { novels: 'Web Novels', manhwa: 'Manhwa', anime: 'Anime', ero: 'ERO', settings: 'Settings' };
const sectionList = arg('sections', '')
  .split(',')
  .map((x) => x.trim())
  .filter(Boolean);
for (const id of sectionList) if (!SECTION_LABELS[id]) throw new Error(`unknown section "${id}" (${Object.keys(SECTION_LABELS).join(', ')})`);
const runs: { scheme: Scheme; section?: string }[] = schemes.flatMap((scheme) => (sectionList.length ? sectionList.map((section) => ({ scheme, section })) : [{ scheme }]));

const reports: RunReport[] = [];
for (const { scheme, section } of runs) {
  const started = Date.now();
  const tag = section ? `${scheme}/${section}` : scheme;
  const envs = Array.from({ length: workers }, () => new CrawlEnv({ wwwDir, scheme, seed, ...(section ? { startSection: section } : {}) }));
  try {
    await Promise.all(envs.map(async (e) => {
      await e.prepare();
      await e.launch();
    }));
    const crawler = new Crawler(envs, {
      outDir: path.join(outDir, tag),
      ...(section ? { sections: [SECTION_LABELS[section] as string] } : {}),
      maxStates: Number(arg('max-states', '250')),
      maxActions: Number(arg('max-actions', '5000')),
      maxDepth: 8,
      slowMs: 1500,
      budgetMs: 5000,
      maxWallMs: Number(arg('max-minutes', '25')) * 60_000,
      verbose: !!process.env.QA_VERBOSE,
      ...(quiet ? {} : { log: (l: string) => console.log(`[${tag}] ${l}`) }),
    });
    await crawler.run();
    let build = 'unknown';
    try {
      build = (JSON.parse(readFileSync(path.join(wwwDir, 'build-info.json'), 'utf8')) as { hash: string }).hash;
    } catch {
      // ignore
    }
    const report = buildReport(crawler, { flavor, scheme, seed, device: DEVICE.name, build, durationMs: Date.now() - started, date: new Date().toISOString(), ...(section ? { section: SECTION_LABELS[section], dir: tag } : {}) }, known);
    reports.push(report);
    // After every run, so a long multi-section crawl can be read (and BUTTONS.md written) before it ends.
    writeReports(outDir, reports);
    const s = report.stats;
    console.log(
      `[${tag}] ${s.states} states, ${s.controlsFound} controls found, ${s.controlsTried} activated (${s.sampledOut} repeated rows sampled out, ${s.disabled} disabled, ${s.skipped} skipped for time), ` +
        `${s.actions} actions, ${s.resets} launches, ${s.workers} workers: ${s.failures} failures, ${s.warnings} warnings, ${s.known} known — ${Math.round((Date.now() - started) / 1000)} s`,
    );
  } finally {
    await Promise.all(envs.map((e) => e.close()));
  }
}
writeReports(outDir, reports);
console.log(`report: ${path.relative(root, path.join(outDir, 'report.md'))}`);
if (buttons) {
  const file = path.resolve(root, buttons);
  mkdirSync(path.dirname(file), { recursive: true });
  writeButtons(file, reports);
  console.log(`buttons: ${path.relative(root, file)}`);
}
const failing = reports.reduce((n, r) => n + r.stats.failures, 0);
process.exit(failing > 0 ? 1 : 0);
