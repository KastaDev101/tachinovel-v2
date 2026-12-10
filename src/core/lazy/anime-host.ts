// Lazy bundle (www/core/lib/anime-host.js, personal flavor only): the Anime section's whole engine (service, adapter
// host, subtitle conversion), loaded on first use so core.js stays small. Same sandbox, HTML parser and AES as the
// gallery and manga adapters.
// Must stay the first import: installs `atob` where missing, before cheerio's modules initialize.
import '@v1/plugin-host/polyfills/ensure-atob.ts';
import { cbc } from '@noble/ciphers/aes.js';
import { load } from 'cheerio/slim';
import type { MediaDocument, MediaSelection } from '../media/contract.ts';
import { createJsAnimeSource } from '../anime/js/host.ts';
import { AnimeService, type AnimeServiceDeps } from '../anime/service.ts';

export interface AnimeHostLib {
  createAnimeService(deps: Omit<AnimeServiceDeps, 'build'>): AnimeService;
}

export function createAnimeService(deps: Omit<AnimeServiceDeps, 'build'>): AnimeService {
  return new AnimeService({
    ...deps,
    build: (code, d, label) => {
      let last: ReturnType<typeof load> | null = null;
      return createJsAnimeSource(
        code,
        {
          ...d,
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
    },
  });
}
