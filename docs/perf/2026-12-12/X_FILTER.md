# Site x: lists show only posts that fit ERO (2026-12-12)

Owner ask: site x lists sometimes showed random posts that are not what ERO is for. Generic words only here: field
names and counts, no content. Tested with synthetic fixtures only; no real request was made.

## What let other posts through (adapter 1.4.0, read from its code)

| List | Call | What 1.4.0 kept |
|---|---|---|
| For You (latest) | HomeTimeline | any post with photos/video; ads skipped (promoted- entries, promotedMetadata) |
| Following feed | HomeLatestTimeline | any post with photos/video |
| Search | SearchTimeline (Top, then Latest) | any post with photos/video (filter:media in the query) |
| A person's posts | UserMedia, or a from: search with filters | any post with photos/video |
| Bookmarks | Bookmarks | any post with photos/video (his own saves) |

- **No adult-content check anywhere.** The answers carry site x's own marks, but the adapter never read them, and
  its slim cache copies (slimTweet / slimMedia / slimUser) dropped them:
  - `legacy.possibly_sensitive` on the post;
  - `sensitive_media_warning` (older name `ext_sensitive_media_warning`) on each media item, with the keys
    `adult_content`, `graphic_violence` and `other`;
  - `legacy.possibly_sensitive` on the author (an account x marks as sensitive).
- **Suggestion modules were read as posts.** readTimeline took tweets from every module entry except promoted-.
  Topic, trend, community and related-post rails therefore added their posts to For You.
- **Quotes without media of their own were dropped**, even when the quoted post had media.

## What 1.5.0 does

The adapter is `tachinovel-private/media/sitex.js` 1.5.0 (backup of 1.4.0: `sitex.v1_4_0.bak.js`).

- **Every list card carries `sensitive`**, read by `sensitiveOf` in this order:
  1. a media warning with `adult_content` or `other` → true;
  2. a media warning for `graphic_violence` only → false (not ERO);
  3. else the post's `possibly_sensitive`;
  4. else the author's `possibly_sensitive`;
  5. no mark at all → false. This fails closed: the post is hidden, never shown as if it were marked.
- **Retweets and quotes are judged by the post the card shows.** A retweet shows the original post. A quote with no
  media of its own shows the quoted post when that one has media, and that post is checked (and kept as its own
  detail, so opening it costs no request). A quote that is itself a reply is still dropped.
- **Non-post modules are dropped by entry id** (`NOT_POSTS`): promoted-, superhero-, who-to-follow, who-to-subscribe,
  toptabsrpusermodule, topic(s)-, trend(s)-, explore-, community-to-join, communities-, list-to-follow, lists-,
  messageprompt-, relevanceprompt-, rux-, tweetdetailrelatedtweets, related-, bookmarked-tweet-prompt. Post entries
  (tweet-, home-conversation-, profile-grid-) stay.
- **Bookmarks are untouched:** no mark on their cards, no quote swap, never filtered.
- **The cache shape has a version** (`SLIM_V` = 2 on cached timeline pages). Pages stored by 1.4.0 lack the marks, so
  they are not read back after an update; they are fetched again.
- **Diagnostics log counts only.** When a page has media posts with no mark at all, the log says
  `<operation>: N of M media posts carry no sensitive mark (hidden)`. If that line shows up for every page of a
  list, site x has stopped sending the flag on that list.

## App side (generic, small)

- `MediaPost.sensitive?: boolean` in `src/core/media/contract.ts`, kept by `cleanPost`.
- `service.ts` `unmarkedTest`: a post with `sensitive === false` is left out unless its person or series is followed
  in ERO for that source. It applies in the two places every list already goes through:
  - `filteredIn`: Latest, the feed tabs, search, a person's posts, media.list gathers (Search All, Watch, mixed
    lists) and ERO Home's lists;
  - `shownTest`: ERO Home's "new" counts and the For You (taste) pool.
- **Lists stay endless.** media.list keeps reading pages until a screen of shown posts is in (the same path hide-AI
  and hidden people already use), so a sparse list still fills.
- **Counts stay accurate:** the "new" counts are taken over shown posts only.
- Posts without the field (every adult-only site, bookmarks) always pass.
- **No per-source setting** ("X: Only Sensitive Media"). It would need a prefs field, a new bridge method and a
  Settings > ERO row, in files other helpers are editing right now. Followed people are the way to let an account's
  unmarked posts through.

## Tests (synthetic fixtures)

- **`tachinovel-private/media/test-sitex-offline.mjs`: 45 pass, 0 fail.** The mock ctx answers only fixture URLs and
  refuses anything else (0 refused). Run against the 1.4.0 backup, the same test fails 22 checks and then crashes.
  Cases covered:
  - media + sensitive, media not sensitive, warning kinds, account-only mark, no mark;
  - text only, reply, promoted (both forms), topic module, conversation module;
  - quotes (with and without their own media), retweet;
  - Bookmarks untouched;
  - Following, search and the media grid carry marks;
  - post() needs no request;
  - paging past a page with no media posts;
  - old cache ignored, new cache read back.
- **`tests/media-sensitive.test.ts`: 6 pass.** Covers:
  - cleanPost;
  - every list kind hides unmarked posts;
  - media.list fills a screen when only 1 post in 30 is marked;
  - a followed person passes, and unfollowing hides their posts again;
  - bookmarks unfiltered;
  - ERO Home list and "new" count (1 shown vs 30 raw; 4 with a followed person).

## Gaps

- **Field presence per list is Likely, not Measured.** The flags are standard in site x's post objects, but no real
  answer was read, and no real request is allowed here. The diagnostics count line shows on the phone whether a list
  lacks them.
- **A list already open keeps its buffer until it is refreshed or reopened** after a follow or unfollow. The buffer key
  holds the hide prefs, not the follows.
- **Fewer posts per request:** a sparse list reads more site pages per screen. The adapter's own rate pacing still
  applies: the list pauses with "X is busy" rather than spend past the budget.
