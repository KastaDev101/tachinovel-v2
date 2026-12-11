/**
 * Would Windows Firewall let the phone reach the Live Reload server? Read-only: `netsh advfirewall show currentprofile`
 * and the inbound rules (`netsh advfirewall firewall show rule name=all dir=in verbose`), run hidden. This NEVER
 * changes a setting: it prints the one PowerShell line the owner can run (as administrator) when traffic would be
 * blocked. A self-connection through the LAN address proves nothing (Windows treats it as loopback), hence the rules.
 *
 * Windows rules: a matching Block rule wins over any Allow rule; with no match the profile's default applies
 * (BlockInbound on a normal PC). Cancelling the "allow Node.js" prompt creates Block rules for node.exe on that
 * profile, which is why the advice is a Private network plus an Allow rule for the port on Private.
 */
import { spawn } from 'node:child_process';

export type FirewallProfile = 'Domain' | 'Private' | 'Public';

export interface ProfileState {
  profile: FirewallProfile;
  on: boolean;
  blockInbound: boolean;
}

export interface FirewallRule {
  name: string;
  enabled: boolean;
  inbound: boolean;
  profiles: string;
  protocol: string;
  localPort: string;
  program: string;
  action: string;
}

export interface FirewallVerdict {
  state: 'allowed' | 'blocked' | 'unknown';
  detail: string;
  /** The one line to run in an administrator PowerShell, when blocked. */
  command?: string;
}

/** `netsh advfirewall show currentprofile` → the active profile(s). */
export function parseProfiles(text: string): ProfileState[] {
  const out: ProfileState[] = [];
  for (const section of text.split(/\r?\n(?=\w+ Profile Settings:)/)) {
    const name = /^(Domain|Private|Public) Profile Settings:/m.exec(section)?.[1] as FirewallProfile | undefined;
    if (!name) continue;
    const state = /^State\s+(\S+)/m.exec(section)?.[1] ?? '';
    const policy = /^Firewall Policy\s+(\S+)/m.exec(section)?.[1] ?? '';
    out.push({ profile: name, on: state.toUpperCase() === 'ON', blockInbound: !/AllowInbound/i.test(policy) });
  }
  return out;
}

/** The verbose rule listing → rules (blocks separated by blank lines, "Key:   value" lines). */
export function parseRules(text: string): FirewallRule[] {
  const rules: FirewallRule[] = [];
  for (const block of text.split(/\r?\n\s*\r?\n/)) {
    const field = (key: string): string => new RegExp(`^${key}:[ \\t]*(.*)$`, 'm').exec(block)?.[1]?.trim() ?? '';
    const name = field('Rule Name');
    if (!name) continue;
    rules.push({
      name,
      enabled: /^yes$/i.test(field('Enabled')),
      inbound: /^in$/i.test(field('Direction')),
      profiles: field('Profiles'),
      protocol: field('Protocol'),
      localPort: field('LocalPort'),
      program: field('Program'),
      action: field('Action'),
    });
  }
  return rules;
}

function portMatches(spec: string, port: number): boolean {
  if (/^any$/i.test(spec)) return true;
  return spec.split(',').some((part) => {
    const [lo, hi] = part.trim().split('-').map(Number);
    if (lo === undefined || Number.isNaN(lo)) return false;
    return hi === undefined ? port === lo : port >= lo && port <= (Number.isNaN(hi) ? lo : hi);
  });
}

/** Does this rule apply to node.exe receiving TCP on `port` under `profile`? */
export function ruleApplies(r: FirewallRule, profile: FirewallProfile, port: number, nodePath: string): boolean {
  if (!r.enabled || !r.inbound) return false;
  if (!/^any$/i.test(r.profiles) && !r.profiles.split(',').some((p) => p.trim().toLowerCase() === profile.toLowerCase())) return false;
  if (!/^(any|tcp)$/i.test(r.protocol)) return false;
  if (!portMatches(r.localPort, port)) return false;
  return !r.program || /^any$/i.test(r.program) || r.program.toLowerCase() === nodePath.toLowerCase();
}

/** The fix: the network as Private (if it isn't) plus an Allow rule for the port on Private. One line. */
export function firewallCommand(port: number, profile: FirewallProfile | null, interfaceAlias: string | null): string {
  const allow = `New-NetFirewallRule -DisplayName 'TachiNovel Live Reload' -Direction Inbound -Protocol TCP -LocalPort ${port} -Profile Private -Action Allow`;
  if (profile === 'Private') return allow;
  const alias = interfaceAlias ? `'${interfaceAlias.replace(/'/g, "''")}'` : "'Wi-Fi'";
  return `Set-NetConnectionProfile -InterfaceAlias ${alias} -NetworkCategory Private; ${allow}`;
}

export function judgeFirewall(profiles: readonly ProfileState[], rules: readonly FirewallRule[], opts: { port: number; nodePath: string; interfaceAlias: string | null }): FirewallVerdict {
  const active = profiles[0];
  if (!active) return { state: 'unknown', detail: 'Could not read the firewall profile.' };
  if (!active.on) return { state: 'allowed', detail: `The firewall is off for the ${active.profile} network.` };
  const applying = rules.filter((r) => ruleApplies(r, active.profile, opts.port, opts.nodePath));
  const block = applying.find((r) => /^block$/i.test(r.action));
  const allow = applying.find((r) => /^allow$/i.test(r.action));
  const command = firewallCommand(opts.port, active.profile, opts.interfaceAlias);
  const publicNote = active.profile === 'Public' ? ' This network is set to Public; Private is the right setting for home Wi-Fi.' : '';
  if (block) return { state: 'blocked', detail: `Blocked: the rule "${block.name}" blocks node.exe on the ${active.profile} network (block rules beat allow rules).${publicNote}`, command };
  if (allow) return { state: 'allowed', detail: `Allowed by the rule "${allow.name}" (${active.profile} network).` };
  if (!active.blockInbound) return { state: 'allowed', detail: `The ${active.profile} profile allows inbound connections.` };
  return { state: 'blocked', detail: `Blocked: no rule lets the phone reach port ${opts.port} on the ${active.profile} network.${publicNote}`, command };
}

/** Run a command hidden (no console window), give up after `timeoutMs`. */
function runHidden(cmd: string, args: readonly string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (c: Buffer) => chunks.push(c));
    child.on('error', () => resolve(''));
    child.on('close', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}

/** Windows only (elsewhere: unknown). Never throws. */
export async function checkFirewall(port: number, interfaceAlias: string | null): Promise<FirewallVerdict> {
  if (process.platform !== 'win32') return { state: 'unknown', detail: 'Not Windows: check your firewall allows TCP port ' + String(port) + '.' };
  const [profileText, rulesText] = await Promise.all([
    runHidden('netsh', ['advfirewall', 'show', 'currentprofile'], 10_000),
    runHidden('netsh', ['advfirewall', 'firewall', 'show', 'rule', 'name=all', 'dir=in', 'verbose'], 20_000),
  ]);
  if (!profileText) return { state: 'unknown', detail: 'netsh did not answer.' };
  return judgeFirewall(parseProfiles(profileText), parseRules(rulesText), { port, nodePath: process.execPath, interfaceAlias });
}
