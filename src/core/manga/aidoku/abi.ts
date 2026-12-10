/**
 * Aidoku source ABI structs (aidoku-rs `structs`, MIT) in postcard form, mapped to and from our contract.ts model.
 * Field order follows the aidoku-rs serde structs; Aidoku dates are Unix seconds, ours are milliseconds.
 */
import type {
  MangaChapter,
  MangaContentRating,
  MangaEntry,
  MangaFilter,
  MangaFilterValue,
  MangaListing,
  MangaPage,
  MangaPageResult,
  MangaStatus,
  MangaViewer,
} from '../contract.ts';
import { PostcardError, type Reader, type Writer } from './postcard.ts';

const STATUS: readonly MangaStatus[] = ['unknown', 'ongoing', 'completed', 'cancelled', 'hiatus'];
const RATING: readonly MangaContentRating[] = ['unknown', 'safe', 'suggestive', 'nsfw'];
const VIEWER: readonly MangaViewer[] = ['unknown', 'ltr', 'rtl', 'vertical', 'webtoon'];

const at = <T>(list: readonly T[], i: number, fallback: T): T => list[i] ?? fallback;
const idx = <T>(list: readonly T[], v: T | undefined): number => Math.max(0, v === undefined ? 0 : list.indexOf(v));

function put<T extends object, K extends keyof T>(o: T, k: K, v: T[K] | undefined): void {
  if (v !== undefined) o[k] = v;
}

// ---- Chapter ----

export function writeChapter(w: Writer, c: MangaChapter): void {
  w.str(c.key)
    .option(c.title, (w2, v) => w2.str(v))
    .option(c.number, (w2, v) => w2.f32(v))
    .option(c.volume, (w2, v) => w2.f32(v))
    .option(c.date, (w2, v) => w2.i64(Math.floor(v / 1000)))
    .option(c.scanlators, (w2, v) => w2.strings(v))
    .option(c.url, (w2, v) => w2.str(v))
    .option(c.language, (w2, v) => w2.str(v))
    .option(c.thumbnail, (w2, v) => w2.str(v))
    .bool(c.locked === true);
}

const round = (f: number): number => Math.round(f * 1000) / 1000;

export function readChapter(r: Reader): MangaChapter {
  const c: MangaChapter = { key: r.str() };
  put(c, 'title', r.option((x) => x.str()));
  put(c, 'number', r.option((x) => round(x.f32())));
  put(c, 'volume', r.option((x) => round(x.f32())));
  put(c, 'date', r.option((x) => x.i64() * 1000));
  put(c, 'scanlators', r.option((x) => x.strings()));
  put(c, 'url', r.option((x) => x.str()));
  put(c, 'language', r.option((x) => x.str()));
  put(c, 'thumbnail', r.option((x) => x.str()));
  if (r.bool()) c.locked = true;
  return c;
}

// ---- Manga ----

export interface AidokuManga extends MangaEntry {
  chapters?: MangaChapter[];
}

export function writeManga(w: Writer, m: AidokuManga): void {
  w.str(m.key)
    .str(m.title)
    .option(m.cover, (w2, v) => w2.str(v))
    .option(m.artists, (w2, v) => w2.strings(v))
    .option(m.authors, (w2, v) => w2.strings(v))
    .option(m.description, (w2, v) => w2.str(v))
    .option(m.url, (w2, v) => w2.str(v))
    .option(m.tags, (w2, v) => w2.strings(v))
    .varint(idx(STATUS, m.status))
    .varint(idx(RATING, m.contentRating))
    .varint(idx(VIEWER, m.viewer))
    .varint(0) // update_strategy: Always
    .option(null, () => undefined) // next_update_time
    .option(m.chapters, (w2, v) => w2.seq(v, writeChapter));
}

export function readManga(r: Reader): AidokuManga {
  const m: AidokuManga = { key: r.str(), title: r.str() };
  put(m, 'cover', r.option((x) => x.str()));
  put(m, 'artists', r.option((x) => x.strings()));
  put(m, 'authors', r.option((x) => x.strings()));
  put(m, 'description', r.option((x) => x.str()));
  put(m, 'url', r.option((x) => x.str()));
  put(m, 'tags', r.option((x) => x.strings()));
  m.status = at(STATUS, r.varint(), 'unknown');
  m.contentRating = at(RATING, r.varint(), 'unknown');
  m.viewer = at(VIEWER, r.varint(), 'unknown');
  r.varint(); // update_strategy
  r.option((x) => x.i64()); // next_update_time
  put(m, 'chapters', r.option((x) => x.seq(readChapter)));
  return m;
}

export function readMangaPageResult(r: Reader): MangaPageResult {
  const entries = r.seq(readManga).map(({ chapters: _c, ...e }) => e);
  return { entries, hasNextPage: r.bool() };
}

// ---- Page ----

export function readPage(r: Reader, index: number): MangaPage {
  const variant = r.varint();
  const page: MangaPage = { index };
  if (variant === 0) {
    page.url = r.str();
    put(page, 'context', r.option((x) => x.map()));
  } else if (variant === 1) page.text = r.str();
  else if (variant === 2) {
    r.i32(); // ImageRef rid: raw images (canvas) are not supported yet
    page.text = 'This page is an image the source drew itself, which this app version cannot show yet.';
  } else if (variant === 3) {
    const url = r.str();
    const file = r.str();
    page.text = `This page is inside an archive (${file}) at ${url}, which this app version cannot open yet.`;
  } else throw new PostcardError(`Unknown page kind ${variant}`);
  r.option((x) => x.str()); // thumbnail
  const hasDescription = r.bool();
  const description = r.option((x) => x.str());
  if (hasDescription && description && !page.text) page.text = description;
  return page;
}

export function writePage(w: Writer, p: MangaPage): void {
  if (p.url !== undefined) w.varint(0).str(p.url).option(p.context, (w2, v) => w2.map(v));
  else w.varint(1).str(p.text ?? '');
  w.u8(0).bool(false).u8(0);
}

export function readPages(r: Reader): MangaPage[] {
  const n = r.varint();
  const out: MangaPage[] = [];
  for (let i = 0; i < n; i++) out.push(readPage(r, i));
  return out;
}

// ---- Listing ----

export function writeListing(w: Writer, l: MangaListing): void {
  w.str(l.id)
    .str(l.name)
    .varint(l.kind === 'list' ? 1 : 0);
}

export function readListing(r: Reader): MangaListing {
  const id = r.str();
  const name = r.str();
  return { id, name, ...(r.varint() === 1 ? { kind: 'list' as const } : {}) };
}

// ---- FilterValue ----

export function writeFilterValue(w: Writer, f: MangaFilterValue): void {
  switch (f.type) {
    case 'text':
      w.varint(0).str(f.id).str(f.value);
      return;
    case 'sort':
      w.varint(1).str(f.id).i32(f.index).bool(f.ascending);
      return;
    case 'check':
      w.varint(2).str(f.id).i32(f.value);
      return;
    case 'select':
      w.varint(3).str(f.id).str(f.value);
      return;
    case 'multi-select':
      w.varint(4).str(f.id).strings(f.included).strings(f.excluded);
      return;
    case 'range':
      w.varint(5)
        .str(f.id)
        .option(f.from, (w2, v) => w2.f32(v))
        .option(f.to, (w2, v) => w2.f32(v));
      return;
  }
}

export function readFilterValue(r: Reader): MangaFilterValue {
  const v = r.varint();
  const id = r.str();
  switch (v) {
    case 0:
      return { type: 'text', id, value: r.str() };
    case 1:
      return { type: 'sort', id, index: r.i32(), ascending: r.bool() };
    case 2:
      return { type: 'check', id, value: r.i32() };
    case 3:
      return { type: 'select', id, value: r.str() };
    case 4:
      return { type: 'multi-select', id, included: r.strings(), excluded: r.strings() };
    case 5: {
      const out: MangaFilterValue = { type: 'range', id };
      put(out, 'from', r.option((x) => x.f32()));
      put(out, 'to', r.option((x) => x.f32()));
      return out;
    }
    default:
      throw new PostcardError(`Unknown filter value kind ${v}`);
  }
}

// ---- Filter (get_filters result) ----

export function readFilter(r: Reader): MangaFilter {
  const id = r.option((x) => x.str()) ?? '';
  const title = r.option((x) => x.str());
  r.option((x) => x.bool()); // hide_from_header
  const type = r.str();
  const base = { id, ...(title !== undefined ? { title } : {}) };
  const optBool = (): boolean => r.option((x) => x.bool()) ?? false;
  switch (type) {
    case 'text': {
      const placeholder = r.option((x) => x.str());
      return { type, ...base, ...(placeholder !== undefined ? { placeholder } : {}) };
    }
    case 'sort': {
      const canAscend = optBool();
      const options = r.strings();
      const def = r.option((x) => ({ index: x.i32(), ascending: x.bool() }));
      return { type, ...base, canAscend, options, ...(def ? { default: def } : {}) };
    }
    case 'check': {
      const name = r.option((x) => x.str());
      const canExclude = optBool();
      const def = r.option((x) => x.bool());
      return { type, ...base, canExclude, ...(name !== undefined ? { name } : {}), ...(def !== undefined ? { default: def } : {}) };
    }
    case 'select': {
      const isGenre = optBool();
      optBool(); // uses_tag_style
      const options = r.strings();
      const ids = r.option((x) => x.strings());
      const def = r.option((x) => x.str());
      return { type, ...base, isGenre, options, ...(ids ? { ids } : {}), ...(def !== undefined ? { default: def } : {}) };
    }
    case 'multi-select': {
      const isGenre = optBool();
      const canExclude = optBool();
      optBool(); // uses_tag_style
      const options = r.strings();
      const ids = r.option((x) => x.strings());
      const inc = r.option((x) => x.strings());
      const exc = r.option((x) => x.strings());
      return { type, ...base, isGenre, canExclude, options, ...(ids ? { ids } : {}), ...(inc ? { defaultIncluded: inc } : {}), ...(exc ? { defaultExcluded: exc } : {}) };
    }
    case 'note':
      return { type, id, text: r.str() };
    case 'range': {
      const min = r.option((x) => x.f32());
      const max = r.option((x) => x.f32());
      const decimal = optBool();
      return { type, ...base, decimal, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) };
    }
    default:
      throw new PostcardError(`Unknown filter type ${type}`);
  }
}

/** filters.json (camelCase per the aidoku-rs schema; snake_case accepted too). Unknown entries are skipped. */
export function filtersFromJson(json: unknown): MangaFilter[] {
  const list = Array.isArray(json) ? json : [];
  const out: MangaFilter[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const o = raw as Record<string, unknown>;
    const g = (camel: string, snake: string): unknown => o[camel] ?? o[snake];
    const s = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
    const b = (v: unknown): boolean => v === true;
    const ss = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined);
    const id = s(o.id) ?? s(o.title) ?? '';
    const title = s(o.title);
    const base = { id, ...(title !== undefined ? { title } : {}) };
    switch (o.type) {
      case 'text': {
        const placeholder = s(o.placeholder);
        out.push({ type: 'text', ...base, ...(placeholder ? { placeholder } : {}) });
        break;
      }
      case 'sort': {
        const d = o.default as { index?: unknown; ascending?: unknown } | undefined;
        out.push({
          type: 'sort',
          ...base,
          canAscend: b(g('canAscend', 'can_ascend')),
          options: ss(o.options) ?? [],
          ...(d && typeof d.index === 'number' ? { default: { index: d.index, ascending: d.ascending === true } } : {}),
        });
        break;
      }
      case 'check': {
        const name = s(o.name);
        out.push({ type: 'check', ...base, canExclude: b(g('canExclude', 'can_exclude')), ...(name ? { name } : {}), ...(typeof o.default === 'boolean' ? { default: o.default } : {}) });
        break;
      }
      case 'select': {
        const ids = ss(o.ids);
        out.push({ type: 'select', ...base, isGenre: b(g('isGenre', 'is_genre')), options: ss(o.options) ?? [], ...(ids ? { ids } : {}), ...(s(o.default) ? { default: s(o.default) } : {}) });
        break;
      }
      case 'multi-select': {
        const ids = ss(o.ids);
        const inc = ss(g('defaultIncluded', 'default_included'));
        const exc = ss(g('defaultExcluded', 'default_excluded'));
        out.push({
          type: 'multi-select',
          ...base,
          isGenre: b(g('isGenre', 'is_genre')),
          canExclude: b(g('canExclude', 'can_exclude')),
          options: ss(o.options) ?? [],
          ...(ids ? { ids } : {}),
          ...(inc ? { defaultIncluded: inc } : {}),
          ...(exc ? { defaultExcluded: exc } : {}),
        });
        break;
      }
      case 'note':
        out.push({ type: 'note', id: id || 'note', text: s(o.text) ?? '' });
        break;
      case 'range':
        out.push({
          type: 'range',
          ...base,
          decimal: b(o.decimal),
          ...(typeof o.min === 'number' ? { min: o.min } : {}),
          ...(typeof o.max === 'number' ? { max: o.max } : {}),
        });
        break;
      default:
    }
  }
  return out;
}
