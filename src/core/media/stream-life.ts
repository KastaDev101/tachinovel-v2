/**
 * How long a resolved video address may be kept (media/service.ts video, kept: true): sites put an expiry in the link
 * itself (expires=…, exp=…, X-Amz-Date + X-Amz-Expires, Akamai hdnts=exp=…, validto=…). A link is kept until a minute
 * before the earliest expiry it names (never past it), at most STREAM_KEEP_MAX_MS; a link that names none is kept
 * STREAM_KEEP_UNKNOWN_MS (the player's own memory, media-ui.ts RESOLVED_TTL_MS: a dead one is looked up again by the
 * player's rescue). Every expiry found counts, so the soonest one wins.
 */
export const STREAM_KEEP_MAX_MS = 6 * 3_600_000;
export const STREAM_KEEP_UNKNOWN_MS = 10 * 60_000;
/** Kept links stop being handed out this long before they expire (the player still has to start on it). */
export const STREAM_EXPIRY_MARGIN_MS = 60_000;

const EPOCH_PARAMS = /(?:^|[?&;~/,])(?:expires?|exp|e|validto|valid_to|valid-until|deadline|expiry|expiration|x-expires|ttl_until)=(\d{9,13})(?=$|[&;~/,#])/gi;

/** Seconds or milliseconds since 1970 → ms; anything outside 2001-2286 is not a timestamp. */
function epochMs(n: number): number | null {
  const ms = n > 1e12 ? n : n * 1000;
  return ms > 978_307_200_000 && ms < 9_999_999_999_999 ? ms : null;
}

/** "20261212T101500Z" (AWS SigV4) → ms. */
function amzDate(v: string): number | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(v);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])) : null;
}

/** The earliest expiry (ms) a link names, or null. */
export function linkExpiry(url: string): number | null {
  let soonest: number | null = null;
  const take = (t: number | null): void => {
    if (t !== null && (soonest === null || t < soonest)) soonest = t;
  };
  let text = url;
  try {
    text = decodeURIComponent(url);
  } catch {
    // a malformed escape: read it as it is
  }
  for (const m of text.matchAll(EPOCH_PARAMS)) take(epochMs(Number(m[1])));
  const date = /[?&]X-Amz-Date=(\d{8}T\d{6}Z)/i.exec(text)?.[1];
  const secs = /[?&]X-Amz-Expires=(\d{1,7})(?=$|&)/i.exec(text)?.[1];
  if (date && secs) {
    const at = amzDate(date);
    if (at !== null) take(at + Number(secs) * 1000);
  }
  return soonest;
}

/** Until when (ms) a stream may be handed out again from the kept copy; ≤ now = don't keep it. */
export function keepUntil(stream: { url: string; variants?: { url: string }[] }, now: number): number {
  const urls = [stream.url, ...(stream.variants ?? []).map((v) => v.url)].filter((u): u is string => typeof u === 'string');
  let expiry: number | null = null;
  for (const u of urls) {
    const e = linkExpiry(u);
    if (e !== null && (expiry === null || e < expiry)) expiry = e;
  }
  if (expiry === null) return now + STREAM_KEEP_UNKNOWN_MS;
  return Math.min(expiry - STREAM_EXPIRY_MARGIN_MS, now + STREAM_KEEP_MAX_MS);
}
