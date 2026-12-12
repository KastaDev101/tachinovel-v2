/**
 * The discovery home's building blocks, shared by Manhwa › Browse and Anime › Browse (compiled into both lazy
 * scripts, tools/ui-chunk.ts): the featured hero carousel, a titled horizontal row of posters (skeletons while it
 * loads, hidden when it has nothing), and genre chips. Each section passes its own tile, so covers look the same as
 * everywhere else in that section. No per-source rows, no source names: the section merges sources before this.
 */
import './discover.css';
import type { ComponentChildren, VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Icon } from '@v1/ui/components/icon.tsx';

export interface HeroSlide {
  id: string;
  title: string;
  /** Wide art (16:9-ish); a portrait cover works too (cropped to its top). */
  art?: string | undefined;
  /** Small line above the title ("Trending now", "Continue E3"). */
  kicker?: string;
  /** "TV · 2026 · 12 eps". */
  meta?: string;
  playLabel: string;
  onPlay: () => void;
  onInfo: () => void;
}

function HeroArt({ src, eager }: { src?: string | undefined; eager: boolean }): VNode {
  const [failed, setFailed] = useState(false);
  return (
    <span class="dc-slide-art" aria-hidden="true">
      {src && !failed && (
        <img
          src={src}
          alt=""
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          draggable={false}
          onLoad={(e) => e.currentTarget.classList.add('is-loaded')}
          ref={(img) => {
            if (img?.complete && img.naturalWidth > 0) img.classList.add('is-loaded', 'no-fade');
          }}
          onError={() => setFailed(true)}
        />
      )}
    </span>
  );
}

/** The featured carousel at the top: big art, title, Play and Details. `null` = loading; `[]` = hidden. */
export function DiscoverHero(props: { slides: readonly HeroSlide[] | null; testId?: string }): VNode | null {
  const track = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  useEffect(() => setActive(0), [props.slides]);
  if (props.slides && props.slides.length === 0) return null;
  if (!props.slides)
    return (
      <section class="dc-hero" aria-busy="true" aria-label="Loading" data-testid={`${props.testId ?? 'discover-hero'}-loading`}>
        <div class="dc-hero-track">
          <div class="dc-slide is-skel">
            <span class="dc-slide-art skel" />
          </div>
        </div>
      </section>
    );
  const slides = props.slides;
  const onScroll = (): void => {
    const el = track.current;
    if (!el || el.clientWidth === 0) return;
    const i = Math.round(el.scrollLeft / el.clientWidth);
    if (i !== active) setActive(Math.max(0, Math.min(slides.length - 1, i)));
  };
  return (
    // data-noswipe: the section's tab swipe (shell/tab-swipe.ts) never starts on the carousel, even with one slide.
    <section class="dc-hero" data-noswipe data-testid={props.testId ?? 'discover-hero'}>
      <div class="dc-hero-track" ref={track} onScroll={onScroll}>
        {slides.map((s, i) => (
          <article class="dc-slide" key={s.id} data-testid="discover-hero-slide" aria-roledescription="slide" aria-label={s.title}>
            <button type="button" class="dc-slide-hit" onClick={s.onInfo} aria-label={`${s.title}, details`} tabIndex={-1} />
            <HeroArt src={s.art} eager={i === 0} />
            <span class="dc-slide-fade" aria-hidden="true" />
            <div class="dc-slide-info">
              {s.kicker && <span class="dc-kicker">{s.kicker}</span>}
              <h2 class="dc-slide-title">{s.title}</h2>
              {s.meta && <p class="dc-slide-meta ellipsis">{s.meta}</p>}
              <div class="dc-slide-actions">
                <button type="button" class="dc-btn is-primary tap tap-dim" onClick={s.onPlay} data-testid="discover-hero-play">
                  <Icon name="play.fill" size={15} />
                  {s.playLabel}
                </button>
                <button type="button" class="dc-btn tap tap-dim" onClick={s.onInfo} data-testid="discover-hero-info">
                  <Icon name="info.circle" size={16} />
                  Details
                </button>
              </div>
            </div>
          </article>
        ))}
      </div>
      {slides.length > 1 && (
        <div class="dc-dots" aria-hidden="true">
          {slides.map((s, i) => (
            <span key={s.id} class={`dc-dot${i === active ? ' is-on' : ''}`} />
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * A titled row of posters. `items === null` → skeleton tiles (fixed sizes, so nothing shifts when they arrive);
 * an empty list → the row is hidden (a source that can't serve it never shows an error here).
 */
export function DiscoverRow<T>(props: {
  title: string;
  items: readonly T[] | null;
  render: (item: T, index: number) => VNode;
  testId?: string;
  /** "See All" (a grid of the same thing). */
  onMore?: () => void;
  /** Wide (16:9) tiles: Continue Watching. */
  wide?: boolean;
  /** A line under the title ("Picked from what you like"). */
  note?: ComponentChildren;
  /**
   * Endless rows (optional): called when the row's end nears the screen while `hasMore`; the caller appends the next
   * page to `items`. A small spinner tile sits at the end meanwhile.
   */
  onEnd?: () => void;
  hasMore?: boolean;
}): VNode | null {
  if (props.items && props.items.length === 0) return null;
  return (
    <section class="dc-row" data-testid={props.testId} aria-busy={props.items ? undefined : 'true'}>
      <div class="dc-row-head">
        {/* Design A: the whole header taps to See All (title + chevron); without a See All it is a plain heading. */}
        {props.onMore && props.items ? (
          <h2 class="dc-row-title">
            <button type="button" class="dc-row-more tap tap-dim" onClick={props.onMore} aria-label={`${props.title}, See All`} data-testid={props.testId ? `${props.testId}-more` : undefined}>
              {props.title}
              <Icon name="chevron.right" size={18} class="dc-row-chev" />
            </button>
          </h2>
        ) : (
          <h2 class="dc-row-title">{props.title}</h2>
        )}
      </div>
      {props.note && <p class="dc-row-note">{props.note}</p>}
      <div class={`dc-hrow hscroll${props.wide ? ' is-wide' : ''}`} data-noswipe>
        {props.items
          ? props.items.map((it, i) => props.render(it, i))
          : Array.from({ length: props.wide ? 2 : 4 }, (_, i) => (
              <span class="dc-skel-tile" key={i} aria-hidden="true">
                <span class="dc-skel-cover skel" />
                <span class="dc-skel-line skel" />
              </span>
            ))}
        {props.items && props.onEnd && props.hasMore && <RowEnd key={props.items.length} onEnd={props.onEnd} testId={props.testId ? `${props.testId}-end` : undefined} />}
      </div>
    </section>
  );
}

/**
 * The end of an endless row: asks for more when it comes within about two tiles of the screen. Keyed by the row's
 * length, so after a page lands a fresh observer asks again if the end is still in view.
 */
function RowEnd(props: { onEnd: () => void; testId?: string | undefined }): VNode {
  const el = useRef<HTMLSpanElement>(null);
  const cb = useRef(props.onEnd);
  cb.current = props.onEnd;
  useEffect(() => {
    const node = el.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((list) => list.some((e) => e.isIntersecting) && cb.current(), { root: node.parentElement, rootMargin: '0px 260px' });
    io.observe(node);
    return () => io.disconnect();
  }, []);
  return (
    <span class="dc-skel-tile dc-row-end" ref={el} aria-hidden="true" data-testid={props.testId}>
      <span class="dc-skel-cover skel" />
      <span class="dc-skel-line skel" />
    </span>
  );
}

/**
 * Genre chips (wrapping); each opens that genre's grid. Optional (Web Novels, 2026-12-12): `onMore` makes the header
 * tap to every genre (like a row's See All), `lead` puts chips of its own first (e.g. "For You").
 */
export function GenreChips(props: { genres: readonly string[] | null; onPick: (genre: string) => void; testId?: string; max?: number; onMore?: () => void; lead?: ComponentChildren }): VNode | null {
  if (props.genres && props.genres.length === 0 && !props.lead) return null;
  const list = props.genres?.slice(0, props.max ?? 24);
  const testId = props.testId ?? 'discover-genres';
  return (
    <section class="dc-row" data-testid={testId}>
      <div class="dc-row-head">
        {props.onMore && list ? (
          <h2 class="dc-row-title">
            <button type="button" class="dc-row-more tap tap-dim" onClick={props.onMore} aria-label="Genres, See All" data-testid={`${testId}-more`}>
              Genres
              <Icon name="chevron.right" size={18} class="dc-row-chev" />
            </button>
          </h2>
        ) : (
          <h2 class="dc-row-title">Genres</h2>
        )}
      </div>
      <div class="dc-chips">
        {list && props.lead}
        {list
          ? list.map((g) => (
              <button type="button" key={g} class="chip pressable dc-chip" onClick={() => props.onPick(g)} data-testid="discover-genre-chip" data-genre={g}>
                {g}
              </button>
            ))
          : Array.from({ length: 8 }, (_, i) => <span key={i} class="dc-chip-skel skel" aria-hidden="true" />)}
      </div>
    </section>
  );
}
