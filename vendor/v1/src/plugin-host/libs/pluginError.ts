/**
 * @libs/pluginError — LNReader's plugin error helpers (LNReader/lnreader-plugins src/lib/pluginError.ts and the
 * PluginError messages of src/types/constants.ts, MIT). 46 of the 394 plugins in the v3.0.0 index require it
 * (FreeWebNovel and the other ReadNovelFull sites among them); without it they failed to load.
 */

export const PluginError = {
  Captcha: 'Captcha error, please open in webview',
  Cloudflare: 'Cloudflare is blocking requests. Try again later.',
  RateLimited: 'Too many requests (429). Please try again later.',
  NotFound: 'Content not found (404), it may have been removed from this source.',
  NovelNotFound: 'Novel not found (404), it may have been removed from this source.',
  ChapterNotFound: 'Chapter not found (404), it may have been removed from this source.',
  AuthRequired: 'Authentication required. Please log in via WebView.',
  EmptyContent: 'No readable content was found.',
  InvalidResponse: 'Invalid response from source.',
  NetworkError: 'Could not reach site, please try to open in webview.',
} as const;

export type PluginErrorCode = (typeof PluginError)[keyof typeof PluginError];

export interface PluginErrorOptions {
  status?: number;
  message?: string;
  url?: string;
}

export type PluginErrorInstance = Error & { code: PluginErrorCode; status?: number; url?: string };

export interface CheckResponseOptions {
  search?: boolean;
  notFoundCode?: PluginErrorCode;
  message?: string;
}

/** What checkResponse reads (the shim's own Response, or any fetch Response). */
interface ResponseLike {
  ok: boolean;
  status: number;
  url?: string;
}

const CODES: readonly string[] = Object.values(PluginError);

const STATUS_TO_CODE: Readonly<Record<number, PluginErrorCode>> = {
  401: PluginError.AuthRequired,
  403: PluginError.Cloudflare,
  404: PluginError.NotFound,
  429: PluginError.RateLimited,
  503: PluginError.Cloudflare,
};

const CHALLENGE_TITLES: readonly string[] = [
  'bot verification',
  'you are being redirected...',
  'un instant...',
  'one moment...',
  'just a moment...',
  'redirecting...',
  'attention required! | cloudflare',
];

const APP_STORE_URL = /^https?:\/\/(?:play\.google\.com|apps\.apple\.com)(?:[/?#]|$)/i;

const isAppStoreRedirect = (url?: string): boolean => Boolean(url && APP_STORE_URL.test(url));

/** "www.example.co.uk" → "example.co": the host without "www." and its last label. */
function hostBase(url: string): string {
  const host = (/^https?:\/\/([^/?#]+)/i.exec(url)?.[1] ?? '').toLowerCase().replace(/^www\./, '');
  if (!host) return '';
  const parts = host.split('.');
  if (parts.length > 1) parts.pop();
  return parts.join('.');
}

export function createPluginError(code: PluginErrorCode, options?: PluginErrorOptions): PluginErrorInstance {
  const error = new Error(options?.message || code) as PluginErrorInstance;
  error.name = 'PluginError';
  error.code = code;
  if (options?.status !== undefined) error.status = options.status;
  if (options?.url) error.url = options.url;
  return error;
}

export function httpError(status: number, message?: string, url?: string): PluginErrorInstance {
  const code = STATUS_TO_CODE[status] ?? PluginError.NetworkError;
  const fallback = code === PluginError.NetworkError && status ? `Could not reach site (${status}), please try to open in webview.` : code;
  return createPluginError(code, { status, message: message || fallback, ...(url ? { url } : {}) });
}

export function checkResponse<T extends ResponseLike>(response: T, options?: CheckResponseOptions): T {
  if (response.ok || (options?.search && response.status === 404)) return response;
  if (response.status === 404 && options?.notFoundCode) {
    throw createPluginError(options.notFoundCode, { status: response.status, ...(options.message ? { message: options.message } : {}), ...(response.url ? { url: response.url } : {}) });
  }
  throw httpError(response.status, options?.message, response.url || undefined);
}

export function isChallengeHtml(html: string, requestUrl?: string, responseUrl?: string): boolean {
  if (isAppStoreRedirect(responseUrl)) return false;
  if (requestUrl && responseUrl) {
    const asked = hostBase(requestUrl);
    const got = hostBase(responseUrl);
    if (asked && got && asked !== got) return true;
  }
  const title = (/<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] ?? '').trim().toLowerCase();
  if (!title) return false;
  return CHALLENGE_TITLES.includes(title) || /\bcloudflare\b/i.test(title);
}

export function assertNoChallenge(html: string, requestUrl?: string, responseUrl?: string, message?: string): void {
  if (isAppStoreRedirect(responseUrl)) {
    throw createPluginError(PluginError.InvalidResponse, {
      message: message || 'Site redirected to an app store; content is unavailable on the web.',
      ...(responseUrl ? { url: responseUrl } : {}),
    });
  }
  if (isChallengeHtml(html, requestUrl, responseUrl)) {
    const url = responseUrl || requestUrl;
    throw createPluginError(PluginError.Captcha, { status: 403, ...(message ? { message } : {}), ...(url ? { url } : {}) });
  }
}

export function isPluginError(error: unknown): error is PluginErrorInstance {
  if (!(error instanceof Error)) return false;
  const code = (error as Partial<PluginErrorInstance>).code;
  return typeof code === 'string' && CODES.includes(code);
}
