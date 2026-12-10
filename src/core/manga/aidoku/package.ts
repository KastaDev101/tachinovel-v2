/**
 * Aidoku source packages (.aix): a zip of Payload/main.wasm, Payload/source.json and optional filters.json,
 * settings.json, icon.png (aidoku-rs `aidoku package`). Only the 0.7+ ABI (the `register_source!` exports) is run;
 * legacy sources (exports such as `initialize`/`get_manga_listing`) are refused with a clear reason.
 */
import type { MangaFilter, MangaListing } from '../contract.ts';
import { utf8Decode } from '../../media/host.ts';
import { unzip } from '../zip.ts';
import { filtersFromJson } from './abi.ts';

export class AidokuPackageError extends Error {
  readonly code = 'INVALID_SOURCE';
}

export interface AidokuSourceJson {
  id: string;
  name: string;
  version: number;
  url?: string;
  urls?: string[];
  languages: string[];
  contentRating: 0 | 1 | 2;
  minAppVersion?: string;
  listings: MangaListing[];
}

export interface AidokuPackage {
  info: AidokuSourceJson;
  wasm: Uint8Array;
  filters: MangaFilter[];
  /** settings.json as parsed JSON (defaults are read from it), or null. */
  settings: unknown;
  /** icon.png as base64 data URL, or undefined. */
  icon?: string;
}

/** The Aidoku app versions whose ABI this host implements (sources asking for a newer app are refused). */
export const HOST_APP_VERSION = '0.7';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function parseJson(bytes: Uint8Array | undefined, name: string): unknown {
  if (!bytes) return null;
  try {
    return JSON.parse(utf8Decode(bytes)) as unknown;
  } catch {
    throw new AidokuPackageError(`${name} in the package is not valid JSON`);
  }
}

function versionNewer(a: string, b: string): boolean {
  const pa = a.split('.').map((x) => Number(x) || 0);
  const pb = b.split('.').map((x) => Number(x) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
}

/** source.json → AidokuSourceJson (the `info` object plus listings). */
export function parseSourceJson(json: unknown): AidokuSourceJson {
  if (!isObj(json) || !isObj(json.info)) throw new AidokuPackageError('source.json has no "info"');
  const i = json.info;
  const id = typeof i.id === 'string' ? i.id : '';
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(id)) throw new AidokuPackageError('source.json: "id" is missing or not a plain id');
  const name = typeof i.name === 'string' && i.name.trim() ? i.name.trim().slice(0, 80) : id;
  const version = typeof i.version === 'number' && Number.isInteger(i.version) ? i.version : 1;
  const languages = Array.isArray(i.languages) ? i.languages.filter((x): x is string => typeof x === 'string').slice(0, 50) : [];
  const rating = i.contentRating === 1 || i.contentRating === 2 ? i.contentRating : 0;
  const urls = Array.isArray(i.urls) ? i.urls.filter((x): x is string => typeof x === 'string' && /^https?:\/\//i.test(x)) : [];
  const url = typeof i.url === 'string' && /^https?:\/\//i.test(i.url) ? i.url : urls[0];
  const listings: MangaListing[] = (Array.isArray(json.listings) ? json.listings : []).flatMap((l): MangaListing[] => {
    if (typeof l === 'string') return [{ id: l, name: l }];
    if (isObj(l) && typeof l.id === 'string') return [{ id: l.id, name: typeof l.name === 'string' ? l.name : l.id, ...(l.kind === 1 ? { kind: 'list' as const } : {}) }];
    return [];
  });
  const minAppVersion = typeof i.minAppVersion === 'string' ? i.minAppVersion : undefined;
  if (minAppVersion && versionNewer(minAppVersion, HOST_APP_VERSION)) {
    throw new AidokuPackageError(`${name} needs Aidoku ${minAppVersion}; this app runs sources made for ${HOST_APP_VERSION}`);
  }
  return { id, name, version, ...(url ? { url } : {}), ...(urls.length ? { urls } : {}), languages, contentRating: rating, ...(minAppVersion ? { minAppVersion } : {}), listings };
}

export function bytesToBase64(bytes: Uint8Array): string {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let s = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    s += abc[(n >> 18) & 63]! + abc[(n >> 12) & 63]! + (i + 1 < bytes.length ? abc[(n >> 6) & 63]! : '=') + (i + 2 < bytes.length ? abc[n & 63]! : '=');
  }
  return s;
}

/** Reads an .aix (zip bytes). Files may sit under Payload/ (aidoku-rs) or at the top level. */
export function readAidokuPackage(zip: Uint8Array): AidokuPackage {
  const files = unzip(zip);
  const get = (name: string): Uint8Array | undefined => files.get(`Payload/${name}`) ?? files.get(name);
  const wasm = get('main.wasm');
  if (!wasm) throw new AidokuPackageError('The package has no Payload/main.wasm');
  const info = parseSourceJson(parseJson(get('source.json'), 'source.json'));
  const filters = filtersFromJson(parseJson(get('filters.json'), 'filters.json'));
  const settings = parseJson(get('settings.json'), 'settings.json');
  const icon = get('icon.png');
  return { info, wasm, filters, settings, ...(icon && icon.length < 512 * 1024 ? { icon: `data:image/png;base64,${bytesToBase64(icon)}` } : {}) };
}

/** settings.json defaults: every object with a string `key` and a `default` (walked recursively). */
export function settingsDefaults(settings: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const walk = (v: unknown, depth: number): void => {
    if (depth > 8) return;
    if (Array.isArray(v)) for (const x of v) walk(x, depth + 1);
    else if (isObj(v)) {
      if (typeof v.key === 'string' && 'default' in v) out[v.key] = v.default;
      for (const x of Object.values(v)) if (typeof x === 'object') walk(x, depth + 1);
    }
  };
  walk(settings, 0);
  return out;
}
