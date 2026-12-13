# ERO players: one tap, no jumps, reels ready (2026-12-12)

Owner: "when you click into a photo/video one, you have to click on the video again to get it to play and then it
reformats then which is weird". Also: reels reformat on "source 2", and the bar's Watch tab only repeated the Watch
buttons.

Bench: `npm run bench:reels` (tools/bench-reels.ts runs tests/shell/reels.shell.ts: built UI + core, PC shell,
personal flavor, 393×852, demo galleries only). The demo sites are in tests/crawler/fake-gallery.ts; its variant 2 is
a slow site like "source 2": no sizes on its lists, post page 1.1 s, video lookup 2.5 s, landscape videos under
portrait covers, photo+video posts. Videos run on a stand-in decoder (tests/crawler/video-sim.ts), because this
WebKit decodes no video. Each frame is traced by tests/crawler/reels-probe.ts. It records the player box, the title
under it and the picture in the box (the poster or the video, as actually drawn with object-fit). "Moved" means the
largest change in place or size of any of these while it is on screen.

## Before / after (Measured)

| | Before | After |
|---|---|---|
| Photo+video post (slow site): taps to play | **2** (the open tap, then a tap on the video) | **1** |
| Same, picture moved when the video started | **222.6 px** (portrait poster 162×217 → video 385×217) | **0 px** (poster already in the video's frame) |
| Same, open → first frame | 5,645 ms (it waited for the 2nd tap) | 4,072 ms = the site's own 3.6 s + ~0.3 s app (floor: the site) |
| Video post from History: taps / moved | 1 / not traced | 1 / 0 px, first frame 337 ms |
| Reels, fast site: reels whose picture moved once on screen | **8 of 12**, 227 px each | **0 of 12** |
| Reels, slow site ("source 2"): reels whose picture moved | **6 of 6**, 227 px each | **0 of 6** |
| Swipe end → next reel playing | already early (−340..+20 ms) | same (−338..+19 ms; negative = playing before the swipe ends) |
| Video elements alive / slides in the page | ≤ 4 / ≤ 7 | same (≤ 4 / ≤ 7, 122-129 nodes, flat over the swipes) |
| App script per swipe | not measured | 4-6 ms, longest callback 3 ms, none over 16 ms |
| Watch tab (bottom bar) | opened "Watch" **at video 104 of 105** (its end card) | "For You", starts at video 1 = my best match |
| index.html | 1,100 KB budget | my changes +3.9 KB, the photo viewer moved out −4.3 KB: **net −0.4 KB** |

## Root causes

1. **Second tap.** A grid tile of a photo+video post opened its page with `autoplay: false`, so the video waited
   (media-ui.ts tile click, ero-home.ts). Now every post with a video plays as its page opens. Sound follows the last
   choice. If iOS asks for a tap for sound, it plays muted and the sound button shows that. A page restored after a
   relaunch still waits for a tap.
2. **Post page reformat.** The box was always 16:9. The list's cover (often portrait, a photo of the set) showed in
   its own shape inside it. Then the poster was removed before the first frame, and the video appeared in another
   shape. Now the box takes the video's shape when the tap opens the post, and keeps it: the shape learned for that
   video, else the site's usual shape, else 16:9. Portrait is capped at 4:5, so the title stays on screen. The
   poster fills the exact frame the video will have, and fades only after the first frame.
3. **Reel reformat (both sites).** The poster was drawn in its own shape inside the video's frame. When the video took
   over, the picture jumped from 166×221 to 393×221. On "source 2" a portrait cover over a landscape video also set
   the frame. Now:
   - the poster fills the frame the video will have;
   - a reel takes the best known shape before it loads (learned > the stream's top version > the site's usual);
   - a reel on screen keeps its frame when a late real shape still shows whole and full size inside it (a wide video
     in a tall frame: the same picture, no resize; refit on rotation or a pinch);
   - a tall video arriving in a wide frame would shrink to a small picture, so there the frame takes the real shape
     once (the shape is learned, so the next time it is right from the start). The sweep's fit checks measure the
     picture the viewer sees.
4. **Watch tab opened at the end.** On the first page of a feed, the "Finding more…" card was placed before the slides.
   A layout read in between left it as the only snap point, so WebKit re-snapped to it. The slides now go in first.
   This also applies to every feed opened without a starting video (All Videos, Cosplay, genre and search Watch;
   Likely, same code path).

## Shapes learned

src/ui/media/aspect.ts keeps the shape of every video that played (post page and reels) on this phone, per video and
per site (the newest 3,000; localStorage `tachinovel.v2.videoShapes`). It is a cache, so it is left out of backups.
The second time a video opens, its box is right from the first frame. A site's first two videos teach its usual shape.

## Pooling video elements: not done (proven floor)

At most 4 `<video>` elements are alive (previous, current, next two; 3 on a slow network), and the count stays flat
over 40+ swipes. Creating one costs at most ~2-3 ms of script per swipe in total (Measured). A pooled element would
still need a new address (playSrc + quality watch + rescue chain per reuse), and iOS would still rebuild its player
for that address (Likely). Pooling would save under 3 ms per swipe and would add listener-leak risk to the quality
and rescue chains. The cost that mattered (the picture jumps) is fixed above.

## Not measurable on this PC

Frame gaps: this PC paints without a GPU. A playing reel repaints at ~200 ms a frame, and a paused one at 16 ms. So
the bench measures the app's own script time instead: no callback over 16 ms during swipes. The 120 Hz feel needs
the phone.

## Pictures (docs/design/reels/, 393 pt @3x)

- `before-post-both-loading.png` / `after-post-both-loading.png`: the slow site's photo+video post while the video is
  looked up. Before, the portrait cover sits small in a 16:9 box. After, it fills the video's frame.
- `after-post-both-playing.png`: the same box, now playing, same place and size.
- `after-post-photos.png`: a photo set (the viewer loads in the background while the page is read).
- `after-reel-slow-*.png`, `after-reel-portrait-*.png`: landscape and portrait reels, playing and mid-swipe.
- `foryou-hint.png`, `foryou-feed.png`: the Watch tab before 3 likes (newest + hint) and after (best match, liked).
