/**
 * Settings › Home Server as its own script (www/ui-vault.js, personal flavor, tools/ui-chunk.ts VAULT_CHUNK) so
 * index.html keeps its budget. lazy.tsx (main bundle) loads it when the screen opens.
 */
import { VaultScreen } from './screen.tsx';

export const vaultUi = { VaultScreen };
export type VaultUi = typeof vaultUi;

(globalThis as { __tnVaultUi?: VaultUi }).__tnVaultUi = vaultUi;
