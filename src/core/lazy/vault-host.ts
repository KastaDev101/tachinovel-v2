// Lazy bundle (www/core/lib/vault-host.js, personal flavor only): the home server ("vault") client, sync, uploads and
// pulls (src/core/vault). Loaded only once this iPhone is paired (vault/state.json exists) or Settings › Home Server
// opens, so core.js and every launch without a server stay as they were.
import { createVaultService, type VaultService, type VaultServiceDeps } from '../vault/service.ts';
import { vaultErrorText } from '../vault/client.ts';
import { vaultUrlProblem } from '../vault/url.ts';

export interface VaultHostLib {
  createVaultService(d: VaultServiceDeps): VaultService;
  vaultErrorText: typeof vaultErrorText;
  vaultUrlProblem: typeof vaultUrlProblem;
}

export { createVaultService, vaultErrorText, vaultUrlProblem };
