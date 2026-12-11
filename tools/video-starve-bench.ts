/**
 * Slow-network video bench (owner bug: "the video keeps playing but looks like a slower frame rate when it loads
 * slowly"). A local server streams 1080p60 MP4 fixtures (made with ffmpeg on first run) through ONE shared, throttled
 * link: a token bucket at RATE Mbit/s whose speed jitters every 500 ms (0.5x-1.5x) with short dead spots, split
 * fairly between open connections like TCP. A WebKit page plays the reel on screen and warms its neighbours the way
 * the swipe feed does, under two policies:
 *   before: neighbours start buffering 120-400 ms after the reel appears (the old feed);
 *   after:  neighbours wait until the reel on screen has 8 s buffered ahead (or all of it), and a stall drops
 *           neighbours still downloading (media-ui.ts scheduleWarm / yieldTo).
 * plus "alone" (no neighbours: the link's own floor). Per run it records, for the reel on screen: time to first
 * frame, stalls and stall time, media seconds played, decoded vs dropped frames (getVideoPlaybackQuality) and the
 * presented frame rate while playing.
 *
 *   node tools/video-starve-bench.ts [--rate=6] [--seconds=40] [--seed=7] [--out=.cache/video-starve/result.json]
 *
 * PC WebKit stands in for the phone's: the same policy and network shape, not the iPhone's decoder or the native relay.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import * as esbuild from 'esbuild';
import { webkit } from 'playwright-core';

const arg = (name: string, dflt: string): string => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? dflt;
const RATE_MBIT = Number(arg('rate', '6'));
const SECONDS = Number(arg('seconds', '40'));
const SEED = Number(arg('seed', '7'));
const DIR = '.cache/video-starve';
const OUT = arg('out', join(DIR, 'result.json'));
const FIXTURES = ['ra.mp4', 'rb.mp4', 'rc.mp4'];
/** alone: no neighbours, no guard; guard: the guard alone; old: neighbours at once, no guard (the old feed); new: guard + gated neighbours (the feed now). */
const POLICIES = ['alone', 'guard', 'old', 'new'] as const;
type Policy = (typeof POLICIES)[number];

function ffmpeg(): string {
  const r = spawnSync('where', ['ffmpeg'], { encoding: 'utf8', windowsHide: true });
  const first = r.stdout?.split(/\r?\n/).find((l) => l.trim());
  return first?.trim() || 'ffmpeg';
}

function makeFixtures(): void {
  mkdirSync(DIR, { recursive: true });
  for (const f of FIXTURES) {
    const p = join(DIR, f);
    if (existsSync(p)) continue;
    const r = spawnSync(
      ffmpeg(),
      ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=60', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
        '-t', '40', '-c:v', 'libx264', '-preset', 'veryfast', '-b:v', '4500k', '-maxrate', '5000k', '-bufsize', '5000k', '-g', '120', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', '-metadata', `comment=${f}`, p],
      { stdio: 'inherit', windowsHide: true },
    );
    if (r.status !== 0) throw new Error(`ffmpeg failed for ${f}`);
  }
}

/** Seeded PRNG (mulberry32): the same jitter for every policy. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Flow { res: ServerResponse; data: Buffer; pos: number; end: number; done: boolean }

/** One throttled link shared by every open response, round robin in 16 KB slices. */
function link(seed: number) {
  const flows: Flow[] = [];
  const rand = rng(seed);
  let factor = 1;
  let budget = 0;
  let sent = 0;
  const jitter = setInterval(() => {
    factor = rand() < 0.1 ? 0 : 0.5 + rand();
  }, 500);
  const TICK = 10;
  let last = performance.now();
  const pump = setInterval(() => {
    // Real elapsed time (Windows timers fire every ~15.6 ms, not every 10).
    const t = performance.now();
    budget += ((RATE_MBIT * 1e6) / 8) * factor * ((t - last) / 1000);
    last = t;
    let rr = 0;
    while (budget >= 1 && flows.length) {
      const live = flows.filter((f) => !f.done);
      if (!live.length) break;
      const f = live[rr++ % live.length] as Flow;
      const n = Math.min(16 * 1024, f.end - f.pos, Math.floor(budget));
      if (n <= 0) break;
      f.res.write(f.data.subarray(f.pos, f.pos + n));
      f.pos += n;
      budget -= n;
      sent += n;
      if (f.pos >= f.end) {
        f.done = true;
        f.res.end();
      }
    }
    for (let k = flows.length - 1; k >= 0; k--) if (flows[k]?.done) flows.splice(k, 1);
    if (!flows.length) budget = Math.min(budget, 16 * 1024); // no banking while idle
  }, TICK);
  return {
    add(f: Flow): void {
      flows.push(f);
      f.res.on('close', () => {
        f.done = true;
      });
    },
    get sent() {
      return sent;
    },
    stop(): void {
      clearInterval(jitter);
      clearInterval(pump);
    },
  };
}

/** The real guard (src/ui/media/starve-guard.ts), bundled for the page. */
function guardBundle(): string {
  return esbuild.buildSync({ entryPoints: ['src/ui/media/starve-guard.ts'], bundle: true, format: 'iife', globalName: 'SG', write: false, target: 'es2020' }).outputFiles[0]?.text ?? '';
}

const PAGE = (guard: string): string => `<!doctype html><meta name=viewport content="width=device-width"><body style="margin:0;background:#000">
<div id=s></div><script>${guard}</script><script>
const WARM_AHEAD_S = 8;
// Neighbour buffering: iOS keeps buffering a paused preload=auto reel (the feed's warm-up); PC WebKit doesn't, so it
// is modelled as a download of the neighbour's file that a stall can cancel.
function warmFetch(name){const c=new AbortController();const w={done:false,abort:()=>c.abort()};fetch(name,{signal:c.signal}).then(async r=>{const rd=r.body.getReader();for(;;){const x=await rd.read();if(x.done)break}w.done=true}).catch(()=>{});return w}
window.run=async(policy,seconds)=>{
 const t0=performance.now();const m={policy,firstFrameMs:null,waitingEvents:0,warmStarts:[],warmDrops:0,normalS:0,slowMoS:0,frozenPlayingS:0,cleanStallS:0,interruptions:0,pageStallS:0,frozenInPageStallS:0,frozenRs:{}};let prev='normal';
 const v=document.createElement('video');v.playsInline=true;v.muted=true;v.preload='auto';v.src='/ra.mp4';v.style.cssText='width:480px;height:270px';document.getElementById('s').append(v);
 let waiting=false;
 v.addEventListener('playing',()=>{if(m.firstFrameMs===null)m.firstFrameMs=Math.round(performance.now()-t0);waiting=false});
 v.addEventListener('waiting',()=>{if(m.firstFrameMs===null)return;m.waitingEvents++;waiting=true;if(policy==='new')yieldTo()});
 const warm=new Map();const add=(name)=>{if(warm.has(name))return;warm.set(name,warmFetch(name));m.warmStarts.push(Math.round(performance.now()-t0))};
 let polling=false;const schedule=()=>{if(polling)return;polling=true;const tick=()=>{const a=SG.bufferedAhead(v);if(Number.isNaN(a)?v.readyState<4:a<WARM_AHEAD_S){setTimeout(tick,300);return}polling=false;add('/rb.mp4');add('/rc.mp4')};setTimeout(tick,120)};
 const yieldTo=()=>{for(const [n,w] of warm){if(!w.done){w.abort();warm.delete(n);m.warmDrops++}}schedule()};
 let guard=null;
 if(policy==='new'){guard=SG.guardStarvation(v,{onHold:()=>yieldTo()});schedule()}
 else if(policy==='guard'){guard=SG.guardStarvation(v)}
 else if(policy==='old'){setTimeout(()=>add('/rb.mp4'),120);setTimeout(()=>add('/rc.mp4'),400)}
 v.play();
 let lastW=performance.now(),lastM=0;
 const sampler=setInterval(()=>{const w=performance.now(),t=v.currentTime,dw=(w-lastW)/1000,r=dw>0?(t-lastM)/dw:0;lastW=w;lastM=t;if(m.firstFrameMs===null)return;
  const held=guard&&guard.holding;let st;
  if(held||waiting||(v.paused&&!v.ended))st='clean';else if(v.ended||r>=0.9)st='normal';else if(r>=0.05)st='slow';else st='frozen';
  if(st==='clean')m.cleanStallS+=dw;else if(st==='normal')m.normalS+=dw;else if(st==='slow')m.slowMoS+=dw;else m.frozenPlayingS+=dw;
  if(dw>0.6)m.pageStallS+=dw-0.25;if(st==='frozen'){m.frozenRs[v.readyState]=(m.frozenRs[v.readyState]||0)+1;if(dw>0.6)m.frozenInPageStallS+=dw}
  if(st!=='normal'&&prev==='normal')m.interruptions++;prev=st},250);
 await new Promise(r=>setTimeout(r,seconds*1000));
 clearInterval(sampler);if(guard){m.guard=guard.stats;guard.stop()}
 m.mediaSeconds=Math.round(v.currentTime*10)/10;
 for(const k of ['normalS','slowMoS','frozenPlayingS','cleanStallS','pageStallS','frozenInPageStallS'])m[k]=Math.round(m[k]*10)/10;
 for(const w of warm.values())w.abort();v.pause();v.removeAttribute('src');v.load();
 return m};
</script>`;

function serve(l: ReturnType<typeof link>, html: string) {
  const files = new Map(FIXTURES.map((f) => [`/${f}`, readFileSync(join(DIR, f))]));
  return createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = (req.url ?? '/').split('?')[0] ?? '/';
    if (url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(html);
      return;
    }
    const data = files.get(url);
    if (!data) {
      res.writeHead(404);
      res.end();
      return;
    }
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '');
    let start = 0;
    let end = data.length - 1;
    if (m) {
      if (m[1]) start = Number(m[1]);
      if (m[2]) end = Math.min(end, Number(m[2]));
      res.writeHead(206, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${data.length}`, 'content-length': end - start + 1 });
    } else {
      res.writeHead(200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': data.length });
    }
    l.add({ res, data, pos: start, end: end + 1, done: false });
  });
}

async function runPolicy(policy: Policy, html: string): Promise<Record<string, unknown>> {
  const l = link(SEED);
  const server = serve(l, html);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/`);
    const m = await page.evaluate(([p, s]) => (window as unknown as { run: (a: string, b: number) => Promise<Record<string, unknown>> }).run(p as string, s as number), [policy, SECONDS]);
    m.linkMbitAvg = Math.round(((l.sent * 8) / 1e6 / SECONDS) * 100) / 100;
    return m;
  } finally {
    await browser.close();
    l.stop();
    server.close();
    server.closeAllConnections();
  }
}

makeFixtures();
const bitrate = Math.round((statSync(join(DIR, 'ra.mp4')).size * 8) / 40 / 1e5) / 10;
const html = PAGE(guardBundle());
const results: Record<string, unknown>[] = [];
for (const p of POLICIES) {
  const r = await runPolicy(p, html);
  results.push(r);
  console.log(JSON.stringify(r));
}
mkdirSync(DIR, { recursive: true });
writeFileSync(OUT, JSON.stringify({ rateMbit: RATE_MBIT, seconds: SECONDS, seed: SEED, fixture: `1920x1080 60 fps H.264 ${bitrate} Mbit/s`, results }, null, 2));
console.log(`wrote ${OUT}`);
