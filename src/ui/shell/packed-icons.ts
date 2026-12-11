/**
 * Source pictures packed into the app file (src/core/bundled-icons.ts). The source lists only mark who has one
 * (`bundledIcon`); the pictures themselves (about 1.3 MB of base64 for the manga set) come once per page load from
 * `<section>.icons` and are kept here, so a list refresh (Browse, Settings, after a switch or a restore) stays small.
 * When the pictures can't be fetched, a source keeps its own icon URL, then the letter badge, and the next list asks
 * again.
 */
type Call = <T>(method: string, args?: unknown) => Promise<T>;

const cache = new Map<string, Promise<Readonly<Record<string, string>>>>();

function iconsOf(method: string, call: Call): Promise<Readonly<Record<string, string>>> {
  let p = cache.get(method);
  if (!p) {
    p = call<{ icons?: unknown }>(method).then(
      (r) => (r && typeof r.icons === 'object' && r.icons !== null ? (r.icons as Record<string, string>) : {}),
      () => {
        cache.delete(method);
        return {};
      },
    );
    cache.set(method, p);
  }
  return p;
}

/** The list with each marked source's packed picture in `icon` (asked of `method` only when one is marked). */
export async function withPackedIcons<T extends { id: string; icon?: string; bundledIcon?: true }>(list: readonly T[], method: string, call: Call): Promise<T[]> {
  if (!list.some((s) => s.bundledIcon)) return [...list];
  const icons = await iconsOf(method, call);
  return list.map((s) => {
    const icon = s.bundledIcon ? icons[s.id] : undefined;
    return typeof icon === 'string' && icon.startsWith('data:image/') ? { ...s, icon } : s;
  });
}

/** Tests: forget the pictures. */
export function resetPackedIconsForTests(): void {
  cache.clear();
}
