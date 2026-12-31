# Changelog

All notable changes to `gesturesxxvii` are recorded here. Versions use the same version string
as `package.json` and are compared by jinsb with `NSNumericSearch`.

## 0.1.1-alpha - 2026-12-31

### Fixed

- Indicator pill no longer turns into a pointed "American football" shape: `cornerRadius` is
  `min(width, height) / 2` instead of `height / 2`, the frame is clamped to the scene, and tiny
  displays scale the pill uniformly without transforms.
- Safe-area insets are aggregated across scene windows (array or `{top, bottom}` forms) with
  Dynamic Island / home-indicator fallbacks when a phone reports zero/missing insets.
- Added guarded system contexts (lock screen, Control Center, presented modal sheets, keyboard /
  text entry) checked at touch-down and commit so edge gestures ignore accidental triggers while
  shell surfaces and foreground apps keep the broader routing.

## 0.1.0-alpha - 2026-12-30

First public alpha. Not yet verified on a physical device; see `README.md` → Verification.

### Added

- **core-shell**: left/right edge pan detection on the active SpringBoard scene using two
  transparent edge-strip `UIWindow`s (level 1099) and a single `-[UIWindow sendEvent:]` hook.
- Configurable vertical dead zone, commit distance, early-commit fling speed, edge width,
  top/bottom margins (never below the safe-area insets), per-edge switches and a master switch.
- Passive, non-interactive edge pill indicator (level 1100) with an inward-pointing arrow,
  progress-driven alpha and slide. Can be turned off independently.
- Commit conditions: `progress ≥ 0.55`, or `progress ≥ 0.30` with inward velocity at or above
  the fling speed. Cancellation on vertical drift, moving back out of the edge, multi-touch,
  system cancel, display geometry change or a 12 s watchdog.
- **app-bridge**: foreground-app classification with `All apps except exclusions`,
  `Allow list only`, `Observe only` and `Off` modes plus allow / deny / exclusion lists
  (comma- or whitespace-separated, case-insensitive, trailing `*` wildcard).
- Actions: `Smart back` (dismiss an open app switcher via
  `_dismissSwitcherNoninteractivelyToAppLayout:dismissFloatingSwitcher:animated:` with the
  home-screen layout, plus Home fallback, or Home fallback first with switcher dismissal as a
  last resort), `Home (best-effort)` (SpringBoard home-button simulation chain, then legacy
  `SBUIController` selectors) and `Observe only`.
- Safe mode (detect + indicator only) and a packaging-time `SAFE_MODE` kill switch that forces
  safe mode and `bridge_mode = Off` regardless of saved preferences.
- Clean teardown through jinsb's tweak switch, `enabled`, uninstall and the `whenGone` deadman;
  no overlay windows are created if the hook cannot be installed.
- Geometry refresh on a 1 s timer: rotation/resize re-layout, mid-gesture resize abort, and
  scene switching (Duo displays) by re-attaching the existing windows with `setWindowScene:`.
- Mock-jinsb test suite (22 tests) and repository tooling: validation, canonical packaging,
  checksums, archive verification, version bump and CI/release workflows.
