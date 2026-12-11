# UI tests on the simulator

CI job **`ios-ui-tests (simulator)`** runs an XCUITest end to end against the real app in the iOS
Simulator (`ci/ios-ui-tests.sh`, target `AppUITests`, scheme `AppUITests`):

1. first launch, onboarding (**Skip**);
2. Settings section (section switcher › Settings) › Backup & Restore › the sample backup › **Restore…** (native action sheet) › **Merge** ›
   **Install** (native alert: reinstall the demo source) › "Restored 1 novel and 1 source";
3. Settings › General (and back);
4. Library › **Alpha Story** › **Resume** › chapter 1 text, the Reading Tips sheet (**Got It**);
5. **Listen from here** › the mini player shows **Pause**: narration runs with the Apple (system) voice.

On the Library, Settings, novel and reader screens, and with the mini player showing, every control
in the app's accessibility tree (buttons, links, switches, sliders, tabs, text fields) must have a
VoiceOver label. The findings of all screens are reported together at the end, with the accessibility
tree attached. `tests/shell/a11y.shell.ts` checks the same on the PC for every PR and names the element.

A second test, `testSystemSheetsAndListenControls` (runs after the first, which restores the sample
backup it uses), taps the native-only surfaces for real (see also docs/qa.md):

6. Settings › Backup & Restore › **Restore from Files…** › the system document picker's **Cancel**; then the
   picker again, **swiped down** (UIKit calls no delegate method then): the next native popup (the backup's
   action sheet) must still appear, then it is dismissed (iOS 26 shows it as a menu without Cancel: a tap
   outside);
7. novel page › **Share** › the share sheet closed (its **Close**, or a tap outside: iOS 26 shows it as a
   popover without one);
8. reader › **Appearance**: the **Brightness** slider and **Keep screen awake** (native calls);
9. **Listen from here** (from the top of chapter 1: the reader reopens near the end of the short demo
   text) › mini player **Pause** / **Play** / **Pause**, each showing its effect, and a pause must still
   hold 3 s later › the reader's **Player** › car player **1.25×**, **Play**, **Pause**, **Back 15
   seconds**, **Forward 15 seconds**, **Next chapter** (while narration is still on: the demo's chapter 3
   is locked), **Close** › mini player **Stop** (narration may also end by itself there: chapter 2 lasts a
   few seconds; the mini player must go away either way); the app must still be running.

The job also fails when the app left a crash report (`App-*.ips`) during the run.

Screenshots of each step are the artifact **`ui-test-screenshots`** (`01-library-first-launch.png` …
`08-listening.png`, plus a screen recording). On a failure the job also keeps **`ui-test-logs`**: the
xcodebuild log, the fixture site's request log and the `.xcresult` bundle; the screenshots then include
`accessibility-tree.txt`, the app's accessibility hierarchy at the moment it failed.

## How it works

| Piece | What |
|---|---|
| `ios/App/AppUITests/AppUITests.swift` | The test. Reaches the web UI through accessibility (visible labels, `aria-label`s); native sheets and alerts directly |
| `tools/ui-fixtures.ts` | Synthetic fixtures only: serves the demo site (`tests/fixtures/demo-site`) and builds the sample backup with the built core (demo source, "Alpha Story", progress in chapter 1) |
| `ci/ios-ui-tests.sh` | Picks the simulator, makes a throwaway CA and a certificate for `novels.example.test`, trusts the CA in **that simulator only** (`simctl keychain add-root-cert`), points the name at 127.0.0.1 (`/etc/hosts`), serves the site on 443, runs `xcodebuild test`, exports the attachments |
| `CoreHost.installUITestBackup` | Debug builds only: a backup handed over in `TACHI_UITEST_BACKUP` (from the test runner) is placed where Backup & Restore lists backups (the synced store: Documents/backups in the simulator, which has no iCloud) |

The app talks to the fixture site over real HTTPS, so App Transport Security and the `https`-only rule
for source definitions run unchanged. The store flavor is used: nothing bundled or seeded, so the restored
demo source is the only one.

## Running it

It needs a Mac (Xcode 26). From the repo root after `npm ci`:

```sh
node tools/build.ts --flavor=store && npx cap sync ios
bash ci/ios-ui-tests.sh build/ui      # uses sudo once to add novels.example.test to /etc/hosts
```

Without CI's environment (`TACHI_UITEST_BACKUP`) the test skips itself, so running the `AppUITests`
scheme from Xcode by hand does nothing harmful.

## Changing the UI

The test finds elements by their visible text or `aria-label`. When a label it uses changes (for example
"Listen from here" or "Backup & Restore"), update `AppUITests.swift` in the same PR. Keep fixtures
synthetic: no real sites, novels or user data.

## Flakiness

The CI simulator runs on a busy VM (a first launch has taken 78 s, first paint 43 s), and the test has
failed for reasons that were not the app's:

| Seen | What the test does about it |
|---|---|
| A tap landed where a row *was*: its hit point was computed during v1's push animation (`{396,646}` while the row ends at x 386 once in place) | Every tap waits until the element stops moving (the same frame twice, 150 ms apart, its center on screen), then taps the element, or that fresh frame's center when XCUITest calls the element not hittable |
| A tap was swallowed, or a tab tap picked a moving "More" title instead of the tab | Taps that are safe to repeat (navigation, dismissing) check their effect (the next element appears, or the tapped one goes away) and tap again from a fresh snapshot, up to 3 times. Tabs are looked up in the bottom 30 % of the screen |
| Listen ran out of text mid-test (2026-10-12): it started one sentence before the end of chapter 1 (where the reader reopened); and the car player's "Next chapter" matched the reader's disabled one underneath, whose spot is the player's "Continue listening" row, so narration started chapter 2 over and Stop vanished with its end just before the tap | Listen starts from the top of chapter 1; car player controls are the last enabled match (`carControl`); the final Stop is tapped only while it is there, and the mini player must go away either way. (The same runs found a real bug: a pause during the system voice didn't hold, `HybridSpeechEngine.pause`) |
| The page went blank right after onboarding appeared: the web view kept only its scroll bars (a WebContent process that ended: the app reloads the page and rebuilds its screen stack, `WebContentRecovery.swift` and `src/ui/native/recovery.ts`) | Once the page has been seen, a web view without any readable element counts as blank: the test keeps a screenshot and the accessibility tree, waits up to 150 s for the reload, and starts the current step over: it skips onboarding again if it reappears, then goes back from the restored screens to the tab bar, where every step starts |
| The app's first HTTPS requests on a freshly booted simulator stopped at "asked to evaluate TLS Trust" and never reached the fixture site (2026-12-11, `app-network.log`: trustd had downloaded a trust store asset, restarted for it and was waiting to exit again behind a revocation-database update, while idle; a Safari probe 10 min earlier had worked). The restore's source reinstall timed out 3 times, the toast said "Restored 1 novel and 0 sources", and the novel page later had no chapters, failing far from the cause | `ci/ios-ui-tests.sh` builds first (`build-for-testing`, which covers most of that window), then has the simulator's Safari open the site, again every 60 s up to 10 min, until its request shows in the fixture log, and only then runs the tests (`test-without-building`); it prints how long that took. The restore step requires "and 1 source" and restores again when the source didn't come back (the app's own "Try again."), at most 3 rounds 30 s apart, each printing `UITEST-RETRY`. `app-network.log` keeps the app's resolver/TLS lines and trustd's |

Every workaround prints a `UITEST-…` line. `ci/ios-ui-tests.sh` turns those into warnings on the run,
and for a blank page it saves WebKit's own log lines about the WebContent process
(`webcontent-events.txt`, plus any WebContent crash report) to the `ui-test-screenshots` artifact. The
full app and WebKit log is `app-webkit.log` in `ui-test-logs`. A warning that comes back often is worth
reading: it may be a real problem in the app rather than the simulator.
