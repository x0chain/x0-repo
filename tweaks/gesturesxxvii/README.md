# gesturesxxvii

Android-style edge swipe gestures for [jinsb](../../README.md) on iOS 27.0вЂ“27.2.1.

| | |
|---|---|
| ID | `com.x0.gesturesxxvii` |
| Version | `0.1.1-alpha` |
| Section | Gestures |
| Devices | any (`only` is not set, so both regular iPhones and the two-display Duo) |
| Files | `package.json`, `tweak.js`, `icon.png`, `checksums.txt`, `SAFE_MODE.md` |

> **Status: alpha, not device-verified.** The gesture state machine, preference handling,
> app-bridge gates, action fallbacks and teardown are covered by a mock-jinsb test suite
> (`tests/run_tweak_tests.mjs`), and every SpringBoard selector used here was checked against
> jinsb's own tweak sources, theos headers or public iOS 27 research. Nothing in this repository
> has been run on a physical iPhone yet. See [Verification](#verification) and
> `docs/verification-matrix.md`.

## What it does

Swipe inward from the left or right edge of the screen. A small pill with an arrow appears at
the edge and grows as you pull. Release past the commit distance (or flick fast enough after
30% of the distance) and the configured action runs; otherwise the gesture is cancelled without
doing anything.

The tweak has two parts, and it is important to know which one you are getting:

| Part | When it applies | What is possible |
|---|---|---|
| **core-shell** | SpringBoard's own surfaces (home screen, app switcher, lock screen, вЂ¦) | Full edge-pan detection, indicator and action. This is the reliable part. |
| **app-bridge** | A foreground app is detected | Detection, indicator and gating only. The action is a **SpringBoard-level fallback** (dismiss the app switcher and/or ask SpringBoard to go home). It cannot pop a view controller inside the app. |

### Why the app-bridge cannot do a real in-app back

jinsb script tweaks run in a JavaScriptCore context inside the jinsb app process. They can call
and hook SpringBoard's Objective-C objects, but they cannot add code, gesture recognizers or
classes to another app, and they cannot pop that app's navigation stack. A true in-app back
would need a separate injection into each app, which jinsb does not offer.

So when a foreground app is detected, the app-bridge is honest about its limits:

- It shows the indicator and records what it *would* do.
- If the app is allowed, the action is a SpringBoard-level fallback: leave the switcher if it is
  open, otherwise simulate the Home button (which backgrounds the app). This feels like "back
  out of the app to the home screen", **not** "back one page".
- Denied apps show the indicator but never act. Excluded apps (or apps missing from the allow
  list, or any app when the bridge is Off) ignore the gesture completely: no indicator, no action.
- "Observe only" modes never act.

If you want a guarantee that gestures only ever work on SpringBoard surfaces, set
**In foreground apps** to **Off**. core-shell keeps working.

## How it works

1. Two narrow, transparent `UIWindow` strips (16 pt wide by default, `windowLevel` 1099, clear
   background, tagged `0x67783237` / `0x67783238`) sit at the left and right screen edge of the
   active SpringBoard scene, between the top and bottom margins.
2. `-[UIWindow sendEvent:]` is hooked once. Events for the two tagged strips are read for their
   single touch (`allTouches` в†’ `phase` в†’ `locationInView:nil`); every event, including ours, is
   passed to the original implementation. Events for any other window go straight through.
3. A pan state machine tracks inward distance `dx`, vertical drift `dy`, progress
   `dx / trigger_distance` and a smoothed inward velocity. It aborts on:
   - vertical drift larger than `dead_zone`,
   - moving back out through the edge (inward `dx < -16`),
   - more than one touch, an empty touch set, or a system cancellation,
   - a display geometry change mid-gesture,
   - a 12 s watchdog.
4. A full-screen, non-interactive indicator window (`windowLevel` 1100,
   `userInteractionEnabled = NO`, tagged `0x67783239`) holds one pill `UILabel` (30Г—42 pt,
   uniform capsule with `cornerRadius = min(width, height) / 2`, white bold arrow, blue
   background). Its alpha fades from 0.35 to 1.0 and it slides 4вЂ“18 pt inward with progress.
   The frame is clamped inside the scene and scaled uniformly on very small displays; the arrow
   points `в†’` from the left edge and `в†ђ` from the right.
5. Edge gestures are ignored in guarded system contexts: lock screen, Control Center, presented
   modal/alert sheets, and active keyboard/text entry. The check runs at touch-down and again at
   commit using guarded optional selectors only.
6. On release the gesture commits if `progress в‰Ґ 0.55`, or if `progress в‰Ґ 0.30` and the inward
   velocity is at least `fling_velocity`.
7. A 1 s maintenance timer refreshes geometry (rotation, resize, scene switch), re-attaches the
   overlay windows to the active scene if it changed, and runs the watchdog.

Only the active SpringBoard scene is covered. If the active scene cannot be found, or the hook
cannot be installed, or the strip windows cannot be created, **no overlay windows are left
behind** вЂ” there is never an invisible strip that swallows touches without the tweak running.

### Geometry

- Scene: `UIApplication.sharedApplication().windowSceneManager()` в†’
  `activeDisplayWindowScene`, then `embeddedDisplayWindowScene`, then `keyWindow.windowScene`.
  This is the same lookup jinsb's MilkyWay tweak uses.
- Bounds: the first window in `scene.windows` that is not one of ours (the approach DuoMirror
  uses on iOS 27), falling back to `scene.screen.bounds`.
- Safe-area insets are the maximum reported across all non-overlay scene windows (not just the
  first, whose `safeAreaInsets` can be zero on some SpringBoard background windows). Both
  4-element arrays and named `{top, bottom}` structs are accepted. If a phone-like display
  reports zero/missing insets, conservative Dynamic Island / home-indicator fallbacks apply
  (portrait 59/34 pt, landscape 0/21 pt); real reported insets always win.
- Top margin: `max(top_margin, safeAreaTop)`. Bottom margin: `max(bottom_margin, safeAreaBottom)`.
  Margins are capped so a short landscape display still leaves a usable strip.
- A strip whose edge is off, or all strips when the tweak is off, are hidden (not destroyed).
- When the active scene changes (for example switching displays on the Duo), the same window
  objects are moved with `setWindowScene:` instead of being recreated. `whenGone` is registered
  once per window, so windows are created lazily and then reused.

## Settings

All settings live in the package's `prefs` schema and appear in jinsb's tweak settings screen.
Changes are applied live (`onPrefs`, debounced by jinsb); nothing requires a respring.

| Key | Kind | Default | Range / options | Meaning |
|---|---|---|---|---|
| `enabled` | switch | on | | Master switch. Off tears the overlay down immediately. |
| `safe_mode` | switch | off | | Detect + indicator only, everywhere. Never acts. |
| `gesture_action` | choice | `Smart back` | `Smart back`, `Home (best-effort)`, `Observe only` | What runs when a gesture commits. |
| `left_edge` | switch | on | | Enable the left strip. |
| `right_edge` | switch | on | | Enable the right strip. |
| `edge_width` | slider | 16 | 8вЂ“40, step 2 | Strip width in points (clamped to 6вЂ“48 in the script for safety). |
| `top_margin` | slider | 64 | 24вЂ“140, step 4 | Minimum distance from the top; never less than the safe-area inset. |
| `bottom_margin` | slider | 32 | 12вЂ“100, step 4 | Minimum distance from the bottom; never less than the safe-area inset. |
| `dead_zone` | slider | 48 | 16вЂ“120, step 4 | Vertical drift that cancels a gesture. |
| `trigger_distance` | slider | 72 | 24вЂ“200, step 4 | Inward distance that means 100% progress. |
| `fling_velocity` | slider | 800 | 200вЂ“2000, step 50 | Inward speed (pt/s) that allows an early commit from 30% progress. |
| `show_indicator` | switch | on | | Show the edge pill. Turning it off mid-gesture hides it; gestures keep working. |
| `bridge_mode` | choice | `All apps except exclusions` | `All apps except exclusions`, `Allow list only`, `Observe only`, `Off` | Foreground-app policy (see below). |
| `bridge_allow` | text | *(empty)* | | Bundle IDs allowed when `bridge_mode` is `Allow list only`. |
| `bridge_deny` | text | `com.apple.springboard, com.apple.Preferences` | | Bundle IDs that show the indicator but never act. |
| `bridge_exclude` | text | *(empty)* | | Bundle IDs ignored completely (no indicator, no action). |
| `verbose_log` | switch | off | | Extra `[gesturesxxvii] (debug)` lines in jinsb's log. |

Bundle lists are separated by commas, semicolons or whitespace, are case-insensitive, and a
trailing `*` matches a prefix (`com.example.*`). `com.apple.springboard` is always treated as a
denied bundle ID (it means "SpringBoard surface" anyway).

### App-bridge decision order

For a gesture that starts on an enabled strip, the foreground app is classified once, at touch
down:

1. Lock screen / Control Center / presented modal sheet / keyboard text entry в†’ **guarded**:
   gesture ignored (no indicator, no action).
2. No foreground app (SpringBoard surface, including home screen and folders) в†’ **shell**:
   indicator + action.
3. Foreground-app detection unavailable on this build в†’ **shell** with a one-time warning.
4. `safe_mode` в†’ **safe**: indicator only, never acts (applies to every surface except guarded
   system contexts).
5. `bridge_mode = Off` в†’ **inert**: no indicator, no action.
6. Bundle matches `bridge_exclude` в†’ **inert**.
7. `bridge_mode = Allow list only` and bundle is not in `bridge_allow` в†’ **inert**.
8. `bridge_mode = Observe only` в†’ **observe**: indicator, no action.
9. Bundle matches `bridge_deny` (or `com.apple.springboard`) в†’ **deny**: indicator, no action.
10. Otherwise в†’ **allow**: indicator + SpringBoard-level fallback action.

A gesture is also re-checked at commit time: if the tweak was disabled, the edge was turned off,
or Safe mode is on by then, the action is skipped.

> **Touch capture still happens in gate "deny" and "observe" modes.** The indicator is only
> shown after the touch began on the strip, and the strip is what receives that touch. The tweak
> cannot forward the touch to the app underneath. If an app must keep every edge touch for
> itself, put it in `bridge_exclude`, use `Allow list only`, or set `bridge_mode` to `Off`.

### Foreground-app detection

Primary chain (the replacement Apple's iOS 27 headers point at):

```
+[SBMainSwitcherControllerCoordinator _shim_activeSwitcherController]
  (fallback: +sharedInstanceIfExists в†’ -_activeDisplaySwitcherController)
  в†’ -[SBSwitcherController layoutStatePrimaryElement]
  в†’ -[SBLayoutElement workspaceEntity]
  в†’ -[SBWorkspaceEntity applicationSceneEntity]
  в†’ -[SBApplicationSceneEntity application]
  в†’ -[SBApplication bundleIdentifier]
```

Fallback: `SpringBoard._accessibilityFrontMostApplication` (deprecated in iOS 27, still used
only if the coordinator chain returns nothing usable). Every selector is guarded with
`respondsToSelector:` and `try/catch`. A bundle ID of `com.apple.springboard` or no foreground
application means "SpringBoard surface".

If neither detector answers at all, the tweak logs one warning and treats gestures as
core-shell gestures so the reliable part keeps working.

### Actions

| Setting | What runs |
|---|---|
| `Smart back` | If the app switcher looks open (`SBMainSwitcherViewController.sharedInstance().viewIfLoaded()` is visible and has a window): dismiss it to `SBAppLayout.homeScreenAppLayout()` with `_dismissSwitcherNoninteractivelyToAppLayout:dismissFloatingSwitcher:animated:` (the selector jinsb's MilkyWay tweak uses), then also attempt the Home fallback. Otherwise try the Home fallback; if no Home selector answered, try the switcher dismissal as a last resort. |
| `Home (best-effort)` | Home fallback only. |
| `Observe only` | Nothing; the commit is logged. |

Home fallback chain (first selector that answers and does not throw wins):

1. `SpringBoard -_simulateHomeButtonPressWithCompletion:` with `nil`
2. `SpringBoard -_simulateHomeButtonPress`
3. `SBUIController -clickedMenuButton`
4. `SBUIController -handleHomeButtonSinglePressUp`

**"Sent via" means the selector answered and did not throw, not that the OS actually went
home.** Public iOS 27.1 research (`Lakr233/vphone-cli`) found
`-[SpringBoard _simulateHomeButtonPressWithCompletion:nil]` present on an iPhone Duo simulator,
where it was a no-op while the device was auto-locked / in always-on display and worked after
waking. Automatic actions that need an unlocked, awake SpringBoard are therefore best-effort.
A quick way to tell whether the Home simulation works on your device is to set
`gesture_action` to `Home (best-effort)`, try a gesture on the home screen while the device is
awake, and watch the `[gesturesxxvii] action=вЂ¦` log line.

## Safety

- **jinsb tweak switch** (`onSwitch`): switching the tweak off hides both strips and the
  indicator, cancels any gesture in progress and stops all touch handling. The hook stays
  installed but jinsb bypasses it while the script is inactive. Switching back on re-reads all
  preferences.
- **`enabled` setting**: same teardown without using jinsb's switch.
- **Safe mode setting**: gestures are detected and shown everywhere, but no action ever runs.
- **Safe mode kill switch**: create an empty file `tweaks/gesturesxxvii/SAFE_MODE` (or set
  `X0_SAFE_MODE=1`), run `python scripts/package.py`, commit `source/` and push. The built
  package then forces `safe_mode = true` and `bridge_mode = Off` in its defaults **and** prepends
  `var __X0_SAFE_MODE__ = true;` to the script, which the script treats as safe mode even if a
  user's saved preferences say otherwise. See `SAFE_MODE.md`.
- **Deadman (`whenGone`)**: every overlay window is registered to be hidden if jinsb stops
  answering. A respring or exiting jinsb removes all hooks and windows; the installed package
  stays and the script starts fresh on the next inject.
- **Uninstall / disable**: use jinsb's Tweak switch or uninstall the package. Removing the
  package directory from a source only affects new installs; to yank a bad release, see
  `docs/rollback.md`.

## Known limitations

- **Edge touches are consumed.** Any touch that begins inside an enabled strip goes to the strip
  window and is not delivered to whatever is underneath. Keep the strip narrow (16 pt default)
  and use the top/bottom margins, exclusions or `Off` where that conflicts with an app.
- **No in-app back.** See above. The app-bridge is a SpringBoard-level fallback, or observe-only
  if you configure it that way.
- **core-shell is also not literally "Back".** On SpringBoard surfaces the action is Home or
  switcher dismissal; there is no back stack to pop.
- **`-[UIWindow sendEvent:]` is global.** While the tweak is active, every window event crosses
  the hook and the script reads `self.tag()`. Events for other windows do nothing else. Expect a
  small per-event overhead; if you notice input lag, switch the tweak off and report what device
  and build you are on.
- **Hook installation is all-or-nothing.** If `-[UIWindow sendEvent:]` cannot be hooked or the
  strips cannot be created, the tweak logs why and leaves no overlay windows.
- **Foreground detection uses private selectors.** If the chain changes in a future iOS build,
  the fallback chain and "detector unavailable" path keep core-shell working, but the bridge
  degrades to treating apps as SpringBoard surfaces (Core-shell only mode via `Off` is the safe
  choice).
- **Only the active scene is covered.** External displays / the inactive Duo display are not.
- **LiveContainer**: jinsb itself does not work in LiveContainer, so neither does this tweak.
- **Alpha versioning**: `0.1.1-alpha` is the first cut. Settings names, selector lists and
  commit thresholds may change in later versions.

## Verification

What has been verified in this repository:

- **Mock bridge tests** (`tests/run_tweak_tests.mjs`, 27 tests): overlay creation, levels, tags,
  frames, deadman registration, hook-failure path, commit by distance, cancel, fling commit and
  threshold boundary, dead zone, edge-back cancel, mirrored right edge, preference clamping,
  master switch and jinsb switch teardown/re-enable, indicator pref, all app-bridge gates and
  list wildcards, safe mode, SAFE_MODE packaging flag, Smart back / Home / switcher paths, home
  fallback chain, legacy detection and unknown-detector safety, multi-touch, system cancel,
  watchdog, pass-through for foreign windows, deadman, geometry/rotation/scene changes, capsule
  radius/frame clamping, safe-area fallback/aggregation, and guarded-context routing.
- **Repository checks**: package schema, checksums, built `source/` byte-for-byte sync with
  `scripts/package.py` (which mirrors jinsb's `make_source.py` output format), archive
  determinism.

What has **not** been verified and needs a real device with jinsb:

- Hook installation on `-[UIWindow sendEvent:]` in a live SpringBoard, and touch delivery to the
  strip windows over the home screen, an app and the app switcher.
- Foreground detection chain on iOS 27.0вЂ“27.2.1.
- Whether any Home fallback selector actually returns to the home screen on your build/state.
- Indicator appearance (font, pill position in landscape, safe-area margins on a Duo).
- Interaction with system edge gestures and AssistiveTouch.
- Guard selector names on iOS 27.0.1 (lock screen, Control Center, modal sheet, keyboard) and
  whether SpringBoard exposes them through jinsb on arm64e; every probe is optional and fails
  open, so report any missed guard context with a screenshot/log export.

`docs/verification-matrix.md` tracks each item with its status.

## Installing

From a jinsb source that lists this package (see the repository README for the URL), or by
installing `source/packages/com.x0.gesturesxxvii-0.1.1-alpha.json` directly if your jinsb build
accepts a package file URL. The package id is `com.x0.gesturesxxvii`.

After installing, open the tweak's settings in jinsb to tune thresholds, then try a slow drag
from the left edge on the home screen. Log lines look like:

```
[gesturesxxvii] v0.1.1-alpha starting (iPhone17,1, iOS 27.1)
[gesturesxxvii] ready: left=on right=on width=16pt action=back bridge=all
[gesturesxxvii] gesture start: edge=left, surface=SpringBoard
[gesturesxxvii] gesture end: edge=left progress=0.61 avgVx=310pt/s flingVx=310pt/s -> commit
[gesturesxxvii] commit: edge=left, surface=SpringBoard
[gesturesxxvii] action=back gate=shell -> sent via SpringBoard -_simulateHomeButtonPressWithCompletion:
```

Set `verbose_log` for extra debug lines.

## Files

- `package.json` вЂ” jinsb package metadata and the `prefs` schema.
- `tweak.js` вЂ” the script.
- `icon.png` вЂ” 180Г—180 package icon.
- `checksums.txt` вЂ” SHA-256 of the files above plus this README and `CHANGELOG.md`.
- `CHANGELOG.md` вЂ” release history.
- `SAFE_MODE.md` вЂ” how the kill switch works. (`SAFE_MODE` itself is absent unless you create it.)
