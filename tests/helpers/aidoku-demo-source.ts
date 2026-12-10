/**
 * A demo Aidoku source, hand-assembled (tests/helpers/wasm-builder.ts), against the FAKE site https://manga.test that
 * tests serve from memory (never a real site). It uses the ABI the way real aidoku-rs sources do: request descriptors
 * (net), HTML descriptors (html), string buffers (std), parse_date, set_rate_limit, postcard results with the
 * [len][cap] header. Fake site pages:
 *   /search?page=N&q=Q   and  /list/<id>?page=N : <div class="manga" data-key data-title data-cover>…, <a class="next">
 *   /manga/<key> : h1, img.cover[src], .author, .desc, .tag…, .completed?, .chapter[data-key][data-date].locked?
 *   /chapter/<key> : img.page[src]…
 * A non-200 page makes the call fail with the Request error code (-3).
 */
import { deflateRawSync } from 'node:zlib';
import { type Token, WasmBuilder } from './wasm-builder.ts';

const SCR = 2048;
const LST = 4096;
const DATEBUF = 12288;
const OUT = 65536;

export function demoSourceWasm(): Uint8Array {
  const b = new WasmBuilder(2);
  b.import('env', 'print', ['i32', 'i32'])
    .import('std', 'buffer_len', ['i32'], ['i32'])
    .import('std', 'read_buffer', ['i32', 'i32', 'i32'], ['i32'])
    .import('std', 'destroy', ['i32'])
    .import('std', 'parse_date', ['i32', 'i32', 'i32', 'i32', 'i32', 'i32', 'i32', 'i32'], ['f64'])
    .import('net', 'init', ['i32'], ['i32'])
    .import('net', 'set_url', ['i32', 'i32', 'i32'], ['i32'])
    .import('net', 'send', ['i32'], ['i32'])
    .import('net', 'get_status_code', ['i32'], ['i32'])
    .import('net', 'html', ['i32'], ['i32'])
    .import('net', 'set_rate_limit', ['i32', 'i32', 'i32'])
    .import('html', 'select', ['i32', 'i32', 'i32'], ['i32'])
    .import('html', 'select_first', ['i32', 'i32', 'i32'], ['i32'])
    .import('html', 'size', ['i32'], ['i32'])
    .import('html', 'get', ['i32', 'i32'], ['i32'])
    .import('html', 'attr', ['i32', 'i32', 'i32'], ['i32'])
    .import('html', 'text', ['i32'], ['i32'])
    .import('html', 'has_class', ['i32', 'i32', 'i32'], ['i32'])
    // An import this host doesn't provide: must be stubbed (and only warned about if called).
    .import('js', 'context_create', [], ['i32'])
    .global('p', OUT + 8)
    .global('s', SCR);

  const s = (t: string): Token[] => b.str(t);
  const wb = (...push: Token[]): Token[] => [...push, 'call', '$wb'];

  b.func('wb', [['v', 'i32']], [], [], ['global.get', 'p', 'local.get', 'v', 'i32.store8', 0, 'global.get', 'p', 'i32.const', 1, 'i32.add', 'global.set', 'p']);
  b.func('wvar', [['n', 'i32']], [], [['b', 'i32']], [
    'block', 'loop',
    'local.get', 'n', 'i32.const', 0x7f, 'i32.and', 'local.set', 'b',
    'local.get', 'n', 'i32.const', 7, 'i32.shr_u', 'local.tee', 'n',
    'i32.eqz', 'br_if', 1,
    'local.get', 'b', 'i32.const', 0x80, 'i32.or', 'call', '$wb',
    'br', 0,
    'end', 'end',
    'local.get', 'b', 'call', '$wb',
  ]);
  b.func('wi64', [['v', 'i64']], [], [['z', 'i64'], ['b', 'i32']], [
    'local.get', 'v', 'i64.const', 1, 'i64.shl', 'local.get', 'v', 'i64.const', 63, 'i64.shr_s', 'i64.xor', 'local.set', 'z',
    'block', 'loop',
    'local.get', 'z', 'i64.const', 0x7f, 'i64.and', 'i32.wrap_i64', 'local.set', 'b',
    'local.get', 'z', 'i64.const', 7, 'i64.shr_u', 'local.tee', 'z',
    'i64.eqz', 'br_if', 1,
    'local.get', 'b', 'i32.const', 0x80, 'i32.or', 'call', '$wb',
    'br', 0,
    'end', 'end',
    'local.get', 'b', 'call', '$wb',
  ]);
  b.func('wf32', [['x', 'f32']], [], [], ['global.get', 'p', 'local.get', 'x', 'f32.store', 0, 'global.get', 'p', 'i32.const', 4, 'i32.add', 'global.set', 'p']);
  // A string descriptor as a postcard string (a missing one as ''); the descriptor is freed.
  b.func('wstr', [['rid', 'i32']], [], [['len', 'i32']], [
    'local.get', 'rid', 'i32.const', 0, 'i32.lt_s', 'if', 'i32.const', 0, 'call', '$wvar', 'return', 'end',
    'local.get', 'rid', 'call', 'std.buffer_len', 'local.tee', 'len', 'call', '$wvar',
    'local.get', 'rid', 'global.get', 'p', 'local.get', 'len', 'call', 'std.read_buffer', 'drop',
    'global.get', 'p', 'local.get', 'len', 'i32.add', 'global.set', 'p',
    'local.get', 'rid', 'call', 'std.destroy',
  ]);
  b.func('wopt', [['rid', 'i32']], [], [], [
    'local.get', 'rid', 'i32.const', 0, 'i32.lt_s', 'if', 'i32.const', 0, 'call', '$wb', 'return', 'end',
    ...wb('i32.const', 1), 'local.get', 'rid', 'call', '$wstr',
  ]);
  const copyTo = (cursor: string): Token[] => [
    'i32.const', 0, 'local.set', 'i',
    'block', 'loop',
    'local.get', 'i', 'local.get', 'len', 'i32.ge_u', 'br_if', 1,
    'global.get', cursor, 'local.get', 'i', 'i32.add',
    'local.get', 'ptr', 'local.get', 'i', 'i32.add', 'i32.load8_u', 0,
    'i32.store8', 0,
    'local.get', 'i', 'i32.const', 1, 'i32.add', 'local.set', 'i',
    'br', 0,
    'end', 'end',
    'global.get', cursor, 'local.get', 'len', 'i32.add', 'global.set', cursor,
  ];
  b.func('wraw', [['ptr', 'i32'], ['len', 'i32']], [], [['i', 'i32']], copyTo('p'));
  b.func('sraw', [['ptr', 'i32'], ['len', 'i32']], [], [['i', 'i32']], copyTo('s'));
  b.func('srid', [['rid', 'i32']], [], [['len', 'i32']], [
    'local.get', 'rid', 'call', 'std.buffer_len', 'local.set', 'len',
    'local.get', 'rid', 'global.get', 's', 'local.get', 'len', 'call', 'std.read_buffer', 'drop',
    'global.get', 's', 'local.get', 'len', 'i32.add', 'global.set', 's',
    'local.get', 'rid', 'call', 'std.destroy',
  ]);
  b.func('sint', [['n', 'i32']], [], [['d', 'i32']], [
    'i32.const', 1, 'local.set', 'd',
    'block', 'loop',
    'local.get', 'd', 'i32.const', 10, 'i32.mul', 'local.get', 'n', 'i32.gt_s', 'br_if', 1,
    'local.get', 'd', 'i32.const', 10, 'i32.mul', 'local.set', 'd',
    'br', 0,
    'end', 'end',
    'block', 'loop',
    'global.get', 's', 'local.get', 'n', 'local.get', 'd', 'i32.div_u', 'i32.const', 10, 'i32.rem_u', 'i32.const', 48, 'i32.add', 'i32.store8', 0,
    'global.get', 's', 'i32.const', 1, 'i32.add', 'global.set', 's',
    'local.get', 'd', 'i32.const', 10, 'i32.div_u', 'local.tee', 'd', 'i32.eqz', 'br_if', 1,
    'br', 0,
    'end', 'end',
  ]);
  // A postcard struct argument whose first field is a short string key: buffer → LST, key → scratch URL.
  b.func('argkey', [['rid', 'i32']], [], [], [
    'local.get', 'rid', 'i32.const', LST, 'local.get', 'rid', 'call', 'std.buffer_len', 'call', 'std.read_buffer', 'drop',
    'i32.const', LST + 1, 'i32.const', LST, 'i32.load8_u', 0, 'call', '$sraw',
  ]);
  // GET the scratch URL; the page's HTML descriptor, or -1 when the status isn't 200.
  b.func('fetch', [], ['i32'], [['rid', 'i32']], [
    'i32.const', 0, 'call', 'net.init', 'local.set', 'rid',
    'local.get', 'rid', 'i32.const', SCR, 'global.get', 's', 'i32.const', SCR, 'i32.sub', 'call', 'net.set_url', 'drop',
    'local.get', 'rid', 'call', 'net.send', 'drop',
    'local.get', 'rid', 'call', 'net.get_status_code', 'i32.const', 200, 'i32.ne', 'if', 'i32.const', -1, 'return', 'end',
    'local.get', 'rid', 'call', 'net.html',
  ]);
  b.func('finish', [], ['i32'], [], [
    'i32.const', OUT, 'global.get', 'p', 'i32.const', OUT, 'i32.sub', 'i32.store', 0,
    'i32.const', OUT, 'global.get', 'p', 'i32.const', OUT, 'i32.sub', 'i32.store', 4,
    'i32.const', OUT,
  ]);
  const begin: Token[] = ['i32.const', OUT + 8, 'global.set', 'p'];
  const sel = (doc: string, q: string): Token[] => ['local.get', doc, ...s(q), 'call', 'html.select'];
  const first = (doc: string, q: string): Token[] => ['local.get', doc, ...s(q), 'call', 'html.select_first'];
  const attr = (el: Token[], name: string): Token[] => [...el, ...s(name), 'call', 'html.attr'];
  const text = (el: Token[]): Token[] => [...el, 'call', 'html.text'];
  const each = (list: Token[], body: Token[]): Token[] => [
    ...list, 'local.set', 'list',
    'local.get', 'list', 'call', 'html.size', 'local.tee', 'n', 'call', '$wvar',
    'i32.const', 0, 'local.set', 'i',
    'block', 'loop',
    'local.get', 'i', 'local.get', 'n', 'i32.ge_s', 'br_if', 1,
    'local.get', 'list', 'local.get', 'i', 'call', 'html.get', 'local.set', 'el',
    ...body,
    'local.get', 'i', 'i32.const', 1, 'i32.add', 'local.set', 'i',
    'br', 0,
    'end', 'end',
  ];
  const loopLocals: [string, 'i32'][] = [['list', 'i32'], ['n', 'i32'], ['i', 'i32'], ['el', 'i32']];
  const zeros = (k: number): Token[] => Array.from({ length: k }, () => wb('i32.const', 0)).flat();

  b.func('write_list', [['doc', 'i32']], [], loopLocals, [
    ...each(sel('doc', '.manga'), [
      'local.get', 'el', ...s('data-key'), 'call', 'html.attr', 'call', '$wstr',
      'local.get', 'el', ...s('data-title'), 'call', 'html.attr', 'call', '$wstr',
      'local.get', 'el', ...s('abs:data-cover'), 'call', 'html.attr', 'call', '$wopt',
      // artists, authors, description, url, tags = None; status, rating, viewer, strategy = 0; next update, chapters = None
      ...zeros(11),
    ]),
    ...first('doc', '.next'), 'i32.const', 0, 'i32.ge_s', 'call', '$wb',
  ]);

  b.func('start', [], [], [], [...s('demo source started'), 'call', 'env.print', 'i32.const', 2, 'i32.const', 1, 'i32.const', 0, 'call', 'net.set_rate_limit'], true);
  b.func('free_result', [['ptr', 'i32']], [], [], [], true);
  const listBody = (urlTokens: Token[]): Token[] => [
    'i32.const', SCR, 'global.set', 's',
    ...urlTokens,
    'call', '$fetch', 'local.tee', 'doc', 'i32.const', 0, 'i32.lt_s', 'if', 'i32.const', -3, 'return', 'end',
    ...begin,
    'local.get', 'doc', 'call', '$write_list',
    'call', '$finish',
  ];
  b.func('get_search_manga_list', [['q', 'i32'], ['page', 'i32'], ['filters', 'i32']], ['i32'], [['doc', 'i32']], listBody([
    ...s('https://manga.test/search?page='), 'call', '$sraw',
    'local.get', 'page', 'call', '$sint',
    ...s('&q='), 'call', '$sraw',
    'local.get', 'q', 'i32.const', 0, 'i32.ge_s', 'if', 'local.get', 'q', 'call', '$srid', 'end',
  ]), true);
  b.func('get_manga_list', [['listing', 'i32'], ['page', 'i32']], ['i32'], [['doc', 'i32']], listBody([
    ...s('https://manga.test/list/'), 'call', '$sraw',
    'local.get', 'listing', 'call', '$argkey',
    ...s('?page='), 'call', '$sraw',
    'local.get', 'page', 'call', '$sint',
  ]), true);

  b.func('get_manga_update', [['manga', 'i32'], ['nd', 'i32'], ['nc', 'i32']], ['i32'], [['doc', 'i32'], ...loopLocals, ['dr', 'i32'], ['dl', 'i32'], ['d', 'f64']], [
    'i32.const', SCR, 'global.set', 's',
    ...s('https://manga.test/manga/'), 'call', '$sraw',
    'local.get', 'manga', 'call', '$argkey',
    'call', '$fetch', 'local.tee', 'doc', 'i32.const', 0, 'i32.lt_s', 'if', 'i32.const', -3, 'return', 'end',
    ...begin,
    // key (from the argument), title, cover
    'i32.const', LST, 'i32.load8_u', 0, 'call', '$wvar', 'i32.const', LST + 1, 'i32.const', LST, 'i32.load8_u', 0, 'call', '$wraw',
    ...text(first('doc', 'h1')), 'call', '$wstr',
    ...attr(first('doc', 'img.cover'), 'abs:src'), 'call', '$wopt',
    ...wb('i32.const', 0), // artists
    ...wb('i32.const', 1), 'i32.const', 1, 'call', '$wvar', ...text(first('doc', '.author')), 'call', '$wstr',
    ...wb('i32.const', 1), ...text(first('doc', '.desc')), 'call', '$wstr',
    ...wb('i32.const', 1), 'global.get', 's', 'i32.const', SCR, 'i32.sub', 'call', '$wvar', 'i32.const', SCR, 'global.get', 's', 'i32.const', SCR, 'i32.sub', 'call', '$wraw',
    ...wb('i32.const', 1), ...each(sel('doc', '.tag'), [...text(['local.get', 'el']), 'call', '$wstr']),
    // status: completed (2) when .completed exists, else ongoing (1)
    'i32.const', 1, ...first('doc', '.completed'), 'i32.const', 0, 'i32.ge_s', 'i32.add', 'call', '$wvar',
    ...wb('i32.const', 1), // content rating: safe
    ...wb('i32.const', 4), // viewer: webtoon
    ...zeros(2), // update strategy, next update time
    'local.get', 'nc', 'i32.eqz', 'if', ...wb('i32.const', 0), 'call', '$finish', 'return', 'end',
    ...wb('i32.const', 1),
    ...each(sel('doc', '.chapter'), [
      'local.get', 'el', ...s('data-key'), 'call', 'html.attr', 'call', '$wstr',
      ...wb('i32.const', 1), ...text(['local.get', 'el']), 'call', '$wstr',
      ...wb('i32.const', 1), 'local.get', 'n', 'local.get', 'i', 'i32.sub', 'f32.convert_i32_s', 'call', '$wf32',
      ...wb('i32.const', 0), // volume
      'local.get', 'el', ...s('data-date'), 'call', 'html.attr', 'local.tee', 'dr', 'i32.const', 0, 'i32.lt_s',
      'if', ...wb('i32.const', 0),
      'else',
      'local.get', 'dr', 'call', 'std.buffer_len', 'local.set', 'dl',
      'local.get', 'dr', 'i32.const', DATEBUF, 'local.get', 'dl', 'call', 'std.read_buffer', 'drop',
      'local.get', 'dr', 'call', 'std.destroy',
      'i32.const', DATEBUF, 'local.get', 'dl', ...s('yyyy-MM-dd'), 'i32.const', 0, 'i32.const', 0, ...s('UTC'), 'call', 'std.parse_date', 'local.set', 'd',
      'local.get', 'd', 'f64.const', 0, 'f64.lt',
      'if', ...wb('i32.const', 0), 'else', ...wb('i32.const', 1), 'local.get', 'd', 'i64.trunc_f64_s', 'call', '$wi64', 'end',
      'end',
      ...zeros(4), // scanlators, url, language, thumbnail
      'local.get', 'el', ...s('locked'), 'call', 'html.has_class', 'call', '$wb',
    ]),
    'call', '$finish',
  ], true);

  b.func('get_page_list', [['manga', 'i32'], ['chapter', 'i32']], ['i32'], [['doc', 'i32'], ...loopLocals], [
    'i32.const', SCR, 'global.set', 's',
    ...s('https://manga.test/chapter/'), 'call', '$sraw',
    'local.get', 'chapter', 'call', '$argkey',
    'call', '$fetch', 'local.tee', 'doc', 'i32.const', 0, 'i32.lt_s', 'if', 'i32.const', -3, 'return', 'end',
    ...begin,
    ...each(sel('doc', 'img.page'), [
      ...wb('i32.const', 0),
      'local.get', 'el', ...s('abs:src'), 'call', 'html.attr', 'call', '$wstr',
      ...zeros(4), // context, thumbnail, has_description, description
    ]),
    'call', '$finish',
  ], true);
  return b.build();
}

export const DEMO_SOURCE_JSON = {
  info: { id: 'test.demo', name: 'Demo Manga', version: 3, url: 'https://manga.test', languages: ['en'], contentRating: 0 },
  listings: [{ id: 'popular', name: 'Popular' }, { id: 'latest', name: 'Latest' }],
};

export const DEMO_FILTERS = [
  { type: 'text', id: 'author', title: 'Author', placeholder: 'Name' },
  { type: 'sort', id: 'sort', title: 'Sort', canAscend: true, options: ['Latest', 'Popular'], default: { index: 0, ascending: false } },
];

/** A zip archive (deflated entries) like Aidoku's .aix packages. */
export function makeZip(files: Record<string, Uint8Array | string>): Uint8Array {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(typeof content === 'string' ? new TextEncoder().encode(content) : content);
    const packed = deflateRawSync(data);
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6);
    head.writeUInt16LE(8, 8);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nameBytes.length, 26);
    local.push(head, nameBytes, packed);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(8, 10);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(packed.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBytes.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBytes);
    offset += head.length + nameBytes.length + packed.length;
  }
  const cdir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cdir.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...local, cdir, end]));
}

function crc32(b: Uint8Array): number {
  let c = ~0;
  for (const x of b) {
    c ^= x;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

export function demoAix(): Uint8Array {
  return makeZip({
    'Payload/source.json': JSON.stringify(DEMO_SOURCE_JSON),
    'Payload/filters.json': JSON.stringify(DEMO_FILTERS),
    'Payload/main.wasm': demoSourceWasm(),
    'Payload/icon.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  });
}

/** The fake site: pages by path (+query). Mutable so tests can add chapters. */
export function fakeSite(): { pages: Map<string, string>; status: Map<string, number>; requests: string[]; get(url: string): { status: number; body: string } } {
  const pages = new Map<string, string>();
  const status = new Map<string, number>();
  const requests: string[] = [];
  const card = (k: string, t: string): string => `<div class="manga" data-key="${k}" data-title="${t}" data-cover="/covers/${k}.webp"></div>`;
  pages.set('/search?page=1&q=moon', `<html><body>${card('moon-tower', 'Moon Tower')}${card('moon-sea', 'Moon &amp; Sea')}<a class="next" href="?page=2">Next</a></body></html>`);
  pages.set('/search?page=1&q=', `<html><body>${card('all-1', 'Everything One')}</body></html>`);
  pages.set('/list/popular?page=1', `<html><body>${card('pop-1', 'Popular One')}${card('pop-2', 'Popular Two')}${card('pop-3', 'Popular Three')}</body></html>`);
  pages.set('/list/popular?page=2', `<html><body>${card('pop-4', 'Popular Four')}</body></html>`);
  pages.set(
    '/manga/moon-tower',
    `<html><body><h1> Moon   Tower </h1><img class="cover" src="/covers/moon-tower-big.webp"><span class="author">Ann Writer</span>
<p class="desc">A tower on the moon.</p><a class="tag">Action</a><a class="tag">Fantasy</a>
<ul><li class="chapter" data-key="c3" data-date="2026-12-01">Chapter 3</li><li class="chapter locked" data-key="c2" data-date="2026-11-20">Chapter 2</li>
<li class="chapter" data-key="c1" data-date="bad date">Chapter 1</li></ul></body></html>`,
  );
  pages.set('/chapter/c3', `<html><body><img class="page" src="/img/c3/1.jpg"><img class="page" src="https://cdn.manga.test/c3/2.jpg"></body></html>`);
  status.set('/search?page=1&q=broken', 500);
  return {
    pages,
    status,
    requests,
    get(url: string) {
      requests.push(url);
      const path = url.replace(/^https:\/\/manga\.test/, '');
      const code = status.get(path) ?? (pages.has(path) ? 200 : 404);
      return { status: code, body: pages.get(path) ?? '<html><body>Not found</body></html>' };
    },
  };
}
