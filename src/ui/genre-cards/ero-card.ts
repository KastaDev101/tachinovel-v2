/**
 * ERO genres as picture cards (owner, 2026-12-12: "every genre tag should have like that rectangle pane preview,
 * there should never just be 'text'"): the HTML the ERO screens draw (main bundle, small). The genre-cards script
 * (www/ui-genre-cards.js: ero-art.ts + genre-cards.css) gives each card its colour (the genre's tone, the same in every
 * section), its look and, once it nears the screen, a picture of the genre's newest post (media.groupCover on the
 * genre's own group). Until that script has run a card is a plain placeholder of the same size. Used by the Genres
 * screen, a category's genres, a post's genres, search hits, Your Taste and the Hidden list. Every card carries
 * data-genre-card and data-genre-name; its tap stays the screen's own (the attributes the caller passes).
 */
import type { MediaGroupRef } from '../../core/media/contract.ts';
import { esc } from '../native/panel.ts';

export interface CardGenre {
  name: string;
  /** Where its picture comes from: the genre's group on its first source. */
  sources?: readonly { sourceId: string; group: MediaGroupRef }[] | undefined;
}

export interface CardOpts {
  /** The caller's attributes (its tap target: data-genre, data-gkey, ...). */
  attrs?: string;
  /** A line over the name ("3 sources"). */
  sub?: string;
  /** VoiceOver label; "<name>, genre[, sub]" by default. */
  label?: string;
  /** 'div' for a card that is not itself a button (Your Taste: it holds its own remove button). */
  tag?: 'button' | 'div';
  /** More HTML inside the card (a strength bar, a remove button). */
  extra?: string;
}

export function genreCard(g: CardGenre, o: CardOpts = {}): string {
  const src = g.sources?.[0];
  const art = src ? ` data-gart="${esc(JSON.stringify({ s: src.sourceId, g: { kind: src.group.kind, id: src.group.id, name: src.group.name } }))}"` : '';
  const tag = o.tag ?? 'button';
  const label = esc(o.label ?? `${g.name}, genre${o.sub ? `, ${o.sub}` : ''}`);
  const head = tag === 'button' ? `<button type="button" class="tn-m-gen tap tap-scale" aria-label="${label}"` : `<div class="tn-m-gen" role="group" aria-label="${label}"`;
  return `${head} ${o.attrs ?? ''} data-genre-card data-genre-name="${esc(g.name)}"><span class="tn-m-genart" aria-hidden="true"${art}></span>${o.sub ? `<i aria-hidden="true">${esc(o.sub)}</i>` : ''}<b aria-hidden="true">${esc(g.name)}</b>${o.extra ?? ''}</${tag}>`;
}

/** Placeholder cards while genres load (same size as the real ones). */
export const genreCardSkels = (n: number): string => '<span class="tn-m-gen skel" aria-hidden="true"></span>'.repeat(n);

/**
 * Until the genre-cards script has run: same size, no text (its CSS draws the card). Zero specificity (:where), so
 * the script's CSS wins whichever <style> comes later (the script may already be loaded by another section).
 */
export const GENRE_CARD_WAIT_CSS = `:where(.tn-m-gen){display:block;height:72px;border-radius:14px;overflow:hidden;color:transparent;background:var(--fill-3)}
:where(.tn-m-gens){display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:8px}
:where(.tn-m-genrow){display:flex;gap:10px;overflow-x:auto;margin:0 -16px;padding:12px 16px 2px}
:where(.tn-m-genrow>.tn-m-gen){flex:none;width:140px}`;
