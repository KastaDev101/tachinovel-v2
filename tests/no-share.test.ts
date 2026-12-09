import { describe, expect, it } from 'vitest';
import { blockedShare, withoutShareActions } from '../src/ui/native/no-share.ts';

describe('no sharing anywhere in the app', () => {
  it('refuses every share method and nothing else', async () => {
    for (const m of ['native.share', 'native.shareImage', 'backup.share', 'diagnostics.shareReports']) await expect(blockedShare(m)).rejects.toThrow(/Sharing/);
    expect(blockedShare('native.actionSheet')).toBeNull();
    expect(blockedShare('media.post')).toBeNull();
  });

  it('drops Share entries from action sheets and maps the pick back', () => {
    const r = withoutShareActions('native.actionSheet', { title: 'x', actions: [{ title: 'Restore…' }, { title: 'Share' }, { title: 'Open in Safari' }, { title: 'Share quote' }] });
    expect(r?.args).toEqual({ title: 'x', actions: [{ title: 'Restore…' }, { title: 'Open in Safari' }] });
    expect(r?.mapIndex(0)).toBe(0);
    expect(r?.mapIndex(1)).toBe(2);
    expect(r?.mapIndex(-1)).toBe(-1);
    expect(r?.mapIndex(5)).toBe(-1);
    expect(withoutShareActions('native.actionSheet', { actions: [{ title: 'Delete' }] })).toBeNull();
    expect(withoutShareActions('native.alert', { actions: [{ title: 'Share' }] })).toBeNull();
  });
});
