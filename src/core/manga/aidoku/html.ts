/**
 * The HTML side of the Aidoku `html` imports, on cheerio (bundled already for the gallery adapters). Aidoku's app uses
 * SwiftSoup (jsoup's API); this follows jsoup's meaning where it matters to sources: text() trims and collapses
 * whitespace, `abs:` attribute prefixes resolve against the base URL, list operations act on every element.
 * Reachable only from the lazy manga host bundle (cheerio stays out of core.js).
 */
import { load, type CheerioAPI } from 'cheerio/slim';
import type { AnyNode, Element } from 'domhandler';
import { URL } from '@v1/plugin-host/polyfills/url.ts';

export interface HtmlRef {
  $: CheerioAPI;
  nodes: AnyNode[];
  /** True for element lists (select, children, …); false for a single node or document. */
  list: boolean;
  base: string | null;
}

/** Aidoku node kinds (aidoku-rs html Kind). */
export const KIND = { unknown: 0, node: 1, text: 2, data: 3, comment: 4, element: 5, list: 6, document: 7 } as const;

/** domhandler's node type as a plain string (its ElementType enum isn't importable without a runtime dep). */
const typeOf = (n: AnyNode): string => `${n.type}`;
const isElement = (n: AnyNode): n is Element => typeOf(n) === 'tag' || typeOf(n) === 'script' || typeOf(n) === 'style';
const collapse = (s: string): string => s.replace(/\s+/g, ' ').trim();

export function parseDocument(html: string, base: string | null, fragment = false): HtmlRef {
  const $ = load(html, null, !fragment);
  return { $, nodes: [$.root()[0] as AnyNode], list: false, base };
}

export function resolveUrl(href: string, base: string | null): string {
  if (!href) return '';
  try {
    return base ? new URL(href, base).href : new URL(href).href;
  } catch {
    return '';
  }
}

export function kindOf(r: HtmlRef): number {
  if (r.list) return KIND.list;
  const n = r.nodes[0];
  if (!n) return KIND.unknown;
  if (typeOf(n) === 'root') return KIND.document;
  if (isElement(n)) return KIND.element;
  if (typeOf(n) === 'text') return KIND.text;
  if (typeOf(n) === 'comment') return KIND.comment;
  return KIND.node;
}

const wrap = (r: HtmlRef, nodes: AnyNode[], list: boolean): HtmlRef => ({ $: r.$, nodes, list, base: r.base });

/** CSS select under every node (throws on a bad query). */
export function select(r: HtmlRef, query: string): HtmlRef {
  return wrap(r, r.$(r.nodes).find(query).toArray(), true);
}

export function text(r: HtmlRef): string {
  return r.nodes
    .map((n) => collapse(r.$(n).text()))
    .filter(Boolean)
    .join(' ');
}

export function untrimmedText(r: HtmlRef): string {
  return r.$(r.nodes).text();
}

export function ownText(r: HtmlRef): string {
  const n = r.nodes[0];
  if (!n || !isElement(n)) return '';
  return collapse(
    n.children
      .filter((c) => typeOf(c) === 'text')
      .map((c) => (c as unknown as { data: string }).data)
      .join(''),
  );
}

/** jsoup data(): script/style contents, unprocessed. */
export function data(r: HtmlRef): string {
  return r.nodes
    .flatMap((n) => (isElement(n) ? n.children : []))
    .filter((c) => typeOf(c) === 'text')
    .map((c) => (c as unknown as { data: string }).data)
    .join('');
}

export function innerHtml(r: HtmlRef): string {
  return r.nodes.map((n) => r.$(n).html() ?? '').join('\n');
}

export function outerHtml(r: HtmlRef): string {
  return r.nodes.map((n) => r.$.html(n)).join('\n');
}

/** attr(name) of the first node that has it; `abs:name` resolves the value against the base URL. */
export function attr(r: HtmlRef, name: string): string | null {
  const abs = name.startsWith('abs:');
  const key = abs ? name.slice(4) : name;
  for (const n of r.nodes) {
    if (!isElement(n)) continue;
    const v = n.attribs[key];
    if (v !== undefined) return abs ? resolveUrl(v, r.base) : v;
  }
  return null;
}

export function hasAttr(r: HtmlRef, name: string): boolean {
  const key = name.startsWith('abs:') ? name.slice(4) : name;
  return r.nodes.some((n) => isElement(n) && n.attribs[key] !== undefined);
}

export function tagName(r: HtmlRef): string | null {
  const n = r.nodes[0];
  return n && isElement(n) ? n.name : null;
}

export function classNames(r: HtmlRef): string {
  return attr(r, 'class')?.trim() ?? '';
}

export function hasClass(r: HtmlRef, cls: string): boolean {
  return r.nodes.some((n) => isElement(n) && (n.attribs.class ?? '').split(/\s+/).includes(cls));
}

export function item(r: HtmlRef, i: number): HtmlRef | null {
  const n = r.nodes[i < 0 ? r.nodes.length + i : i];
  return n ? wrap(r, [n], false) : null;
}

export function parent(r: HtmlRef): HtmlRef | null {
  const p = r.nodes[0]?.parent;
  return p ? wrap(r, [p], false) : null;
}

export function children(r: HtmlRef): HtmlRef {
  return wrap(r, r.$(r.nodes).children().toArray(), true);
}

export function childNodes(r: HtmlRef): HtmlRef {
  return wrap(r, r.$(r.nodes).contents().toArray(), true);
}

export function siblings(r: HtmlRef): HtmlRef {
  return wrap(r, r.$(r.nodes.slice(0, 1)).siblings().toArray(), true);
}

export function next(r: HtmlRef): HtmlRef | null {
  const n = r.$(r.nodes.slice(0, 1)).next().toArray()[0];
  return n ? wrap(r, [n], false) : null;
}

export function previous(r: HtmlRef): HtmlRef | null {
  const n = r.$(r.nodes.slice(0, 1)).prev().toArray()[0];
  return n ? wrap(r, [n], false) : null;
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function unescapeHtml(s: string): string {
  return load(`<p>${s.replace(/</g, '&lt;')}</p>`, null, false)('p').text();
}

// ---- mutations (few sources use them; cheerio does the work) ----

export function setAttr(r: HtmlRef, key: string, value: string): void {
  r.$(r.nodes).attr(key, value);
}
export function removeAttr(r: HtmlRef, key: string): void {
  r.$(r.nodes).removeAttr(key);
}
export function setText(r: HtmlRef, value: string): void {
  r.$(r.nodes).text(value);
}
export function setHtml(r: HtmlRef, value: string): void {
  r.$(r.nodes).html(value);
}
export function prepend(r: HtmlRef, value: string): void {
  r.$(r.nodes).prepend(value);
}
export function append(r: HtmlRef, value: string): void {
  r.$(r.nodes).append(value);
}
export function addClass(r: HtmlRef, value: string): void {
  r.$(r.nodes).addClass(value);
}
export function removeClass(r: HtmlRef, value: string): void {
  r.$(r.nodes).removeClass(value);
}
export function remove(r: HtmlRef): void {
  r.$(r.nodes).remove();
}
