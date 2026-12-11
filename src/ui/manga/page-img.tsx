/**
 * One page in the reader: an image (straight from its host, or through the core when the host wants headers or the
 * direct load fails: manga.image, which also tries the page's fallback copy), a text page (author notes), or a
 * "reads on the site" card (opens the chapter's own page in the in-app web sheet, never Safari). Until an image of unknown size loads it holds a tall placeholder, then reports its real
 * height so the webtoon strip can keep the reading position (onSized).
 */
import type { VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Icon } from '@v1/ui/components/icon.tsx';
import { mangaCall } from './data.ts';
import type { MangaPageImage } from './types.ts';
import { readOnSite } from './verify.ts';

export function PageImg(props: {
  sourceId: string;
  chapterKey: string;
  page: MangaPageImage;
  eager: boolean;
  onSized?: (el: HTMLElement, before: number) => void;
  /** A "reads on the site" card was opened in the in-app sheet and closed again. */
  onWebRead?: () => void;
}): VNode {
  const p = props.page;
  const proxied = p.headers !== undefined;
  const [src, setSrc] = useState<string | null>(proxied ? null : p.url);
  const [failed, setFailed] = useState(false);
  const tried = useRef(false);
  const box = useRef<HTMLElement | null>(null);
  const setBox = (el: HTMLElement | null): void => {
    box.current = el;
  };

  async function viaCore(): Promise<void> {
    tried.current = true;
    try {
      // A saved page whose file URL didn't load: its bytes from the core (still offline).
      const r = p.local
        ? await mangaCall<{ dataUrl: string }>('manga.downloads.image', p.local)
        : await mangaCall<{ dataUrl: string }>('manga.image', { sourceId: props.sourceId, url: p.url, ...(p.headers ? { headers: p.headers } : {}), ...(p.fallback ? { fallback: p.fallback } : {}) });
      setSrc(r.dataUrl);
    } catch {
      setFailed(true);
    }
  }

  // Through the core: once it comes near (or at once for the first pages).
  useEffect(() => {
    if (!proxied || src || !p.url) return;
    const el = box.current;
    if (props.eager || !el || typeof IntersectionObserver === 'undefined') {
      void viaCore();
      return;
    }
    const io = new IntersectionObserver(
      (e) => {
        if (e.some((x) => x.isIntersecting)) {
          io.disconnect();
          void viaCore();
        }
      },
      { rootMargin: '2000px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [p.url]);

  const data = { 'data-page': p.index, 'data-chapter': props.chapterKey, ...(p.local ? { 'data-local': '1' } : {}) };
  if (p.text !== undefined)
    return (
      <div class="mg-textpage selectable" {...data} ref={setBox}>
        {p.text}
      </div>
    );
  if (p.web)
    return (
      <div class="mg-webpage" {...data} ref={setBox} data-testid="manga-web-page">
        <Icon name="safari" size={34} />
        <span class="mg-end-title">This chapter reads on the site</span>
        <button
          type="button"
          class="btn btn-tinted btn-medium tap tap-dim"
          data-testid="manga-read-on-site"
          onClick={() => {
            const web = p.web;
            if (web) void readOnSite(props.sourceId, web).then((shown) => shown && props.onWebRead?.());
          }}
        >
          <span>Read in App</span>
        </button>
      </div>
    );
  if (failed)
    return (
      <div class="mg-pagefail" {...data} ref={setBox} data-testid="manga-page-failed">
        <Icon name="exclamationmark.triangle" size={26} />
        <span>Page {p.index + 1} didn’t load</span>
        <button
          type="button"
          class="btn btn-tinted btn-small tap tap-dim"
          onClick={() => {
            setFailed(false);
            void viaCore();
          }}
        >
          <span>Retry</span>
        </button>
      </div>
    );
  const sized = p.width !== undefined && p.height !== undefined;
  return (
    <img
      ref={setBox}
      class={`mg-page${sized ? '' : ' is-unsized'}`}
      src={src ?? undefined}
      alt={`Page ${p.index + 1}`}
      {...data}
      loading={props.eager ? 'eager' : 'lazy'}
      decoding="async"
      draggable={false}
      style={sized ? { aspectRatio: `${p.width} / ${p.height}` } : undefined}
      onLoad={(e) => {
        const el = e.currentTarget;
        const before = el.offsetHeight;
        el.classList.remove('is-unsized');
        props.onSized?.(el, before);
      }}
      onError={() => {
        if (!tried.current && p.url) void viaCore();
        else setFailed(true);
      }}
    />
  );
}
