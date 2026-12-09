/**
 * Galleries keep only images and videos from a site. Everything an adapter returns passes mediaUrl(): a URL
 * must be https/http, must not point at an ad, popup or tracking network, and must not be a page, script,
 * app or archive. (The page's CSP already blocks every script, frame, form and fetch the site could
 * bring; this list stops ad images and ad videos from showing up as "photos" or "streams".)
 */

/** Ad, popunder, redirect and tracking networks (a host or any subdomain of it). */
export const BLOCKED_HOSTS: readonly string[] = [
  // ad exchanges and display networks
  'doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'googletagservices.com', 'googletagmanager.com',
  'google-analytics.com', 'adservice.google.com', 'amazon-adsystem.com', 'adnxs.com', 'adsrvr.org', 'rubiconproject.com',
  'pubmatic.com', 'openx.net', 'criteo.com', 'criteo.net', 'taboola.com', 'outbrain.com', 'revcontent.com', 'mgid.com',
  'media.net', 'yieldmo.com', 'smartadserver.com', 'adform.net', 'casalemedia.com', 'sharethrough.com', 'teads.tv',
  'zemanta.com', 'adcolony.com', 'applovin.com', 'unityads.unity3d.com', 'inmobi.com', 'bidswitch.net', '33across.com',
  // popunder / redirect / adult ad networks
  'popads.net', 'popcash.net', 'propellerads.com', 'propellerclick.com', 'adsterra.com', 'adsterratools.com',
  'exoclick.com', 'exosrv.com', 'exdynsrv.com', 'juicyads.com', 'trafficjunky.com', 'trafficjunky.net', 'trafficstars.com',
  'tsyndicate.com', 'ero-advertising.com', 'plugrush.com', 'hilltopads.net', 'clickadu.com', 'clickaine.com', 'adcash.com',
  'admaven.com', 'ad-maven.com', 'onclickads.net', 'onclkds.com', 'popmyads.com', 'richpush.co', 'pushground.com',
  'monetag.com', 'galaksion.com', 'trafficfactory.biz', 'adxpansion.com', 'twinrdsrv.com', 'realsrv.com', 'a-ads.com',
  'bidvertiser.com', 'yllix.com', 'adspyglass.com', 'evadav.com', 'clickadilla.com', 'magsrv.com', 'pemsrv.com',
  'syndication.realsrv.com', 'aclib.net', 'acint.net', 'highperformanceformat.com', 'profitablegatecpm.com',
  'highcpmgate.com', 'effectivegatecpm.com', 'displayvertising.com',
  // trackers and analytics
  'scorecardresearch.com', 'quantserve.com', 'hotjar.com', 'mixpanel.com', 'segment.io', 'facebook.net', 'connect.facebook.net',
  'analytics.twitter.com', 'ads-twitter.com', 'clarity.ms', 'yandex.ru', 'mc.yandex.ru', 'histats.com', 'statcounter.com',
  'addthis.com', 'sharethis.com', 'cloudflareinsights.com', 'onesignal.com', 'pushcrew.com', 'pushnami.com',
];

const BLOCKED = new Set(BLOCKED_HOSTS);

/** Files that are never an image or a video. */
const NOT_MEDIA = /\.(?:html?|php|aspx?|jsp|js|mjs|css|json|xml|exe|msi|apk|ipa|dmg|pkg|deb|zip|rar|7z|tar|gz|bat|cmd|sh|scr|jar|swf|svg|pdf|mobileconfig)(?:[?#]|$)/i;

/** The host of an http(s) URL (lowercase), or null. */
export function hostOf(url: string): string | null {
  const m = /^https?:\/\/(?:[^/?#@]*@)?([^/?#:]+)/i.exec(url);
  return m?.[1] ? m[1].toLowerCase().replace(/\.$/, '') : null;
}

export function isBlockedHost(host: string): boolean {
  for (let h = host; h.includes('.'); h = h.slice(h.indexOf('.') + 1)) if (BLOCKED.has(h)) return true;
  return false;
}

/** The URL if it can be shown as a picture or played as a video, else undefined. */
export function mediaUrl(u: unknown): string | undefined {
  if (typeof u !== 'string' || u.length > 2048 || !/^https?:\/\//i.test(u) || /[\s<>"'`]/.test(u)) return undefined;
  const host = hostOf(u);
  if (!host || isBlockedHost(host)) return undefined;
  if (NOT_MEDIA.test(u)) return undefined;
  return u;
}
