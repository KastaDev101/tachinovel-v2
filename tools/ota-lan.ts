/**
 * `npm run ota:lan`: a private web update from this PC to the owner's iPhone over home Wi-Fi, in seconds, without a CI
 * build or AltStore (src/core/ota/lan.ts). Swift changes still need CI + AltStore (NATIVE_LEVEL guards the contract).
 *
 *   node tools/ota-lan.ts [--out=<dir>] [--private=<dir>] [--key=<pem>] [--www=<built personal www, skips the build>]
 *                         [--notes=<text>] [--keep=3]
 *
 * 1. Builds the personal-flavor web bundle (tools/build.ts, the same build CI makes) into a temp folder (www/ and
 *    Live Reload's build are left alone).
 * 2. Adds the private source files pack_ipa.py puts into the app file (gallery/manga/anime adapters, their index and
 *    retired lists, the genre map, the source icons as icons.json, the Tachimanga map), so the update carries the same
 *    sources (newer ones when the private folder changed). Raw PNG icons are left out (the pack is text; the core
 *    reads icons.json). Also media-sources/pack.json with the private files' fingerprint (privateFingerprint(), the
 *    same rule as pack_ipa.py), so an app file and a PC update made from the same code and sources never update
 *    each other (manifest `sourceId` = "<code>+<private>", src/core/ota/ota.ts).
 * 3. Signs the manifest with the LAN key (default ~/.tachinovel-builds/ota-lan-signing.pem; made when missing, then its
 *    public key must be put into src/core/ota/public-key.ts OTA_LAN_PUBLIC_KEY and shipped in an app build first).
 * 4. Writes, each through a temp file + rename, into ~/.tachinovel-builds/ota/: web-<build>.json (the pack),
 *    web-<build>.json.gz (the same, gzip: the server sends it with Content-Encoding: gzip), then manifest.json last.
 *    Keeps the newest `--keep` packs.
 *
 * The private build server (tachinovel-private/build_server/server.py) serves that folder to the paired iPhone as
 * /<secret>/ota/manifest.json and /<secret>/ota/<pack file>; the phone learns the address once from
 * tachinovel://update-source?url=http://<pc>:5175/<secret>/ota/manifest.json.
 */
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { NATIVE_LEVEL } from '../src/core/ota/native-level.ts';
import { PACK_ID_FILE } from '../src/core/ota/lan.ts';
import { type Manifest, MANIFEST_FORMAT } from '../src/core/ota/ota.ts';
import { OTA_LAN_PUBLIC_KEY } from '../src/core/ota/public-key.ts';
import { generate } from './ota-keygen.ts';
import { packFiles, readWww, signManifest, verifiesWithAppKey } from './ota-pack.ts';

const root = path.resolve(import.meta.dirname, '..');
export const DEFAULT_OUT = path.join(homedir(), '.tachinovel-builds', 'ota');
export const DEFAULT_KEY = path.join(homedir(), '.tachinovel-builds', 'ota-lan-signing.pem');
export const DEFAULT_PRIVATE = path.resolve(root, '..', 'tachinovel-private');

// ---- the private files (a port of pack_ipa.py; names and bytes only, nothing printed) ----

interface Section {
  prefix: string;
  /** Folder name in the private repo (manga, anime). */
  name: string;
  exts: readonly string[];
}
const SECTIONS: readonly Section[] = [
  { prefix: 'manga-sources/', name: 'manga', exts: ['.js', '.aix.b64'] },
  { prefix: 'anime-sources/', name: 'anime', exts: ['.js'] },
];
const RETIRED_EXTS = ['.js', '.aix.b64'] as const;
const MEDIA_PREFIX = 'media-sources/';

const readJson = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T;
const sha256Hex = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');
const isFile = (p: string): boolean => existsSync(p) && statSync(p).isFile();
const sortedNames = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).sort() : []);

/** pack_ipa.py icon_map: {sourceId: data URL} for the stems this pack carries; the PNG must match icons.json's sha256. */
function iconMap(privateDir: string, section: string, stems: ReadonlySet<string>): Record<string, string> {
  const folder = path.join(privateDir, section, 'icons');
  const metaPath = path.join(folder, 'icons.json');
  if (!isFile(metaPath)) return {};
  const meta = readJson<Record<string, { file?: string; sourceId?: string; sha256?: string }>>(metaPath);
  const out: Record<string, string> = {};
  for (const stem of Object.keys(meta).sort()) {
    const m = meta[stem];
    if (!m || !stems.has(stem)) continue;
    const png = path.join(folder, m.file || `${stem}.png`);
    if (!m.sourceId || !isFile(png)) continue;
    const data = readFileSync(png);
    if (sha256Hex(data) !== m.sha256) throw new Error(`Icon changed since fetch_icons.py wrote it: ${section}/icons/${stem}.png (run fetch_icons.py again)`);
    out[m.sourceId] = `data:image/png;base64,${data.toString('base64')}`;
  }
  return out;
}

/** pack_ipa.py retired_names: the parked files of a section by their real names. */
function retiredNames(privateDir: string, section: string): string[] {
  const parked = path.join(privateDir, section, 'parked');
  const file = path.join(parked, 'parked.json');
  if (!isFile(file)) return [];
  const keys = readJson<Record<string, unknown> | string[]>(file);
  const out = new Set<string>();
  for (const k of Array.isArray(keys) ? keys : Object.keys(keys)) {
    if (RETIRED_EXTS.some((e) => k.endsWith(e))) {
      out.add(k);
      continue;
    }
    const found = RETIRED_EXTS.map((e) => k + e).filter((n) => isFile(path.join(parked, n)));
    for (const n of found.length ? found : [`${k}.js`]) out.add(n);
  }
  return [...out].sort();
}

/** pack_ipa.py tachimanga_map: {Tachimanga source id: our source id} for adapters this pack carries (ids read from the built adapter). */
function tachimangaMap(privateDir: string, folder: string, names: readonly string[]): [string, string][] {
  const file = path.join(privateDir, 'manhwa', 'coverage_map.json');
  if (!isFile(file)) return [];
  const sources = readJson<{ sources?: Record<string, { ref?: string; route?: string }> }>(file).sources ?? {};
  const out: [string, string][] = [];
  for (const tmId of Object.keys(sources).sort()) {
    const e = sources[tmId];
    const ref = e && (e.route === 'js' || e.route === 'gallery') ? e.ref : undefined;
    if (!ref || !names.includes(`${ref}.js`)) continue;
    const code = readFileSync(path.join(folder, `${ref}.js`), 'utf8');
    const esc = ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const ids = [...code.matchAll(new RegExp(`['"](${esc}(?:-[a-z0-9_-]{1,40})?)['"]`, 'g'))].map((m) => m[1] as string);
    ids.sort((a, b) => Number(!a.endsWith('-manga')) - Number(!b.endsWith('-manga')) || a.length - b.length);
    if (ids[0]) out.push([tmId, ids[0]]);
  }
  return out;
}

/** JSON with object keys in the given order (Tachimanga ids are numeric strings: a plain object would reorder them). */
const orderedObject = (entries: readonly [string, string][]): string => `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join(',')}}`;

/**
 * Fingerprint of the private sources, the same rule as pack_ipa.py `private_fingerprint`: sha256 (first 24 hex) of the
 * sorted lines "<label> <sha256 of the file's bytes>" for every source file copied into the app file (by its place
 * there), plus the private inputs that decide the generated lists ("input:<path>"), plus the parked folders' file names
 * ("parked:<section>/<name> -").
 */
export function privateFingerprint(privateDir: string): string {
  const lines: string[] = [];
  const add = (label: string, file: string): void => void lines.push(`${label} ${sha256Hex(readFileSync(file))}`);
  const media = path.join(privateDir, 'media');
  for (const name of readJson<{ include: string[] }>(path.join(media, 'sources.json')).include) add(`${MEDIA_PREFIX}gallery-${name}`, path.join(media, name));
  if (isFile(path.join(media, 'genre-map.json'))) add(`${MEDIA_PREFIX}genre-map.json`, path.join(media, 'genre-map.json'));
  for (const s of SECTIONS) {
    const dist = path.join(privateDir, s.name, 'dist');
    for (const n of sortedNames(dist)) if (s.exts.some((e) => n.endsWith(e))) add(`${s.prefix}${n}`, path.join(dist, n));
  }
  for (const rel of ['media/sources.json', 'manga/parked/parked.json', 'anime/parked/parked.json', 'manhwa/coverage_map.json', 'media/icons/icons.json', 'manga/icons/icons.json', 'anime/icons/icons.json']) {
    const file = path.join(privateDir, ...rel.split('/'));
    if (isFile(file)) add(`input:${rel}`, file);
  }
  for (const section of ['media', 'manga', 'anime']) for (const n of sortedNames(path.join(privateDir, section, 'parked'))) lines.push(`parked:${section}/${n} -`);
  lines.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return sha256Hex(lines.join('\n')).slice(0, 24);
}

/** The private files pack_ipa.py puts at the app file's public/ root (not its public/core/ copies for builds ≤ 415), text only. */
export function privateFiles(privateDir: string): { files: Record<string, string>; privateId: string; counts: Record<string, number> } {
  const files: Record<string, string> = {};
  const media = path.join(privateDir, 'media');
  const cfg = readJson<{ include: string[]; parked?: Record<string, unknown> }>(path.join(media, 'sources.json'));
  const listed = cfg.include.map((name) => {
    const file = path.join(media, name);
    if (!isFile(file)) throw new Error(`Listed source missing: ${name}`);
    return { name: `gallery-${name}`, file };
  });
  files[`${MEDIA_PREFIX}index.json`] = JSON.stringify(listed.map((l) => l.name));
  const listedNames = new Set(listed.map((l) => l.name));
  const gone = Object.keys(cfg.parked ?? {})
    .map((k) => `gallery-${k.endsWith('.js') ? k : `${k}.js`}`)
    .sort();
  files[`${MEDIA_PREFIX}retired.json`] = JSON.stringify(gone.filter((g) => !listedNames.has(g)));
  for (const l of listed) files[`${MEDIA_PREFIX}${l.name}`] = readFileSync(l.file, 'utf8');
  const gm = path.join(media, 'genre-map.json');
  if (isFile(gm)) files[`${MEDIA_PREFIX}genre-map.json`] = readFileSync(gm, 'utf8');
  const counts: Record<string, number> = { gallery: listed.length };
  const mediaIcons = iconMap(privateDir, 'media', new Set(cfg.include.map((n) => n.replace(/\.[^.]*$/, ''))));
  if (Object.keys(mediaIcons).length) files[`${MEDIA_PREFIX}icons.json`] = JSON.stringify({ version: 1, icons: mediaIcons });
  for (const s of SECTIONS) {
    const dist = path.join(privateDir, s.name, 'dist');
    const names = sortedNames(dist).filter((n) => s.exts.some((e) => n.endsWith(e)));
    files[`${s.prefix}index.json`] = JSON.stringify(names);
    files[`${s.prefix}retired.json`] = JSON.stringify(retiredNames(privateDir, s.name).filter((r) => !names.includes(r)));
    for (const n of names) files[`${s.prefix}${n}`] = readFileSync(path.join(dist, n), 'utf8');
    if (s.name === 'manga') files[`${s.prefix}tachimanga-map.json`] = `{"version":1,"sources":${orderedObject(tachimangaMap(privateDir, dist, names))}}`;
    const icons = iconMap(privateDir, s.name, new Set(names.map((n) => n.split('.')[0] as string)));
    if (Object.keys(icons).length) files[`${s.prefix}icons.json`] = JSON.stringify({ version: 1, icons });
    counts[s.name] = names.length;
  }
  const privateId = privateFingerprint(privateDir);
  files[PACK_ID_FILE] = JSON.stringify({ version: 1, privateId });
  return { files, privateId, counts };
}

// ---- the key ----

/** The LAN private key (PKCS#8 PEM). Made when missing; it must belong to OTA_LAN_PUBLIC_KEY (the app's copy). */
export function loadLanKey(keyFile: string, appKey: string = OTA_LAN_PUBLIC_KEY): string {
  if (!existsSync(keyFile)) {
    mkdirSync(path.dirname(keyFile), { recursive: true });
    const k = generate();
    writeFileSync(keyFile, k.privatePem, { mode: 0o600, flag: 'wx' });
    throw new Error(`Made a new LAN signing key at ${keyFile}. Put this public key into src/core/ota/public-key.ts (OTA_LAN_PUBLIC_KEY) and ship it in an app build first:\n  ${k.publicRawBase64}`);
  }
  const pem = readFileSync(keyFile, 'utf8');
  const der = createPublicKey(createPrivateKey(pem)).export({ type: 'spki', format: 'der' });
  const pub = der.subarray(der.length - 32).toString('base64');
  if (pub !== appKey) throw new Error(`${keyFile} is not the key of OTA_LAN_PUBLIC_KEY in src/core/ota/public-key.ts (its public key is ${pub})`);
  return pem;
}

// ---- the update ----

export interface LanUpdate {
  manifest: Manifest;
  pack: string;
  packName: string;
}

const stampOf = (iso: string): string => iso.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').replace('T', '-');

/** Signed manifest + pack from a personal web build and the private files. */
export function makeLanUpdate(opts: { www: string; extra: Record<string, string>; privateId: string; privateKeyPem: string; notes?: string; appKey?: string }): LanUpdate {
  const info = JSON.parse(readFileSync(path.join(opts.www, 'build-info.json'), 'utf8')) as { version: string; hash: string; time: string; flavor: string; sourceId?: string };
  if (info.flavor !== 'personal') throw new Error('private updates are for the personal flavor only');
  const files = { ...readWww(opts.www) };
  for (const [rel, text] of Object.entries(opts.extra)) {
    if (files[rel] !== undefined) throw new Error(`private file ${rel} would replace a web build file`);
    files[rel] = text;
  }
  const pack = packFiles(files);
  const stamp = stampOf(info.time);
  const packName = `web-pc-${stamp}.json`;
  const unsigned: Omit<Manifest, 'signature'> = {
    format: MANIFEST_FORMAT,
    id: `${info.version}_pc-${stamp}`.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80),
    version: info.version,
    build: `pc ${info.hash}`.slice(0, 60),
    builtAt: info.time,
    flavor: 'personal',
    nativeLevel: NATIVE_LEVEL,
    pack: { url: packName, sha256: sha256Hex(Buffer.from(pack, 'utf8')), size: Buffer.byteLength(pack, 'utf8') },
    ...(opts.notes ? { notes: opts.notes.slice(0, 2000) } : {}),
    ...(info.sourceId ? { sourceId: `${info.sourceId}+${opts.privateId}` } : {}),
  };
  const manifest = signManifest(unsigned, opts.privateKeyPem);
  if (!verifiesWithAppKey(manifest, opts.appKey ?? OTA_LAN_PUBLIC_KEY)) throw new Error('the signed manifest does not verify with OTA_LAN_PUBLIC_KEY');
  return { manifest, pack, packName };
}

const writeAtomic = (file: string, data: string | Buffer): void => {
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
};

/** Pack, its .gz, then the manifest (each temp + rename: the server never serves a half-written file); keeps `keep` packs. */
export function writeLanUpdate(out: string, u: LanUpdate, keep = 3): { raw: number; gz: number } {
  mkdirSync(out, { recursive: true });
  const raw = Buffer.from(u.pack, 'utf8');
  const gz = gzipSync(raw, { level: 9 });
  writeAtomic(path.join(out, u.packName), raw);
  writeAtomic(path.join(out, `${u.packName}.gz`), gz);
  writeAtomic(path.join(out, 'manifest.json'), `${JSON.stringify(u.manifest, null, 2)}\n`);
  const packs = readdirSync(out)
    .filter((n) => /^web-pc-[\w-]+\.json$/.test(n) && n !== u.packName)
    .map((n) => ({ n, t: statSync(path.join(out, n)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  for (const { n } of packs.slice(Math.max(0, keep - 1))) {
    rmSync(path.join(out, n), { force: true });
    rmSync(path.join(out, `${n}.gz`), { force: true });
  }
  for (const n of readdirSync(out)) if (n.includes('.tmp-')) rmSync(path.join(out, n), { force: true });
  return { raw: raw.length, gz: gz.length };
}

if (import.meta.main) {
  const arg = (n: string): string | undefined => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const began = performance.now();
  const ms = (): string => `${((performance.now() - began) / 1000).toFixed(1)} s`;
  try {
    const key = loadLanKey(path.resolve(arg('key') ?? DEFAULT_KEY));
    const privateDir = path.resolve(arg('private') ?? DEFAULT_PRIVATE);
    let www = arg('www');
    let temp: string | null = null;
    if (!www) {
      const { buildAll } = await import('./build.ts');
      temp = mkdtempSync(path.join(tmpdir(), 'tachinovel-ota-lan-'));
      www = path.join(temp, 'www');
      const { info, sizes } = await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
      const over = sizes.filter((s) => s.budgetKB !== undefined && s.kb > s.budgetKB);
      if (over.length) throw new Error(`Size budget exceeded: ${over.map((s) => `${s.file} ${s.kb.toFixed(1)}/${s.budgetKB} KB`).join(', ')}`);
      console.log(`built ${info.version} (${info.hash}) in ${ms()}`);
    }
    const priv = privateFiles(privateDir);
    const notes = arg('notes');
    const update = makeLanUpdate({ www: path.resolve(www), extra: priv.files, privateId: priv.privateId, privateKeyPem: key, ...(notes ? { notes } : {}) });
    const out = path.resolve(arg('out') ?? DEFAULT_OUT);
    const keep = Math.max(1, Number(arg('keep') ?? 3) || 3);
    const sizes = writeLanUpdate(out, update, keep);
    if (temp) rmSync(temp, { recursive: true, force: true });
    const sources = Object.entries(priv.counts).map(([k, n]) => `${n} ${k}`).join(', ');
    console.log(
      `private update ${update.manifest.id}: pack ${(sizes.raw / 1e6).toFixed(2)} MB raw, ${(sizes.gz / 1e6).toFixed(2)} MB gzip; sources ${sources}; ` +
        `native level ${update.manifest.nativeLevel}; written to ${out} in ${ms()}`,
    );
  } catch (err) {
    console.error(`ota:lan: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
