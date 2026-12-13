/**
 * Build-time patches (both flavors): Web Novels' genres as picture cards (owner, 2026-12-12: "every genre tag should
 * have like that rectangle pane preview, there should never just be 'text'"). v1's novel page genre chips and its
 * Genres sheet (Recent, On the most sources, All genres) are drawn by `globalThis.__TN_GENRES__`
 * (src/ui/genre-cards/lazy.tsx, set before v1's UI evaluates). Taps do what v1's did. Each must match exactly once
 * (tools/v1.ts).
 */
import type { Patch } from './v1.ts';

const lit = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const rep = (s: string): string => s.replaceAll('$', '$$$$');

const NOVEL_GENRES = `      {details.genres && details.genres.length > 0 && (
        <div class={\`genre-row\${expanded ? ' is-wrapped' : ' hscroll'}\`}>`;

const RECENT = `            <div class="genre-popular">
              {recent.map((r) => (`;

const POPULAR = `            <section class="group">
              <h3 class="group-header">On the most sources</h3>`;

export function genreCardPatches(): Patch[] {
  return [
    {
      file: 'ui/screens/novel.tsx',
      find: new RegExp(`${lit(NOVEL_GENRES)}[\\s\\S]*?\\n        </div>\\n      \\)\\}\\n`),
      replace: rep(`      {details.genres && details.genres.length > 0 && globalThis.__TN_GENRES__?.series({ genres: details.genres, pluginId: props.pluginId, path: props.path, cover: details.cover, onPick: (g) => push({ name: 'genre', genre: g, pluginId: props.pluginId }) })}
`),
      why: 'novel page: genres as a row of picture cards',
    },
    {
      file: 'ui/screens/genre.tsx',
      find: new RegExp(`${lit(RECENT)}[\\s\\S]*?\\n            </div>\\n(?=          </section>\\n        \\)\\}\\n        \\{!state \\? \\()`),
      replace: rep(`            {globalThis.__TN_GENRES__?.recent({
              searches: recent,
              onPick: (i) => recent[i] && pickRecent(recent[i]),
              onRemove: (i) => {
                if (recent[i]) forgetGenreSearch(recent[i]);
                setRecent(readRecentGenres());
              },
            })}
`),
      why: 'Genres sheet: recent genre searches as cards',
    },
    {
      file: 'ui/screens/genre.tsx',
      find: new RegExp(`${lit(POPULAR)}[\\s\\S]*?\\n            </Section>\\n`),
      replace: rep(`            {globalThis.__TN_GENRES__?.all({ popular: popular.map((g) => g.label), all, onPick: pick })}
            <p class="gb-sheet-foot">From your sources’ genre and tag filters; the number is how many sources can search each one.{state.failed > 0 ? \` \${state.failed} \${state.failed === 1 ? 'source' : 'sources'} couldn’t be checked.\` : ''}</p>
`),
      why: 'Genres sheet: the most shared genres and every genre as cards',
    },
    // The chips' styles the cards replaced (index.html keeps its size).
    {
      file: 'ui/screens/browse.css',
      find: /\/\* Genres sheet \*\/\n\.genre-popular \{[^}]*\}\n\n\.genre-pop-chip \{[^}]*\}\n\n/,
      replace: '',
      why: 'Genres sheet: chip styles no longer drawn',
    },
    {
      file: 'ui/screens/browse.css',
      find: /\.genre-recent-chip \{[\s\S]*?\.genre-recent-remove::after \{[^}]*\}\n\n/,
      replace: '',
      why: 'Genres sheet: recent chip styles no longer drawn',
    },
  ];
}
