import { describe, expect, it } from 'vitest';
import { isAiMade, isAiTag } from '../src/core/media/ai-filter.ts';

const t = (title: string, groups: { kind: string; name: string }[] = []) => isAiMade({ title, groups });

describe('hide AI-made posts', () => {
  it('catches AI phrases, tools and isolated AI markers', () => {
    for (const s of ['Cosplay set (AI generated)', 'AI-Art bikini', 'ai art collection', 'Made with AI', 'Stable Diffusion girls', 'midjourney waifu', 'NovelAI pack', 'SDXL test', '[AI] Beach set', '【AI】 写真', 'Summer set #AI', 'AI: maid outfit', 'Maid outfit | AI', 'Maid outfit - AI', 'AIart dump', 'AI-generated'])
      expect(t(s), s).toBe(true);
  });

  it('leaves Japanese names and normal words alone', () => {
    for (const s of ['Hoshino Ai cosplay', 'Ai Uehara', 'Ai-chan summer', 'Kaori Ai photo book', 'Thai beach trip', 'Aiko set', 'Aim high', 'Mai and Ai', 'Daily said', 'AIKA'])
      expect(t(s), s).toBe(false);
  });

  it('uses genre tags (an isolated AI tag) but not people named Ai', () => {
    expect(t('Beach set', [{ kind: 'genre', name: 'AI' }])).toBe(true);
    expect(t('Beach set', [{ kind: 'genre', name: 'ai generated' }])).toBe(true);
    expect(t('Beach set', [{ kind: 'person', name: 'Ai' }])).toBe(false);
    expect(t('Beach set', [{ kind: 'genre', name: 'Hoshino Ai' }])).toBe(false);
    expect(isAiTag('A.I.')).toBe(true);
    expect(isAiTag('Aino')).toBe(false);
  });
});
