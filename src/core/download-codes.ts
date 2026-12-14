/**
 * Failure codes the download queues share (anime, manga, galleries) and the native downloaders send.
 *
 *   NO_SPACE  the iPhone is full: the item waits for free space and is tried again later, without using up a try
 *             (AnimeAssetDownloads.swift sends it for a full disk while saving or placing an episode).
 */
export const NO_SPACE = 'NO_SPACE';
/** How long a download waits for free space before it is tried again. */
export const NO_SPACE_WAIT_MS = 10 * 60_000;
/** What a waiting download says in its list. */
export const NO_SPACE_MESSAGE = 'Waiting for free space on the iPhone';

/**
 * A step that needs the app on screen (a page rendered by the site's own script in a hidden web view, or a site's
 * check): iOS freezes web views while the app is in the background, so there the item isn't failed. It waits for the
 * app to come back to the front, without using up a try (src/core/downloads/foreground.ts).
 */
export const FOREGROUND_ONLY = 'FOREGROUND_ONLY';
/** What a waiting item says in its list. */
export const FOREGROUND_ONLY_MESSAGE = 'Waits for the app to be open';
/** When no "back in front" signal comes (older app builds), it is tried again after this long. */
export const FOREGROUND_WAIT_MS = 10 * 60_000;
