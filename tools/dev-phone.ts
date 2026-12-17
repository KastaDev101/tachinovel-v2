/**
 * `npm run dev:phone`: Live Reload for the sideloaded personal build. Builds the web UI + core (tools/build.ts, personal
 * flavor) into .cache/live-reload/www, serves that build to the iPhone over home Wi-Fi (tools/live-reload/server.ts),
 * and rebuilds when src/, vendor/ or tools/ changes: the phone reloads the page (UI change) or restarts its core first
 * (core change) within seconds. Swift changes still need a CI build. Every build runs in a fresh child process
 * (tools/live-reload/child-build.ts), so an edit to tools/build.ts, ui-chunk.ts, v1*.ts… is picked up without a
 * restart; only this file and its live-reload server code need one (the log says so).
 *
 *   node tools/dev-phone.ts [--port=5174] [--host=192.168.1.23] [--new-code] [--state=.cache/live-reload]
 *
 * --state: where the build, code.txt and pairing.txt live (a second, test instance needs its own, plus its own --port).
 *
 * Prints the PC's LAN address, the pairing code and a QR code (the iPhone Camera opens it in TachiNovel), and writes
 * the same to .cache/live-reload/pairing.txt (for a hidden run). Binds only the LAN address and 127.0.0.1. Checks, read
 * only, whether Windows Firewall would block the phone, and prints the one line to fix it; it changes nothing itself.
 * The code is kept in .cache/live-reload/code.txt so the phone is paired once; --new-code makes a new one.
 */
import { existsSync, mkdirSync, readFileSync, watch, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { buildInfo, type BuildInfo, parseArgs as parseBuildArgs } from './build.ts';
import { runChildBuild, type WatchedDir, watchVerdict } from './live-reload/child-build.ts';
import { DEFAULT_PRIVATE, privateFiles } from './ota-lan.ts';
import { checkFirewall } from './live-reload/firewall.ts';
import { qrMatrix, qrToText } from './live-reload/qr.ts';
import { generateToken, type LiveSnapshot, makeSnapshot, readBuildDir, startLiveServer } from './live-reload/server.ts';
import { displayToken, isPrivateIPv4, isValidToken, LIVE_DEFAULT_PORT, liveLink, liveSwapKind, normalizeToken } from '../src/ui/native/live-reload-policy.ts';

const root = path.resolve(import.meta.dirname, '..');

/** Virtual and tunnel adapters are never the home Wi-Fi/Ethernet. */
const VIRTUAL = /vEthernet|WSL|Hyper-V|VirtualBox|VMware|Loopback|Bluetooth|Tailscale|ZeroTier|Hamachi|VPN|TAP|Docker/i;

export interface LanAddress {
  ip: string;
  iface: string;
}

/** Private IPv4 addresses of this PC, the likely home network first (real adapters, then 192.168.x). */
export function lanAddresses(ifaces = networkInterfaces()): LanAddress[] {
  const out: LanAddress[] = [];
  for (const [iface, list] of Object.entries(ifaces)) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal && isPrivateIPv4(a.address)) out.push({ ip: a.address, iface });
  }
  const rank = (a: LanAddress): number => (VIRTUAL.test(a.iface) ? 2 : 0) + (a.ip.startsWith('192.168.') ? 0 : 1);
  return out.sort((x, y) => rank(x) - rank(y));
}

function readCode(stateDir: string, fresh: boolean): string {
  const file = path.join(stateDir, 'code.txt');
  const saved = existsSync(file) ? normalizeToken(readFileSync(file, 'utf8')) : '';
  if (!fresh && isValidToken(saved)) return saved;
  const code = generateToken();
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(file, code + '\n');
  return code;
}

const time = (): string => new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' });

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const portArg = argv.find((a) => a.startsWith('--port='))?.slice('--port='.length);
  const port = portArg ? Number(portArg) : LIVE_DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error(`--port must be 1024-65535, got ${portArg ?? ''}`);
  const hostArg = argv.find((a) => a.startsWith('--host='))?.slice('--host='.length);
  if (hostArg && !isPrivateIPv4(hostArg)) throw new Error(`--host must be this PC's home-network address (192.168.x.x, 10.x.x.x, 172.16-31.x.x), got ${hostArg}`);
  const found = lanAddresses();
  const lan = hostArg ? (found.find((a) => a.ip === hostArg) ?? { ip: hostArg, iface: '' }) : found[0];
  const stateArg = argv.find((a) => a.startsWith('--state='))?.slice('--state='.length);
  const stateDir = stateArg ? path.resolve(root, stateArg) : path.join(root, '.cache', 'live-reload');
  const outDir = path.join(stateDir, 'www');
  const code = readCode(stateDir, argv.includes('--new-code'));

  const opts = { ...parseBuildArgs(['--flavor=personal']), outDir };
  const base = buildInfo(opts);
  // One stamp for the whole session: core.js then changes only when core code does. The child builds read it here.
  const info: BuildInfo = { ...base, hash: `${base.hash}-live`, time: new Date().toISOString() };
  const infoFile = path.join(stateDir, 'live-build-info.json');
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(infoFile, JSON.stringify(info, null, 2));

  const server = await startLiveServer({ token: code, hosts: lan ? [lan.ip, '127.0.0.1'] : ['127.0.0.1'], port, name: process.env.COMPUTERNAME ?? 'PC' }).catch((err: unknown) => {
    const busy = (err as NodeJS.ErrnoException).code === 'EADDRINUSE';
    throw new Error(busy ? `Port ${port} is busy (is dev:phone already running?). Try --port=${port + 1}.` : String(err));
  });

  let last: LiveSnapshot | null = null;
  const buildOnce = async (): Promise<void> => {
    const t0 = Date.now();
    // A fresh process per build: it always runs the current tools/ code (build.ts, ui-chunk.ts, v1*.ts…).
    const result = await runChildBuild({ outDir, infoFile, flavor: opts.flavor });
    if (!result.ok) {
      console.error(`[${time()}] Build failed, the phone keeps the last good build:\n${result.error.split('\n').slice(0, 20).join('\n')}`);
      return;
    }
    // The private sources (gallery/manga/anime adapters, index, retired lists, genre map, icons) go into every live
    // build, like a PC instant update: the phone reads sources from the running build when it carries them, else from
    // the app file, so without them a live session silently ran the app file's old adapters (2026-12-16, msite11).
    if (existsSync(DEFAULT_PRIVATE)) {
      for (const [rel, text] of Object.entries(privateFiles(DEFAULT_PRIVATE).files)) {
        const abs = path.join(outDir, ...rel.split('/'));
        mkdirSync(path.dirname(abs), { recursive: true });
        writeFileSync(abs, text);
      }
    }
    const next = makeSnapshot(readBuildDir(outDir));
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    if (last && last.manifest.build === next.manifest.build) {
      console.log(`[${time()}] Rebuilt in ${secs} s: nothing the phone runs changed.`);
      return;
    }
    const kind = last ? liveSwapKind(last.manifest.coreHash, next.manifest) : null;
    last = next;
    server.publish(next);
    const kb = next.manifest.files.reduce((s, f) => s + f.size, 0) / 1024;
    const what = kind === null ? 'ready' : kind === 'core' ? 'core changed: the phone restarts its core and reloads' : 'UI changed: the phone reloads the page';
    console.log(`[${time()}] Build ${next.manifest.build} (${next.manifest.files.length} files, ${kb.toFixed(0)} KB) in ${secs} s: ${what}.`);
  };

  let building = false;
  let again = false;
  const rebuild = async (): Promise<void> => {
    if (building) {
      again = true;
      return;
    }
    building = true;
    do {
      again = false;
      await buildOnce();
    } while (again);
    building = false;
  };

  console.log('Building the personal flavor for the phone…');
  await rebuild();

  const address = lan ? `${lan.ip}:${server.port}` : null;
  const lines: string[] = ['', 'TachiNovel Live Reload'];
  if (address && lan) {
    const link = liveLink({ ip: lan.ip, port: server.port }, code);
    lines.push(
      `  PC address    ${address}${lan.iface ? `   (${lan.iface})` : ''}`,
      `  Pairing code  ${displayToken(code)}`,
      '',
      '  On the iPhone: scan this with the Camera and tap "Open in TachiNovel",',
      '  or Settings › Developer › Live Reload and type the two lines above.',
      '',
      qrToText(qrMatrix(link)),
      '',
    );
    if (found.length > 1) lines.push(`  Other addresses of this PC: ${found.slice(1).map((a) => `${a.ip} (${a.iface})`).join(', ')}. Wrong one? Restart with --host=<ip>.`);
  } else {
    lines.push('  No home-network address found (192.168.x.x, 10.x.x.x or 172.16-31.x.x): serving on 127.0.0.1 only.', `  Pairing code  ${displayToken(code)}`);
  }
  lines.push(`  Watching src/, vendor/ and tools/. Ctrl+C stops. Same details in ${path.relative(root, path.join(stateDir, 'pairing.txt'))}.`);
  const banner = lines.join('\n');
  console.log(banner);
  writeFileSync(path.join(stateDir, 'pairing.txt'), banner + '\n');

  void checkFirewall(server.port, lan?.iface ?? null).then((v) => {
    const out = [`  Windows Firewall: ${v.detail}`];
    if (v.command) out.push('  The phone can\'t reach this PC until you run this once in PowerShell as administrator:', `    ${v.command}`);
    console.log(out.join('\n'));
    writeFileSync(path.join(stateDir, 'pairing.txt'), `${banner}\n${out.join('\n')}\n`);
  });

  let timer: ReturnType<typeof setTimeout> | null = null;
  const warned = new Set<string>();
  const onChange = (dir: WatchedDir) => (_event: string, file: string | null): void => {
    const verdict = watchVerdict(dir, file);
    if (verdict === 'restart') {
      // This process's own code: a rebuild can't load it. Say so once per file.
      const rel = `tools/${(file ?? '').replace(/\\/g, '/')}`;
      if (!warned.has(rel)) {
        warned.add(rel);
        console.log(`[${time()}] ${rel} changed: that is the Live Reload server itself, so restart dev:phone to use it (the phone keeps working meanwhile).`);
      }
      return;
    }
    if (verdict !== 'rebuild') return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void rebuild(), 250);
  };
  const dirs: WatchedDir[] = ['src', 'vendor', 'tools'];
  const watchers = dirs.filter((d) => existsSync(path.join(root, d))).map((d) => watch(path.join(root, d), { recursive: true }, onChange(d)));
  // Root-level build inputs (THIRD_PARTY_NOTICES.md), not recursive: node_modules and .cache stay unwatched.
  watchers.push(watch(root, { recursive: false }, onChange('.')));

  const stop = (): void => {
    for (const w of watchers) w.close();
    void server.close().then(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (import.meta.main) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
