/**
 * "Hide AI-made posts" (gallery setting, on by default). It has to be careful: "Ai" is a common Japanese given
 * name ("Hoshino Ai", "Ai Uehara", "Ai-chan"), so a bare "ai" word in a title never counts. What counts:
 *  - AI phrases: "AI generated", "AI-art", "AI made", "made with AI", "AIart", tool names (Stable Diffusion,
 *    Midjourney, NijiJourney, NovelAI, SDXL, DALL-E);
 *  - an isolated capital AI marker in a title: [AI], (AI), {AI}, 【AI】, #AI, a leading "AI:" / "AI |", or a trailing
 *    "| AI" / "- AI";
 *  - a genre/tag that is just AI (or one of the phrases); a person or series named Ai is a name, not a tag.
 */

const PHRASE =
  /\b(?:ai[\s_-]*(?:generated|gen|art|artwork|arts|made|created|creation|images?|imagery|pics?|render(?:s|ed)?|enhanced|porn|hentai|nudes?|waifus?|girls?)|made\s+(?:with|by|using)\s+ai|aiart|aigenerated|aigen|stable[\s_-]*diffusion|mid[\s_-]?journey|niji[\s_-]?journey|novel[\s_-]?ai|sdxl|dall[\s_-]?e)\b/i;
const MARKER = /(?:[[({【「]\s*AI\s*[\])}】」]|(?:^|\s)#AI\b|^\s*AI\s*[:|｜]|[|｜–-]\s*AI\s*$)/;

/** isAiTag answers (the same tag names on every list page and genre list; a long regex is slow without a JIT). */
const aiTags = new Map<string, boolean>();

/** A tag/genre name that means "made by AI". */
export function isAiTag(name: string): boolean {
  let v = aiTags.get(name);
  if (v === undefined) {
    v = isAiTagOf(name);
    if (aiTags.size >= 50_000) aiTags.clear();
    aiTags.set(name, v);
  }
  return v;
}

function isAiTagOf(name: string): boolean {
  const n = name.trim();
  if (!n) return false;
  if (/^a\.?i\.?$/i.test(n)) return true;
  return PHRASE.test(n);
}

/** A post whose title or genre tags say it was made by AI. */
export function isAiMade(post: { title?: string; groups?: { kind: string; name: string }[] }): boolean {
  const t = post.title ?? '';
  if (t && (PHRASE.test(t) || MARKER.test(t))) return true;
  return (post.groups ?? []).some((g) => g.kind === 'genre' && isAiTag(g.name));
}
