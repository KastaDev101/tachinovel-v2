// Lazy bundle (www/core/lib/media-host.js, personal flavor only): Browse › Galleries' adapter host, loaded on first use.
// Must stay the first import: installs `atob` where missing, before cheerio's modules initialize.
import '@v1/plugin-host/polyfills/ensure-atob.ts';
import { cbc } from '@noble/ciphers/aes.js';
import { load } from 'cheerio/slim';
import type { MediaDocument, MediaSelection } from '../media/contract.ts';
import { createMediaAdapter as create, type MediaHostDeps } from '../media/host.ts';

export type MediaHostLibDeps = Omit<MediaHostDeps, 'loadHtml' | 'wrapHtml' | 'aesCbcDecrypt'>;

/** createMediaAdapter with this bundle's HTML parser (cheerio) and AES (@noble/ciphers). */
export function createMediaAdapter(code: string, deps: MediaHostLibDeps, label?: string): ReturnType<typeof create> {
  let last: ReturnType<typeof load> | null = null;
  return create(
    code,
    {
      ...deps,
      loadHtml: (html) => {
        last = load(html);
        const doc: MediaDocument = last;
        return doc;
      },
      wrapHtml: (el) => {
        const sel: MediaSelection = (last ?? load(''))(el as never);
        return sel;
      },
      aesCbcDecrypt: (key, iv, data) => cbc(key, iv).decrypt(data),
    },
    label,
  );
}

export { MEDIA_FORMAT } from '../media/contract.ts';
