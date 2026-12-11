# Outside-user tests: six personas (QA track 3, 2026-12-11)

## Method

**Setup:**
- The built personal app (branch media-galleries, uncommitted tree of 1:10 AM), in the PC shell: WebKit, Capacitor's real native-bridge.js and the built core in a vm.
- 440×956, dark, demo mode for Manhwa and Anime. Novels used the crawler's synthetic web (`tests/crawler/fake-web.ts`). No real site was contacted.
- Two app states:
  - **fresh**: an empty store, first launch;
  - **lived**: the crawler seed, with 9 novels in 3 categories, history, updates and downloads, plus the demo Manhwa library.

**How the personas worked:**
- Each acted as someone who has never seen the code. They used only what was visible: a list of what is on screen and tappable, plus screenshots I read.
- Tasks were done by tapping, typing and swiping.
- The driver script is `scratchpad/qa3/driver.ts` (HTTP-controlled). It is not part of the repo.

**Scores:** Nielsen's 10 heuristics, 1 (poor) to 5 (good), for what each persona touched. The table is at the end.

**Ranks:** P0 = blocks the task or loses data. P1 = the user fails or gives up without help. P2 = friction or confusion. P3 = polish.

**Fix column:**
- **FIXED** = changed in this pass. Proof is in "Fixes made".
- **REPORT** = another agent's file, or a taste call for the coordinator or owner.

---

## Issues, ranked

| # | P | Persona | Issue (what the user hit) | Heuristic | Fix |
|---|---|---|---|---|---|
| 1 | P1 | e | **No sleep timer anywhere.** The commuter looks in the Listen player and finds speed, volume and voice, but no sleep timer. Native already has one: `NarrationPlugin.setOptions {sleepMinutes}` calls `NarrationController.setSleepTimer`, which pauses playback. No screen called it, so it was built but unused. | H7 flexibility, H6 recognition | **FIXED**: a Sleep timer row in the Listen player (chips for Off, 15, 30, 45 and 60 min). The label counts down ("Pauses in 12 min") and returns to Off when the timer runs out. |
| 2 | P1 | c | **The series page offers the wrong chapter.** Steps: open ch 1, tap Next chapter, leave ch 2 on its first page. The Manhwa series page then says "Start Reading · Chapter 1", while History and the library tile both say "Chapter 2". Cause: `resumeChapter` (reader-logic.ts) only counts a chapter as in progress when `lastPage > 0`. The real fix is to resume from `manga.progress.last`, which the library's Continue button already uses. Counting page 0 as in progress would break Mark as Unread, which writes page 0. | H1 visibility, H4 consistency | **REPORT**: series.tsx was being edited by the series-page agent (changed 3 min before). Fix: `resumeChapter(list, lastKey)`, where `lastKey` comes from `mangaCall('manga.progress.last')`. Prefer that chapter when it isn't read; if it is read, take the one after it. |
| 3 | P1 | a | **First run never mentions Manhwa, Anime or ERO.** All three intro cards were about novels. The only way into the other sections is a grid icon labelled "Novels". First-time persona: "where is manhwa?" | H6 recognition, H10 help | **FIXED**: a 4th intro card (personal flavor only), "Novels, manhwa, anime and more", explains the bottom-left button. Done as a build patch in tools/v1-wording.ts. |
| 4 | P1 | b | **Tachimanga import is hidden from the Tachimanga user.** They open Settings › Backup & Restore and find only TachiNovel's own restore. Import lives only under Manhwa › More. | H6, H7 | **FIXED**: Settings › Backup & Restore has "Import from Tachimanga…", with a footer saying what it brings. After import, an open Manhwa Library reloads (`announceBackupRestored`). |
| 5 | P1 | c | **Pulling the Manhwa Library said nothing.** The update check ran, but nothing told the user. Web Novels shows "3 new chapters found" or "Your library is up to date". | H1 visibility | **FIXED**: Manhwa says what it found, including series that couldn't be checked (`src/ui/shell/update-result.ts`). Anime is not fixed yet: the anime-lists agent was editing `anime/library.tsx`, and `anime.updates.list` returns a list, not counts. |
| 6 | P1 | c | **A daily new-chapter check has no home.** Manhwa has no Updates list (owner decision, 2026-12-10). New chapters show only as cover badges, a tab dot, and "New Chapters" inside Sort & Filter. That filter shows series, not the chapters that came out today. Heavy readers (Mihon, Tachimanga) work from a by-date chapter list. | H6, H7 | **REPORT** (taste call): keep no Updates tab, but add a visible "N new" chip on the Library when the filter has results, or an Updates screen under More (Anime has "New Episodes" in More; Manhwa doesn't). |
| 7 | P2 | c | **"Unread" and "New Chapters" read like the same filter** in Sort & Filter. The difference is that "New Chapters" means unread and found by the last check. | H2 match, H4 | **REPORT**: rename to "Has Unread" / "New Since Last Check", or add one-line subtitles. |
| 8 | P2 | c, f | **Library headers differ by section:** Novels shows Search, Filter and ⋯ (Update Library, Select…). Manhwa shows ✓ (Select), Search and Filter, with no update action. Anime shows nothing until a show is added. The ✓ icon has no visible label. | H4 consistency | **REPORT** (design-audit area): give every section the same header set, plus "Update Library" in Manhwa and Anime. |
| 9 | P2 | c | **The series ⋯ menu has three near-duplicates:** "Migrate to Another Source", "Find on Other Sources" and "Search All Sources". A user can't tell which one moves their progress. | H2, H4 | **REPORT**: keep Migrate. Merge the other two into "Also On Other Sources…" with the search inside it. |
| 10 | P2 | c | **The Manhwa reader's bottom bar is all bare icons:** a phone, ←, →, a book, ↓ and Aa. The Novels reader has a label under every icon. | H6, H4 | **REPORT**: reader-bar redesign helper's area. |
| 11 | P2 | f | **Migrate "No Results" said "No source has anything called …"**, even though the current source obviously has it. Only the other sources were searched. | H2 | **FIXED**: the message now reads "No other source has…". |
| 12 | P2 | b | **The import summary said "tap one to find it in another source"** inside an alert, where the titles can't be tapped. | H2 | **FIXED**: the alert now reads "in the Manhwa Library, tap one to find it in another source". |
| 13 | P2 | a, b | **Wrong paths in the app's own help:** What's New said "More › Backup & Restore", and Help said "open More › Backup & Restore" and "More › Backup & Restore › Export Library List". In v2 that screen is Settings › Backup & Restore. | H10 | **FIXED**: v2-text.ts, plus two wording patches. What's New keeps its id, so the owner isn't shown the sheet again. |
| 14 | P2 | f | **No way to list series whose source is gone.** After a Tachimanga import with 40 "Source missing" series, the user has to find each tile by eye. Bulk Migrate exists, but you can't select only the dead ones. | H7 | **REPORT** (small feature): a "Source Missing" filter in Sort & Filter. Then Select All → Migrate handles them all. |
| 15 | P2 | d | **The download sheet shows no size** ("All Unwatched (6)" at 1080p). The total (1.1 GB) appears only on the Downloads tab afterwards. That matters before a flight. | H1 | **REPORT**: add "≈ 1.1 GB" to each action, from the per-episode estimate the Downloads rows already show. |
| 16 | P2 | all | **Tab names differ by section:** ERO uses Home/Saved/Downloads/Recent/Watch with no More tab. The others use Library/Browse/Downloads/History/More. "Recent" and "History" are the same idea. | H4 | **REPORT** (taste call). |
| 17 | P3 | a | **Browse's "Add more sources" card ended in "These work well right now:"** with nothing under it, whenever no suggestion was left (all installed, or none known). | H2, H8 | **FIXED**: with no suggestions, it reads "See All Extensions lists every one you can add". |
| 18 | P3 | c | **Manhwa covers print the title twice**, on the cover and under it. Novels print it on the cover only. Downloads appears both as a tab and as a More row (Novels and Manhwa). | H8 minimalism | **REPORT** (design audit). |
| 19 | P3 | e | **Listen from here moved the reading position back** from 69 % to 49 %, because it starts from a paragraph above the screen. That can surprise the user. | H1 | **REPORT**: start from the first fully visible paragraph. |
| 20 | P3 | a | **More › App Settings switches the whole app** to the Settings section. Getting back to Novels means finding "Web Novels" in the section bar; there is no Back. | H3 control | **REPORT**: push the Settings screen inside Novels, or show a "Back to Web Novels" chip. |
| 21 | P3 | c | **Library sort has no ascending/descending switch** (Mihon has one). | H7 | **REPORT**. |
| 22 | P3 | c | **The Manhwa library grid isn't virtualized** and has no `content-visibility`. It renders fine with demo-sized libraries. A 300-series library wasn't measured (the demo has 108 series). | H7 (speed) | **REPORT**: measure on the phone with a 300-entry backup before changing anything. |

**Worked well, no action needed:**
- Anime's Watch Now → Next Episode → Continue Watching flow, and the Download Episodes sheet: toast "Downloading 6 episodes", the Downloads tab with sizes, Wi-Fi only.
- Manhwa's Select toolbar (Read, Unread, Category, Download, Migrate, Remove; All/Invert).
- Bulk Migrate's "Look for them in" step.
- Narration highlighting the paragraph being read.
- Every empty state seen: Anime library, Manhwa history, ERO home.

---

## Persona walk-throughs

**(a) First-time user (fresh install)**
1. Saw three intro cards about novels, then landed in Browse with one source and "Add more sources … These work well right now:" over nothing.
2. In More, found nothing about manga or anime. Found the sections only by trying the grid icon.
3. Hesitations: "Novels" under a grid icon, the dangling colon, What's New talking about "the previous version".

**(b) Switching from Tachimanga**
1. Went to Settings › Backup & Restore: only "Restore from Files…" (a TachiNovel backup), so a dead end. *(fixed, #4)*
2. Found "Import from Tachimanga" by browsing Manhwa › More. The picker opens with a toast: good.
3. The summary alert lists series kept as "Source missing" and tells the user to tap them, but they can't be tapped in the alert. *(fixed, #12)*
4. Finding a series afterwards: the Library search works. There is no "Source Missing" filter. *(#14)*

**(c) Heavy manhwa reader (daily check)**
1. Opened the Manhwa Library and pulled to refresh: no feedback. *(fixed, #5)*
2. Looked for Updates: not in the tabs, not in More. Found "New Chapters" in Sort & Filter after three taps. *(#6, #7)*
3. Read ch 1, tapped Next, left. The series page then offered ch 1 again. *(#2)*
4. The reader bar icons needed guessing. *(#10)*

**(d) Anime binger**
1. Browse → Watch Now → tap to show controls → Next Episode → close.
2. "Continue Watching" appeared, and Details showed "Continue E2".
3. Download Episodes → All Unwatched gave a toast. The Downloads tab grouped by show with sizes.
4. Only gap: no size before downloading. *(#15)*
5. Next Episode at 0:02 marked E1 watched. That's acceptable (Next means done).

**(e) Commuter (narrated novel)**
1. Library → Continue reading → Listen. Playback started, with the paragraph highlighted and a mini player.
2. In the Listen player: −15/+15, Next chapter, speed, volume, voice, Continue Listening.
3. No sleep timer. *(fixed, #1)*
4. Lock screen and CarPlay are native, so they weren't testable here.

**(f) Tidying the library**
1. Manhwa: Select (✓) → tap a tile → toolbar; All/Invert; Migrate on 1 or 2 series.
2. Novels: Select is under ⋯ › Select Novels. Anime: the "Add to Library" list sheet (the anime-lists agent's work in progress).
3. Inconsistent entry points. *(#8)*
4. The migrate "No Results" wording was wrong. *(fixed, #11)*

---

## Nielsen scores (1-5)

| Heuristic | a | b | c | d | e | f |
|---|---|---|---|---|---|---|
| H1 Visibility of system status | 3 | 3 | 2 → 3 | 4 | 4 | 4 |
| H2 Match with the real world (words) | 3 | 3 | 3 | 4 | 4 | 3 → 4 |
| H3 User control and freedom | 3 | 4 | 4 | 4 | 4 | 4 |
| H4 Consistency and standards | 3 | 3 | 2 | 4 | 3 | 2 |
| H5 Error prevention | 4 | 4 | 4 | 4 | 4 | 4 |
| H6 Recognition rather than recall | 2 → 3 | 2 → 4 | 2 | 4 | 3 | 3 |
| H7 Flexibility and efficiency | 3 | 3 | 3 | 4 | 2 → 4 | 3 |
| H8 Aesthetic and minimalist design | 4 | 4 | 3 | 4 | 4 | 4 |
| H9 Help users recover from errors | 4 | 4 | 4 | 4 | 4 | 4 |
| H10 Help and documentation | 2 → 3 | 2 → 3 | 3 | 3 | 3 | 3 |

An arrow (→) means the score after this pass's fixes. The weakest areas are consistency across the five sections (H4) and finding features that exist but sit one level too deep (H6).

---

## Fixes made in this pass

Each fix was checked on screen in the PC shell after a rebuild, plus unit tests in `tests/qa-user-tests.test.ts`.

| Fix | Files | Proof |
|---|---|---|
| Sleep timer in the Listen player | `src/ui/native/car-mode.ts`, `src/ui/native/listen-controls.ts` (`SLEEP_PRESETS`, `sleepChip`, `sleepLabel`) | Tapping 30 min sends `Narration.setOptions {"sleepMinutes":30}` and the label reads "Pauses in 30 min". Moving the clock 16 min past a 15 min timer turns it back to Off. Off sends `{"sleepMinutes":0}`. A test checks the Swift side reads `sleepMinutes` and pauses. |
| Manhwa pull-to-refresh result toast | `src/ui/shell/update-result.ts` (new), `src/ui/manga/library.tsx` | The demo pull shows the toast "Your library is up to date". Unit test covers found / failed / up to date. |
| Intro card for the sections (personal flavor) | `tools/v1-wording.ts` | The fresh install shows 4 cards; card 3 is "Novels, manhwa, anime and more". |
| Import from Tachimanga in Backup & Restore, and reload after import | `tools/v1-backup.ts`, `src/ui/native/backup-ui.ts` | The row shows between Include ERO and Daily backup. Tapping it gives the toast and opens the picker (`pickFile`). Cancelling stays silent. |
| Help and What's New paths | `src/ui/native/v2-text.ts`, `tools/v1-wording.ts` | The build applies each patch exactly once (test). |
| Get-started card copy | `tools/v1-wording.ts` | Fresh Browse reads "See All Extensions lists every one you can add". |
| Migrate empty-state and import-summary wording | `src/ui/migrate/migrate-screen.tsx`, `src/ui/native/backup-ui.ts` | Copy only. |

**Budgets after the change:** ui-manga.js 147.7/160 KB, index.html 1058.8/1100 KB.
