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
