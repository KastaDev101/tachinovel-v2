/**
 * @libs/pluginError (vendor/v1/src/plugin-host/libs/pluginError.ts): the LNReader helper 46 index plugins require
 * (FreeWebNovel among them). Without it their require() threw and the source never loaded.
 */
import { describe, expect, it } from 'vitest';
import type { PluginContext } from '@v1/plugin-host/context.ts';
import { createRequire, PROVIDED_MODULES } from '@v1/plugin-host/modules.ts';
import type * as PluginErrorLib from '@v1/plugin-host/libs/pluginError.ts';

type Lib = typeof PluginErrorLib;
const lib = (name = '@libs/pluginError'): Lib => createRequire({} as PluginContext)(name) as Lib;

describe('@libs/pluginError', () => {
  it('is provided under its old and new paths, frozen, and the constants carry PluginError too', () => {
    expect(PROVIDED_MODULES).toEqual(expect.arrayContaining(['@libs/pluginError', '@/lib/pluginError']));
    const l = lib();
    expect(Object.isFrozen(l)).toBe(true);
    expect(lib('@/lib/pluginError').PluginError).toBe(l.PluginError);
    expect((createRequire({} as PluginContext)('@/types/constants') as { PluginError: unknown }).PluginError).toEqual(l.PluginError);
  });

  it('checkResponse passes good answers (and a search 404) and turns the rest into coded errors', () => {
    const { checkResponse, PluginError, isPluginError } = lib();
    const ok = { ok: true, status: 200, url: 'https://a.test/x' };
    expect(checkResponse(ok)).toBe(ok);
    expect(checkResponse({ ok: false, status: 404 }, { search: true }).status).toBe(404);
    const codeOf = (status: number, o?: Parameters<Lib['checkResponse']>[1]): unknown => {
      try {
        checkResponse({ ok: false, status, url: 'https://a.test/x' }, o);
      } catch (e) {
        expect(isPluginError(e)).toBe(true);
        return (e as { code: unknown }).code;
      }
      return null;
    };
    expect(codeOf(403)).toBe(PluginError.Cloudflare);
    expect(codeOf(429)).toBe(PluginError.RateLimited);
    expect(codeOf(404, { notFoundCode: PluginError.ChapterNotFound })).toBe(PluginError.ChapterNotFound);
    expect(codeOf(500)).toBe(PluginError.NetworkError);
    expect(isPluginError(new Error('plain'))).toBe(false);
  });

  it('spots challenge pages and cross-site redirects, but not app-store redirects or normal pages', () => {
    const { isChallengeHtml, assertNoChallenge, PluginError } = lib();
    expect(isChallengeHtml('<title>Just a moment...</title>')).toBe(true);
    expect(isChallengeHtml('<html><title>Chapter 1</title></html>')).toBe(false);
    expect(isChallengeHtml('<title>x</title>', 'https://www.a.test/n', 'https://b.test/n')).toBe(true);
    expect(isChallengeHtml('<title>x</title>', 'https://www.a.test/n', 'https://a.test/n')).toBe(false);
    expect(() => assertNoChallenge('<title>Attention Required! | Cloudflare</title>')).toThrow(PluginError.Captcha);
    expect(() => assertNoChallenge('', 'https://a.test', 'https://apps.apple.com/app/x')).toThrow(/app store/);
    expect(() => assertNoChallenge('<title>Chapter 1</title>', 'https://a.test/c', 'https://a.test/c')).not.toThrow();
  });
});
