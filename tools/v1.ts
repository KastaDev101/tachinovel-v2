/**
 * Where v1 code comes from, and the (few, asserted) build-time adjustments v2 makes to it.
 *
 * Source of v1:
 *   - default: vendor/v1 (snapshot committed in this repo; see vendor/v1/VENDORED.md). Reproducible,
 *     and what CI uses.
 *   - V1_ROOT=<path> (e.g. ../tachinovel): build against a live v1 checkout, to pick up v1 work
 *     without re-vendoring. Typecheck always uses vendor/v1.
 *
 * Adjustments (esbuild plugins; v1 files are never edited):
 *   1. v1-phone-client: v1's UI bridge transport (src/ui/bridge/phone-client.ts) → src/ui/capacitor-client.ts.
 *   2. v1-store-defaults (store flavor only): no built-in Stonescape source, no pre-seeded LNReader
 *      repo, no bundled LNReader plugin verification table. Each replacement must match exactly once, or the build fails (so a v1 change can't
 *      silently re-enable them). Requested upstream as a ServicesOptions field (docs/roadmap.md).
 *   3. licenses (UI, both flavors): More › About › Open Source Licenses lists THIRD_PARTY_NOTICES.md
 *      (tools/third-party.ts) instead of v1's hand-written list.
 *   4. pc-narrator (UI, both flavors): v1's PC-narrator screen ("Listen in the Car") and its novel-page card are stubbed
 *      out (removed 2026-10-16): More shows v2's Listen row (src/ui/native/v1-hooks.ts) and the novel page its
 *      Download with Audio card (audio-ui.tsx). v1's core keeps its narration service; nothing in v2 calls it.
 */
import type * as esbuild from 'esbuild';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const root = path.resolve(import.meta.dirname, '..');

export function v1Root(): string {
  const env = process.env.V1_ROOT;
  const dir = env ? path.resolve(root, env) : path.join(root, 'vendor', 'v1');
  if (!existsSync(path.join(dir, 'src', 'script', 'app.ts'))) throw new Error(`v1 sources not found at ${dir} (set V1_ROOT or run npm run vendor:v1)`);
  return dir;
}

export function v1Src(): string {
  return path.join(v1Root(), 'src');
}

/** Resolve `@v1/...` imports to the chosen v1 checkout. */
export function v1AliasPlugin(): esbuild.Plugin {
  const src = v1Src();
  return {
    name: 'v1-alias',
    setup(b) {
      b.onResolve({ filter: /^@v1\// }, (a) => ({ path: path.join(src, a.path.slice('@v1/'.length)) }));
      // v1's narration front-end (experiments/tts): text canonicalization, timestamp manifests, DOM blocks.
      b.onResolve({ filter: /^@v1tts\// }, (a) => ({ path: path.join(v1Root(), 'experiments', 'tts', a.path.slice('@v1tts/'.length)) }));
    },
  };
}

export function phoneClientPlugin(): esbuild.Plugin {
  const v1Bridge = path.join(v1Src(), 'ui', 'bridge');
  const replacement = path.join(root, 'src', 'ui', 'capacitor-client.ts');
  return {
    name: 'v1-phone-client',
    setup(b) {
      b.onResolve({ filter: /(^|\/)phone-client\.ts$/ }, (a) => {
        if (path.resolve(a.resolveDir) !== path.resolve(v1Bridge)) return undefined;
        return { path: replacement };
      });
    },
  };
}

/**
 * v1's app shell (ui/app.tsx: the tab bar, the tab root and the route table) → v2's sectioned shell
 * (src/ui/shell/app.tsx: Web Novels · Manhwa · ERO · Settings, each with its own bottom bar). Only the import
 * from v1's ui/main.ts is redirected; v1's screens, navigator and nav state are used unchanged.
 */
export function appShellPlugin(): esbuild.Plugin {
  const v1Ui = path.join(v1Src(), 'ui');
  const replacement = path.join(root, 'src', 'ui', 'shell', 'app.tsx');
  return {
    name: 'v1-app-shell',
    setup(b) {
      b.onResolve({ filter: /^\.\/app\.tsx$/ }, (a) => {
        if (path.resolve(a.resolveDir) !== path.resolve(v1Ui)) return undefined;
        return { path: replacement };
      });
    },
  };
}

export interface Patch {
  file: string;
  find: RegExp;
  replace: string;
  why: string;
}

export const STORE_PATCHES: Patch[] = [
  {
    file: 'script/services/sources.ts',
    find: /export const BUILTIN_SOURCES:([^=]+)= \[\n[\s\S]*?\n\];/,
    replace: 'export const BUILTIN_SOURCES:$1= [];',
    why: 'store flavor ships no built-in sources',
  },
  {
    file: 'script/services/sources.ts',
    find: /const DEFAULT_REPOS:([^=]+)= \[[^\]]*\];/,
    replace: 'const DEFAULT_REPOS:$1= [];',
    why: 'store flavor pre-configures no plugin repository',
  },
  {
    file: 'script/services/verified.ts',
    find: /import \{ plugins \} from '\.\.\/\.\.\/\.\.\/plugins\/verified\.json';/,
    replace: 'const plugins: Record<string, { version?: unknown; status?: unknown }> = {};',
    why: 'store flavor bundles no LNReader plugin verification table',
  },
];

/** Core patches for a flavor. */
export function corePatches(flavor: 'personal' | 'store'): Patch[] {
  return flavor === 'store' ? STORE_PATCHES : [];
}

/** UI, both flavors: v1's Licenses page shows these notices (name, license, full text) instead of its own list. */
export function licensesPatch(licenses: { name: string; license: string; text: string }[]): Patch {
  // `$` is special in a replacement string (`$&`, `$1`); license texts are data, so escape it.
  const json = JSON.stringify(licenses).replaceAll('$', '$$$$');
  return {
    file: 'ui/screens/settings.tsx',
    find: /const LICENSES: \{ name: string; license: string; text: string \}\[\] = \[\n[\s\S]*?\n\];/,
    replace: `const LICENSES: { name: string; license: string; text: string }[] = ${json};`,
    why: 'the Licenses page lists THIRD_PARTY_NOTICES.md',
  };
}

/** The whole file, once (a stub replaces it). */
const WHOLE_FILE = /^[\s\S]*$/;

/** UI, both flavors: v1's PC-narrator screen and card become empty components (their imports stay valid). */
export const PC_NARRATOR_PATCHES: Patch[] = [
  {
    file: 'ui/screens/narration.tsx',
    find: WHOLE_FILE,
    replace: '/** Stubbed out by tools/v1.ts: the PC narrator was removed from v2 (More › Listen opens the Listen player). */\nexport function NarrationScreen() {\n  return null;\n}\n',
    why: 'the PC narrator\'s Listen in the Car screen is removed',
  },
  {
    file: 'ui/screens/narration-card.tsx',
    find: WHOLE_FILE,
    replace: '/** Stubbed out by tools/v1.ts: the PC narrator was removed from v2 (the novel page shows the drive card). */\nexport function NarrationCard(_props: { pluginId: string; path: string; name: string }) {\n  return null;\n}\n',
    why: 'the PC narrator\'s novel-page card is removed',
  },
];

/** UI, both flavors: screens under the top of the stack are inert, so VoiceOver (and Tab) can't reach them. */
export const NAV_INERT_PATCH: Patch = {
  file: 'ui/components/navigator.tsx',
  find: /class=\{`layer layer-\$\{e\.route\.name\}`\}\n(\s*)data-layer=\{e\.route\.name\}/,
  replace: 'class={`layer layer-${e.route.name}`}\n$1data-layer={e.route.name}\n$1inert={i < entries.length - 1}',
  why: 'covered screens are inert',
};

/**
 * UI, both flavors: a jump over several screens (popToRoot: a tapped notification, a section switch, a running deep
 * link) left the new top layer at its push offset (-30%, shifted left) and dimmed, since only an animated pop resets
 * them: the new top layer is put back on screen whenever no transition runs. (A one-screen pop and a push already
 * leave it this way, so nothing else changes.)
 */
export const NAV_TOP_RESET_PATCH: Patch = {
  file: 'ui/components/navigator.tsx',
  find: / {6}else if \(id === top\) \{\n {8}el\.classList\.remove\('covered'\);\n {6}\}/,
  replace:
    "      else if (id === top) {\n        el.classList.remove('covered');\n        if (running.current.length === 0) {\n          el.style.transform = '';\n          const dim = dimOf(el);\n          if (dim) dim.style.opacity = '0';\n        }\n      }",
  why: 'the top layer is back on screen after popToRoot',
};

/**
 * UI, both flavors: a plain back button (`back`, no parent named) names the screen underneath for VoiceOver, like
 * iOS's back title ("Back to Library"); src/ui/shell/back-label.ts sets `globalThis.__TN_NAME_BACK__`.
 */
export const NAV_BACK_NAME_PATCH: Patch = {
  file: 'ui/components/screen.tsx',
  find: /aria-label=\{backLabel \? `Back to \$\{backLabel\}` : 'Back'\} data-testid="nav-back"/,
  replace: "aria-label={backLabel ? `Back to ${backLabel}` : 'Back'} ref={backLabel ? undefined : globalThis.__TN_NAME_BACK__} data-testid=\"nav-back\"",
  why: 'plain back buttons name the screen underneath',
};

/** Applies patches to v1 files; throws unless every patch matched exactly once. */
export function v1PatchPlugin(patches: Patch[]): esbuild.Plugin {
  const src = v1Src();
  const applied = new Set<Patch>();
  return {
    name: 'v1-patches',
    setup(b) {
      if (patches.length === 0) return;
      const files = new Set(patches.map((p) => path.join(src, p.file)));
      b.onLoad({ filter: /\.(tsx?|css)$/ }, (a) => {
        if (!files.has(path.resolve(a.path))) return undefined;
        let text = readFileSync(a.path, 'utf8').replace(/\r\n/g, '\n');
        for (const p of patches) {
          if (path.join(src, p.file) !== path.resolve(a.path)) continue;
          const matches = text.match(new RegExp(p.find.source, p.find.flags.includes('g') ? p.find.flags : `${p.find.flags}g`));
          if (!matches || matches.length !== 1) throw new Error(`v1 patch "${p.why}" matched ${matches?.length ?? 0} times in ${p.file}; update tools/v1.ts`);
          text = text.replace(p.find, p.replace);
          applied.add(p);
        }
        return { contents: text, loader: a.path.endsWith('.css') ? 'css' : a.path.endsWith('.tsx') ? 'tsx' : 'ts' };
      });
      b.onEnd((result) => {
        if (result.errors.length > 0) return;
        const missing = patches.filter((p) => !applied.has(p));
        if (missing.length > 0) throw new Error(`v1 patches not applied (file not in bundle?): ${missing.map((p) => p.why).join('; ')}`);
      });
    },
  };
}
