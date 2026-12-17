/** The Home Server script's loader (main bundle side of www/ui-vault.js): a spinner until it has run, Try Again if not. */
import type { VNode } from 'preact';
import { lazyScreens, lazyScript } from '../shell/lazy-script.tsx';
import type { VaultUi } from './entry.ts';

export const vaultScript = lazyScript<VaultUi>('ui-vault.js', '__tnVaultUi', 'Home Server didn’t load');
const Lazy = lazyScreens(vaultScript, { testId: 'vault-loading', message: 'Home Server didn’t load.' });

export const VaultSettingsScreen = (): VNode => <Lazy name="VaultScreen" props={{}} />;
