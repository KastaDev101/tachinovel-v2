/**
 * Build-time core patches (both flavors) for Web Novels downloads (owner 2026-12-12: "allow 2-3 for novels").
 *
 * downloads.ts (vendor/v1/src/script/services/downloads.ts had one sequential worker): NOVEL_DOWNLOAD_LANES chapters
 * at once; a free lane takes a chapter of the source with the fewest lanes on it (chapters of novels on other sites
 * run side by side). Also closes the race two lanes would open on a novel's first download: both creating its
 * manifest (index.json) and one losing the other's entries.
 *
 * net.ts + lib/async.ts (v1's per-site limits): background requests (downloads, read-ahead, update checks) per site
 *   - NOVEL_SITE_REQUESTS (3) normally, never more than the site's 3 requests in all;
 *   - 2 while the owner uses that site (an interactive request in the last 5 minutes): one of the 3 slots is always
 *     free for him, so the chapter he opens starts at once; his requests also go ahead of every waiting background
 *     one (LaneLimiter, unchanged);
 *   - 2 on a site that answered 429/503 in the last 10 minutes or answers slowly (over 4 s on average); 1 when that
 *     site is also the one he is using;
 *   - none until a Retry-After the site sent has passed (his own requests still go).
 * Every patch must match exactly once (tools/v1.ts).
 */
import type { Patch } from './v1.ts';

const FILE = 'script/services/downloads.ts';
const lit = (s: string): RegExp => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const rep = (s: string): string => s.replaceAll('$', '$$$$');

/** Chapters downloading at once in all (each site still gets at most NOVEL_SITE_REQUESTS requests of them). */
export const NOVEL_DOWNLOAD_LANES = 9; // 3 sites x NOVEL_SITE_REQUESTS
/** Background requests per site at most (v1 had 1); see the header for when it drops to 2 or 1. */
export const NOVEL_SITE_REQUESTS = 3;
/** The owner used the site this recently (ms): one slot is kept free for him (background requests 2). */
export const NOVEL_IN_USE_MS = 300_000;
/** A 429/503 this recently (ms), or answers slower than NOVEL_SLOW_MS on average: 2. */
export const NOVEL_PUSHBACK_MS = 600_000;
export const NOVEL_SLOW_MS = 4_000;

export function novelDownloadPoolPatches(): Patch[] {
  const p = (find: string, replace: string, why: string): Patch => ({ file: FILE, find: lit(find), replace: rep(replace), why: `novel downloads in parallel: ${why}` });
  return [
    p('export class DownloadService {', `const DOWNLOAD_LANES = ${NOVEL_DOWNLOAD_LANES};\n\nexport class DownloadService {`, 'lane count'),
    p('  private current: Job | null = null;', '  private readonly active = new Set<Job>();', 'running jobs'),
    p('for (const j of [...(this.current ? [this.current] : []), ...this.queue, ...this.pendingResume]) {', 'for (const j of [...this.active, ...this.queue, ...this.pendingResume]) {', 'running jobs stay in the saved queue'),
    p('    return this.queue.length + (this.current ? 1 : 0);', '    return this.queue.length + this.active.size;', 'pending count'),
    p('    if (this.current) keys.add(this.current.key);', '    for (const j of this.active) keys.add(j.key);', 'novels with work'),
    p(
      '    this.worker = this.work().finally(() => {',
      '    this.worker = Promise.all(Array.from({ length: DOWNLOAD_LANES }, () => this.work()))\n      .then(() => undefined)\n      .finally(() => {',
      'lanes',
    ),
    p(
      '    for (;;) {\n      const job = this.queue.shift();\n      if (!job) return;',
      [
        '    for (;;) {',
        '      // Another lane paused the queue (full iPhone, network down): this one stops too.',
        '      if (this.paused) return;',
        '      // A chapter of the source with the fewest lanes on it goes first (each site takes only a few requests at',
        '      // once: net.ts), looking 200 chapters ahead at most.',
        '      const onSource = new Map<string, number>();',
        '      for (const j of this.active) onSource.set(j.novel.pluginId, (onSource.get(j.novel.pluginId) ?? 0) + 1);',
        '      let pick = 0;',
        '      let fewest = Infinity;',
        '      for (let i = 0; i < Math.min(this.queue.length, 200); i++) {',
        '        const n = onSource.get(this.queue[i]!.novel.pluginId) ?? 0;',
        '        if (n < fewest) {',
        '          fewest = n;',
        '          pick = i;',
        '          if (n === 0) break;',
        '        }',
        '      }',
        '      const job = pick > 0 ? this.queue.splice(pick, 1)[0] : this.queue.shift();',
        '      if (!job) return;',
      ].join('\n'),
      'a pause stops every lane; lanes spread over sources',
    ),
    p('      this.current = job;', '      this.active.add(job);', 'job starts'),
    p('        this.current = null;', '        this.active.delete(job);', 'job ends'),
    p(
      '      return p.then((doc) => (doc || !create ? doc : this.openManifest(key, true)));',
      '      const was = p;\n      // Another lane created it meanwhile: use that one (two copies would lose each other\'s entries).\n      return p.then((doc) => (doc || !create ? doc : this.docs.get(key) !== was ? this.manifest(key, true) : this.openManifest(key, true)));',
      'one manifest per novel',
    ),
  ];
}

/** v1's per-site limits for background requests (see the header). */
export function novelSiteRequestPatches(): Patch[] {
  const a = (find: string, replace: string, why: string): Patch => ({ file: 'script/lib/async.ts', find: lit(find), replace: rep(replace), why: `novel site requests: ${why}` });
  const n = (find: string, replace: string, why: string): Patch => ({ file: 'script/services/net.ts', find: lit(find), replace: rep(replace), why: `novel site requests: ${why}` });
  return [
    a(
      '  private readonly maxBackground: number;\n',
      '  private readonly maxBackground: number;\n  /** Background holders allowed for a key right now (net.ts sets it per site); null: maxBackground. */\n  backgroundCap: ((key: string) => number) | null = null;\n',
      'a cap per site',
    ),
    a(
      "  private canRun(k: { interactive: number; background: number }, lane: Lane): boolean {\n    if (k.interactive + k.background >= this.max) return false;\n    return lane === 'interactive' || k.background < this.maxBackground;",
      "  private canRun(k: { interactive: number; background: number }, lane: Lane, key: string): boolean {\n    if (k.interactive + k.background >= this.max) return false;\n    const cap = this.backgroundCap ? Math.max(1, Math.min(this.max, this.backgroundCap(key))) : this.maxBackground;\n    return lane === 'interactive' || k.background < cap;",
      'the cap is read per site',
    ),
    a("this.canRun(k, 'interactive')", "this.canRun(k, 'interactive', key)", 'interactive check'),
    a("this.canRun(k, 'background')", "this.canRun(k, 'background', key)", 'background check'),
    n(
      ' * (≤ 3, of which ≤ 1 background; interactive requests jump the queue — see LaneLimiter),',
      ' * (≤ 3, of which ≤ 3 background, 2 after pushback, 1 while the owner uses the site; interactive requests jump the\n * queue — see LaneLimiter; tools/v1-novel-download-pool.ts in the v2 repo),',
      'header',
    ),
    n(
      '  const limiter = new LaneLimiter(opts.maxPerHost, opts.maxBackgroundPerHost);\n',
      [
        '  const limiter = new LaneLimiter(opts.maxPerHost, opts.maxBackgroundPerHost);',
        '  // What each site showed lately: the owner using it, a push-back (429/503), a Retry-After to wait out, how',
        '  // long its background answers take. It sets how many background requests the site gets at once.',
        '  const sites = new Map<string, { usedAt: number; pushedAt: number; holdUntil: number; slowMs: number }>();',
        '  const nowMs = (): number => platform.now?.() ?? Date.now();',
        '  const site = (host: string): { usedAt: number; pushedAt: number; holdUntil: number; slowMs: number } => {',
        '    let s = sites.get(host);',
        '    if (!s) sites.set(host, (s = { usedAt: -Infinity, pushedAt: -Infinity, holdUntil: 0, slowMs: 0 }));',
        '    return s;',
        '  };',
        '  limiter.backgroundCap = (host) => {',
        '    const s = sites.get(host);',
        `    if (!s) return ${NOVEL_SITE_REQUESTS};`,
        '    const now = nowMs();',
        `    const inUse = now - s.usedAt < ${NOVEL_IN_USE_MS};`,
        `    const pushedBack = now - s.pushedAt < ${NOVEL_PUSHBACK_MS} || s.slowMs > ${NOVEL_SLOW_MS};`,
        `    return inUse && pushedBack ? 1 : inUse || pushedBack ? 2 : ${NOVEL_SITE_REQUESTS};`,
        '  };',
        '',
      ].join('\n'),
      'per-site state and cap',
    ),
    n(
      "      const release = lane === 'cover' ? await coverLimiter.acquire(host) : await limiter.acquire(host, lane);\n",
      [
        "      if (lane === 'interactive') {",
        '        site(host).usedAt = nowMs(); // the owner is using this site: a slot stays free for him',
        "      } else if (lane === 'background') {",
        '        // A Retry-After the site sent holds its background requests until it has passed.',
        '        for (let hold = (sites.get(host)?.holdUntil ?? 0) - nowMs(); hold > 0; hold = (sites.get(host)?.holdUntil ?? 0) - nowMs()) {',
        '          await platform.sleep(hold);',
        '        }',
        '      }',
        "      const release = lane === 'cover' ? await coverLimiter.acquire(host) : await limiter.acquire(host, lane);",
        '      const startedAt = nowMs();',
        '',
      ].join('\n'),
      'hold, owner use, timing',
    ),
    n(
      '      if (RETRY_STATUS.has(res.status) && attempt < attempts - 1) {\n',
      [
        '      if (res.status === 429 || res.status === 503) {',
        '        const s = site(host);',
        '        s.pushedAt = nowMs();',
        "        const after = retryAfterMs(res.headers['retry-after'], s.pushedAt);",
        '        if (after !== undefined) s.holdUntil = Math.max(s.holdUntil, s.pushedAt + Math.min(after, 600_000));',
        "      } else if (lane === 'background') {",
        '        const s = site(host);',
        '        const took = nowMs() - startedAt;',
        '        s.slowMs = s.slowMs > 0 ? s.slowMs * 0.7 + took * 0.3 : took;',
        '      }',
        '      if (RETRY_STATUS.has(res.status) && attempt < attempts - 1) {',
        '',
      ].join('\n'),
      'push-back and slow answers',
    ),
  ];
}
