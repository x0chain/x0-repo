# Verification matrix — gesturesxxvii 0.1.0-alpha

What has actually been checked for this repository, and what has not. Nothing here has been run
on a physical iPhone.

Environment recorded for this run (2026-12-30):

| Tool | State |
|---|---|
| OS | Windows 11 (win32) |
| Python | 3.14.10, standard library only |
| JavaScript | Bun 1.4.5 (used to run the tweak tests) |
| Node.js | **not installed locally** — `node --check` was skipped by `validate.py`; CI installs Node 22 and runs it |
| jinsb source | `34306/jinsb` checkout used for the audit and for the `make_source.py` byte comparison; no device or simulator attached |
| GitHub auth | none available in this environment — remote push, Pages and GitHub Release are **not** done |

Status legend:

- **Verified (mock)** — passes in `tests/run_tweak_tests.mjs` against the mock jinsb bridge.
- **Verified (repo)** — passes in `tests/test_repo.py` and/or the scripts' CLI runs.
- **Written, unexecuted** — file exists and was reviewed, but the runner (GitHub Actions, a
  device) was not available here.
- **Not verified** — needs a physical device with jinsb.

## 1. Repository, schema and packaging

| # | Check | How | Status |
|---|---|---|---|
| R1 | `source.json` has `name` (`x0 repo`), `description`, `icon: assets/source-icon.png`; icon is a valid 180×180 PNG | `validate.py`, `test_repo.py` | Verified (repo) |
| R2 | Built `source/repo.json` has the `make_source.py` shape: `name`, `description`, `icon: "icon.png"`, `packages[]` entries with `id`, `name`, `version`, `author`, `description`, `section`, `file`, `sha256`, `icon` (and `only` only when set; not set here) | `test_repo_json_matches_jinsb_make_source_rules` | Verified (repo) |
| R3 | `source/repo.json` and `source/packages/com.x0.gesturesxxvii-0.1.0-alpha.json` are **byte-identical** (after newline normalisation) to jinsb's `tools/make_source.py . -o <dir>` output; only extra file is `.nojekyll` | Ran `make_source.py` and compared file hashes: identical `icon.png`, `icons/com.x0.gesturesxxvii.png`, package JSON; `repo.json` differed only by CRLF vs LF (Windows text mode in `make_source.py`) | Verified (repo) |
| R4 | Package JSON is `json.dumps(body, ensure_ascii=False, indent=1)` and the index `sha256` equals the sha256 of the package bytes | `test_repo_json_matches_jinsb_make_source_rules` | Verified (repo) |
| R5 | Prefs schema accepted by jinsb's rules (`kind` ∈ switch/slider/text/choice/note, defaults valid, slider `max > min`, choice default in options, note only title, unique keys/titles) | `validate.py` (`validate_prefs` mirrors `sources_prefs_schema` in `Sources.m`), `test_prefs_schema_is_well_formed`, `test_bad_versions_ids_and_prefs_are_rejected` | Verified (repo) |
| R6 | Limits: index ≤ 8 MB, package ≤ 2 MB, icon ≤ 4 MB; icons 180×180 PNG for tweaks, square PNG for the source | `validate.py`, `common.py` | Verified (repo) |
| R7 | `id` and `version` formats accepted; `tweak.js` `VERSION` matches `package.json`; CHANGELOG has a section for the current version | `validate.py`, `test_bad_versions_ids_and_prefs_are_rejected`, `test_missing_changelog_section_and_safe_doc_are_rejected` | Verified (repo) |
| R8 | `checksums.txt` covers `package.json`, `tweak.js`, `icon.png`, `README.md`, `CHANGELOG.md`; editing any of them is detected; extra/missing entries are rejected | `checksums.py --check`, `ChecksumsTest` | Verified (repo) |
| R9 | Tampering with `source/` (package bytes, index sha256/path, missing file, extra file, edited tweak without rebuild) is detected | `TamperDetectionTest` | Verified (repo) |
| R10 | `package.py --check` fails when `source/` is stale or missing | `test_package_check_mode` | Verified (repo) |
| R11 | Deterministic build: two in-memory builds give identical bytes and identical archive bytes | `test_build_is_deterministic` | Verified (repo) |
| R12 | Archive layout: top-level `gesturesxxvii-<version>/`, 8 regular files, sorted, mtime 0, uid/gid 0, mode 0644; `jinsb-package.json` equals the hosted package file | `test_archive_layout_and_metadata` | Verified (repo) |
| R13 | `verify_archives.py`: `dist/SHA256SUMS` covers archive + manifest (not itself), manifest matches index/tweak files, archive extracts in memory to exactly the expected files, unsafe member paths rejected, extra files in `dist/` rejected (`RELEASE_NOTES.md` allowed) | `test_verify_detects_stale_and_extra_dist_files`, `test_unsafe_archive_member_is_rejected`; CLI `verify: OK (1 archive(s))` | Verified (repo) |
| R14 | SAFE_MODE: marker file **or** `X0_SAFE_MODE=1` forces `safe_mode` default `true`, `bridge_mode` default `Off`, prepends the marker statement, changes the package hash, sets `manifest.safe_mode = true`; without it none of that happens | `SafeModeTest`, `scripts/ci_check_safe_mode.py` | Verified (repo) |
| R15 | `bump_version.py` updates `package.json`, `tweak.js` header and `VERSION`, inserts one CHANGELOG section, refreshes checksums, rebuilds `source/` + `dist/`; rejects bad versions and leaves files untouched; refuses to double-insert a changelog section | `BumpVersionTest` | Verified (repo) |
| R16 | `release_notes.py` pulls the changelog section + archive/package hashes for a tag | `test_release_notes_include_version_and_hashes` | Verified (repo) |
| R17 | `.github/workflows/ci.yml` and `release.yml` YAML is valid and the commands exist | Written and reviewed; commands run individually locally | Written, unexecuted on GitHub |
| R18 | GitHub Pages serves `source/repo.json`, package JSON and icons at `https://<owner>.github.io/x0-repo/source/` | — | Not verified (no credentials / no remote yet) |
| R19 | GitHub Release `v0.1.0-alpha` with archive, `SHA256SUMS`, `manifest.json` | — | Not verified (local git tag only; release workflow not run) |
| R20 | `source/` served over plain HTTP works the way jinsb fetches a source: `GET repo.json` (≤ 8 MB), source icon, `GET <file>` relative to the index (≤ 2 MB), `sha256` matches, non-empty `script`, recognised pref kinds, package icon PNG ≤ 4 MB, `.nojekyll` served | Python `http.server` + `urllib` simulation (`repo.json` 621 B, package 43,366 B, icon 22,989 B, 20 pref rows); a jinsb `URLSession` fetch and install is still the real test | Verified (repo) |

## 2. Tweak logic — mock jinsb bridge

Run with `bun tests/run_tweak_tests.mjs` (Node 20+ also works; CI uses Node 22). Result:
**27 passed, 0 failed**. The harness (`tests/tweak_harness.mjs`) emulates jinsb's exposed API
(`cls`, `hook`, `every`, `pref`, `onPrefs`, `onSwitch`, `whenGone`, `log`, remote proxies with
bound `call`), the UIKit/SpringBoard classes the script touches, `sendEvent:` dispatch, the
`whenGone` deadman, scene switching and resizing.

| # | Behaviour | Status |
|---|---|---|
| T1 | Startup with the hook: both strip windows (tags `0x67783237`/`0x67783238`, level 1099) and the indicator window (tag `0x67783239`, level 1100) are created on the active scene with the expected frames; all three registered with `whenGone`; indicator hidden and non-interactive | Verified (mock) |
| T2 | Hook failure: no overlay windows are created, nothing throws | Verified (mock) |
| T3 | Left-edge slow drag commits at ≥ 55% progress and shows the `→` pill while dragging | Verified (mock) |
| T4 | Slow drag released early cancels, hides the indicator, runs no action | Verified (mock) |
| T5 | Fling: early commit at ≥ 30% with velocity ≥ `fling_velocity`; a fling below the 800 pt/s default (686 pt/s) does not early-commit | Verified (mock) |
| T6 | Vertical drift beyond `dead_zone` aborts; moving back out through the edge aborts | Verified (mock) |
| T7 | Mirrored right edge works with `←`; disabling one edge hides that strip and ignores it | Verified (mock) |
| T8 | Preference clamping (`edge_width`, margins, dead zone, trigger distance, fling velocity) and fallbacks for missing prefs | Verified (mock) |
| T9 | `enabled = false` and jinsb's Tweak switch hide strips + indicator, cancel an in-progress gesture, and stop actions; switching back on re-reads prefs | Verified (mock) |
| T10 | `show_indicator = false` hides the pill but gestures still work | Verified (mock) |
| T11 | App-bridge gates: shell → allow → deny → observe → inert (Off, excluded, not in allow list); lists support commas/semicolons/whitespace, case-insensitivity, trailing `*`; `com.apple.springboard` is always denied; `Observe only` and `Off` never act | Verified (mock) |
| T12 | Safe mode setting: indicator only on shell and apps, never acts | Verified (mock) |
| T13 | SAFE_MODE packaging flag (`__X0_SAFE_MODE__ = true`): forces safe mode even with saved prefs that would allow actions; `bridge_mode` forced to `off` | Verified (mock) |
| T14 | `Smart back` with an open switcher: calls `_dismissSwitcherNoninteractivelyToAppLayout:dismissFloatingSwitcher:animated:` with the home-screen layout, then the Home fallback | Verified (mock) |
| T15 | `Home (best-effort)`: `_simulateHomeButtonPressWithCompletion:nil` first; legacy `SBUIController` selectors as fallback; `Observe only` does not act | Verified (mock) |
| T16 | Foreground detection: coordinator chain, legacy `_accessibilityFrontMostApplication` fallback, unknown detector → treated as shell with a one-time warning | Verified (mock) |
| T17 | Multi-touch, empty touch set, system cancel (phase 4) and the 12 s watchdog abort and hide the indicator | Verified (mock) |
| T18 | Events on windows that are not ours pass straight through the hook untouched; `orig()` result is returned | Verified (mock) |
| T19 | Deadman `whenGone`: every overlay window (strips + visible indicator) is hidden | Verified (mock) |
| T20 | Geometry: resize re-layouts strips, mid-gesture resize aborts, scene switch re-attaches the same windows with `setWindowScene:`, no scene yet → retry and no overlay left without a scene | Verified (mock) |
| T21 | Indicator pill uses `cornerRadius = min(w, h) / 2` (15 pt for 30×42), uniform aspect ratio and screen clamping on tiny displays | Verified (mock) |
| T22 | Zero/missing safe-area insets fall back to Dynamic Island portrait (59/34) and landscape (21 bottom) insets; insets aggregate as max across scene windows | Verified (mock) |
| T23 | Guarded contexts (lock screen, Control Center, modal sheet, keyboard) ignore gestures at touch-down and commit; unlocked shell + foreground apps keep routing | Verified (mock) |

Syntax check: `validate.py` runs `node --check tweaks/gesturesxxvii/tweak.js` when Node is
present (CI); locally the script was loaded and executed by the harness under Bun 1.4.5.
`import`/`export`/`require(` are rejected by design because jinsb runs tweaks as plain scripts.

## 3. Needs a physical device (not verified anywhere yet)

| # | Item | Why it is still open | How to check on device |
|---|---|---|---|
| D1 | `-[UIWindow sendEvent:]` hook actually installs in SpringBoard and fires for touches on the strip windows | jinsb's hook gateway only runs on-device; the mock reproduces its documented semantics | Look for `[gesturesxxvii] ready:` in jinsb's log; touch the left edge on the home screen |
| D2 | Touch delivery: touches starting inside a strip go to the strip window, and are not delivered to content underneath; strip windows do not block the rest of the screen | UIKit window ordering/hit-testing on real SpringBoard | Scroll/drag on the home screen, then drag from the edge |
| D3 | Indicator visuals: pill size/position, arrow direction, alpha/slide, safe-area margins, landscape, Duo inner/outer screens | Visual, device-specific | Observe the pill while dragging from each edge, portrait and landscape |
| D4 | Foreground-app detection chain returns the right bundle ID for normal apps, the app switcher, Settings and home screen | Private selectors; iOS 27.0–27.2.1 may differ by build | Watch `surface=` in the log while switching apps; compare with `bridge_deny` effect |
| D5 | Whether `-[SpringBoard _simulateHomeButtonPressWithCompletion:nil]` (or a fallback selector) actually returns to the home screen on an unlocked, awake device | Public simulator research showed it is a no-op when locked/in AOD; not tested on hardware here | Set `gesture_action` = `Home (best-effort)`, swipe on the home screen while unlocked, watch `action=... sent via ...` and whether it goes home |
| D6 | Switcher dismissal selector works from an open app switcher | Selector taken from jinsb's MilkyWay tweak, mock-verified only | Open the switcher, swipe from an edge with `Smart back` |
| D7 | Interaction with system edge gestures (back swipe in apps, Control Center corners, swipe-up Home indicator), AssistiveTouch, reachability, keyboard | System-level arbitration between windows | Try each; if an app loses an edge it needs, exclude it or set `bridge_mode = Off` |
| D8 | Input latency / CPU impact of the global `sendEvent:` hook | Real device profiling only | Use the device, compare with the tweak off; report model + iOS build if lag appears |
| D9 | Teardown on respring, jinsb background/kill, uninstall, and the `whenGone` deadman (4 s) with real windows | Mock covers the calls; lifecycle is SpringBoard-driven | Toggle the tweak, respring with the overlay visible, force-quit jinsb |
| D10 | Duo: switching between inner/outer display re-attaches the strips without leaving a window on the inactive display | Needs a Duo | Rotate / switch displays and repeat the edge drag |
| D11 | iOS 27.0, 27.1 and 27.2.1 specifically | Only one simulator/OS combination was used for selector research | Repeat D1–D7 and note the exact iOS build |
| D12 | Guard probe selectors/semantics on iOS 27.0.1 arm64e (SBLockScreenManager, SBControlCenterController, SBKeyboardFocusController, SpringBoard modal probes) | Device-only private API availability through jinsb | Trigger/test an edge swipe on lock screen, Control Center, modal sheet and keyboard; export `[gesturesxxvii]` logs + screenshot if any guard fails open |

## 4. Commands run for this matrix

```sh
python scripts/checksums.py --check
python scripts/package.py --check
python scripts/package.py
python scripts/validate.py --tag v0.1.0-alpha
python scripts/verify_archives.py
python scripts/release_notes.py v0.1.0-alpha
bun tests/run_tweak_tests.mjs
python -m unittest discover -s tests -p "test_*.py" -v
```

Expected highlights: `validate: OK ... node --check: skipped` (no Node locally),
`verify: OK (1 archive(s))` with `safe_mode=false`, `27 passed, 0 failed`, `Ran 30 tests ... OK`.
The exact output of this local run is summarised below.

```text
checksums: OK (gesturesxxvii)
package: source/ is up to date (1 package(s))
package: wrote source/ (5 files, 1 package(s))
package:   com.x0.gesturesxxvii 0.1.0-alpha -> source/packages/com.x0.gesturesxxvii-0.1.0-alpha.json (sha256 65dfc4250789a7ce...)
package:   dist/gesturesxxvii-0.1.0-alpha.tar.gz (57855 bytes, sha256 65d21355df90617d...)
validate: OK [inputs + source/] - gesturesxxvii 0.1.0-alpha; node --check: skipped
verify: com.x0.gesturesxxvii 0.1.0-alpha: dist/gesturesxxvii-0.1.0-alpha.tar.gz (sha256 65d21355df90617d..., 8 files, safe_mode=false)
verify: OK (1 archive(s))
27 passed, 0 failed, 27 total
Ran 30 tests ... OK
```

Local HTTP simulation (served `source/` with Python's `http.server` and fetched it the way jinsb
does: GET `repo.json`, pick the package, GET the package file, check its sha256, GET its icon,
check size limits) passed; recorded in section 1 as R20.

Also verified locally: `tools/make_source.py . -o <tmp>` from the `34306/jinsb` checkout produces
the same package/icon bytes as `scripts/package.py`; `repo.json` matches after newline
normalisation (`make_source.py` writes CRLF on Windows).
