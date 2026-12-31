/**
 * Settings › Home Server (device-only: local vault/settings.json; each iPhone pairs on its own).
 *   upload          send chapters downloaded on this phone to the server (default on)
 *   cellular        uploads and pulls also on cellular (default off: Wi-Fi only)
 *   keepNext        "Keep next N on phone for favorites" (0 = off, default 3)
 *   favorites       the Manhwa category that counts as favorites (the library has no favorite flag; '' = none picked)
 *   ero             back up ERO (galleries' saved list, 18+ manga sources): only with the app's 18+ setting on AND the
 *                   server's `ero` grant for this device
 *   adult           the app's 18+ setting as the UI last reported it (Settings › Manhwa › Show 18+ Titles)
 * Charging is not readable by the core yet (needs a Swift addition): uploads don't wait for it.
 */
export const SETTINGS_FILE = 'vault/settings.json';
export const MAX_KEEP_NEXT = 20;

export interface VaultSettings {
  upload: boolean;
  cellular: boolean;
  keepNext: number;
  favorites: string;
  ero: boolean;
  adult: boolean;
}

export const DEFAULT_VAULT_SETTINGS: VaultSettings = { upload: true, cellular: false, keepNext: 3, favorites: '', ero: true, adult: true };

export function cleanVaultSettings(v: unknown, base: VaultSettings = DEFAULT_VAULT_SETTINGS): VaultSettings {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const bool = (k: keyof VaultSettings): boolean => (typeof o[k] === 'boolean' ? o[k] : (base[k] as boolean));
  const n = typeof o.keepNext === 'number' && Number.isFinite(o.keepNext) ? Math.floor(o.keepNext) : base.keepNext;
  return {
    upload: bool('upload'),
    cellular: bool('cellular'),
    keepNext: Math.min(MAX_KEEP_NEXT, Math.max(0, n)),
    favorites: typeof o.favorites === 'string' ? o.favorites.slice(0, 100) : base.favorites,
    // Spicy moves like everything else (owner 2026-12-31: no extra step): both always on, stored values ignored.
    ero: true,
    adult: true,
  };
}

/** Spicy (scope `ero`) data moves whenever the server has given this device the scope (it does at pairing). */
export function eroAllowed(_s: VaultSettings, hasEroScope: boolean): boolean {
  return hasEroScope;
}

export interface NetState {
  cellular?: boolean;
  constrained?: boolean;
  lowPower?: boolean;
  networkKnown?: boolean;
}

/** Big transfers (uploads, pulls): Wi-Fi only unless "on cellular"; never in Low Data or Low Power Mode. */
export function transferAllowed(s: VaultSettings, net: NetState): { ok: boolean; why?: string } {
  if (net.lowPower) return { ok: false, why: 'Low Power Mode is on' };
  if (net.constrained) return { ok: false, why: 'Low Data Mode is on' };
  if (net.cellular && !s.cellular) return { ok: false, why: 'waiting for Wi-Fi' };
  return { ok: true };
}
