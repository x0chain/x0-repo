# x0 repo

A [jinsb](https://github.com/34306/jinsb) tweak source for iOS 27.0вЂ“27.2.1, plus the tooling
that keeps it honest: schema validation, deterministic packaging, checksums, archive
verification and CI.

The repository root is laid out like a jinsb source folder (`source.json`, `tweaks/`), and
`source/` is the generated, hostable index that jinsb actually reads.

| | |
|---|---|
| Source name | x0 repo |
| Hosted index | `source/` (served at `https://<owner>.github.io/x0-repo/source/`) |
| Index file | `source/repo.json` |
| Tweaks | [`gesturesxxvii`](tweaks/gesturesxxvii/README.md) `0.1.1-alpha` |
| License | MIT |

## Tweaks

| Tweak | ID | Version | What it is |
|---|---|---|---|
| [gesturesxxvii](tweaks/gesturesxxvii/README.md) | `com.x0.gesturesxxvii` | `0.1.1-alpha` | Android-style left/right edge swipe gestures: core-shell pan detection, passive edge-pill indicator, and an app-bridge that is honest about only being able to act at the SpringBoard level. |

**Status:** `gesturesxxvii` is an alpha and has **not** been run on a physical iPhone yet.
Its logic is covered by a mock-jinsb test suite and every selector it uses is guarded and
documented; see the tweak README and [`docs/verification-matrix.md`](docs/verification-matrix.md).

## Install in jinsb

1. Publish this repository to GitHub and turn on Pages (see [Publishing](#publishing)).
2. In jinsb, add the source URL `https://<owner>.github.io/x0-repo/source/` (jinsb appends
   `repo.json` to it).
3. Install **gesturesxxvii** from the source. jinsb keeps source tweaks installed while jinsb
   stays active in the background; a respring or force-quit clears hooks/overlays and jinsb
   re-injects on the next launch. jinsb does not work in LiveContainer.
4. Open the tweak's settings in jinsb to tune it. The defaults enable both edges and use
   `Smart back` with the app-bridge in `All apps except exclusions`.

The hosted package file can also be addressed directly if your jinsb build lets you install
from a package URL: `source/packages/com.x0.gesturesxxvii-0.1.1-alpha.json`.

**Don't want the app-bridge at all?** Set **In foreground apps** (`bridge_mode`) to **Off**.
Gesture handling then applies only to SpringBoard's own surfaces (core-shell). See
[What this tweak can and cannot do](#what-this-tweak-can-and-cannot-do).

## What this tweak can and cannot do

jinsb runs script tweaks in a JavaScriptCore context inside the jinsb app process. They can
call and hook SpringBoard objects; they cannot add code to other apps.

- **core-shell** (SpringBoard surfaces: home screen, app switcher, lock screen): edge-pan
  detection, edge-pill indicator, gated action. This is the reliable part.
- **app-bridge** (a foreground app is detected): detection, indicator and gating, then a
  **SpringBoard-level fallback** (dismiss the app switcher if it is open, otherwise simulate
  Home). It does **not** pop pages inside the app. It can be restricted to an allow list,
  limited to observe-only, disabled entirely, or turned off per app with the deny/exclusion
  lists. Excluded and non-allowed apps ignore edge touches completely.

Details, thresholds and limits are in [`tweaks/gesturesxxvii/README.md`](tweaks/gesturesxxvii/README.md).

## Repository layout

```
source.json                  jinsb source metadata (name/description/icon)
assets/source-icon.png       180x180 source icon
tweaks/
  gesturesxxvii/
    package.json             jinsb package metadata + prefs schema
    tweak.js                 the script (plain JS, no imports/require)
    icon.png                 180x180 package icon
    README.md                behaviour, settings, limits, verification
    CHANGELOG.md             release history
    SAFE_MODE.md             how the packaging-time kill switch works
    checksums.txt            SHA-256 of the files above that are hashed
source/                      GENERATED hostable index (commit this)
  repo.json                  jinsb index (name, description, icon, packages[])
  packages/<id>-<ver>.json   built package (metadata + prefs + script)
  icons/<id>.png             package icons
  icon.png                   source icon
  .nojekyll                  serve files as-is on GitHub Pages
scripts/                     tooling (Python 3.9+, standard library only)
  common.py                  build rules mirroring jinsb's make_source.py
  validate.py                inputs + built source + optional --tag
  package.py                 rebuild source/ and dist/
  verify_archives.py         verify dist/ archives against a fresh build
  checksums.py               update / --check checksums.txt
  bump_version.py            bump version in package.json, tweak.js, CHANGELOG
  release_notes.py           build dist/RELEASE_NOTES.md for a tag
tests/
  tweak_harness.mjs          mock jinsb bridge + UIKit/SpringBoard harness
  run_tweak_tests.mjs        22 gesture/gating/lifecycle tests
  test_repo.py               repository/tooling unit tests
docs/
  verification-matrix.md     what is verified, how, and what still needs a device
  rollback.md                how to yank, kill-switch or roll back a bad release
dist/                        GENERATED release archives (gitignored)
.github/workflows/           ci.yml (push/PR) and release.yml (v* tags)
```

Two source rules worth knowing:

- jinsb compares versions with `NSNumericSearch` and only offers an update when the source
  version is **greater** than the installed one. Publishing a lower or equal version is never
  offered as an update. Bump versions to ship anything, including rollbacks and kill switches.
- The index lists `packages[].file` and `packages[].icon` as paths relative to the directory
  containing `repo.json`, which is why the Pages URL ends in `/source/`.

## Local development

No third-party packages are needed. Python 3.9+ is enough for the repository tooling; Node 20+
or Bun runs the tweak tests.

```sh
python scripts/checksums.py                 # refresh tweaks/*/checksums.txt after edits
python scripts/package.py                   # rebuild source/ and dist/
python scripts/validate.py                  # schema, checksums, built source, source/ sync
python scripts/verify_archives.py           # archives, SHA256SUMS, manifest, SAFE_MODE state
node tests/run_tweak_tests.mjs              # 22 gesture/gating tests (or: bun ...)
python -m unittest discover -s tests -p "test_*.py" -v
```

On Windows use `py` in place of `python` if `python` is not on `PATH`.

`scripts/package.py` produces `source/` byte-for-byte what jinsb's own
`python tools/make_source.py . -o <dir>` produces for this repository (modulo the added
`.nojekyll`; `repo.json` bytes are identical), which is checked in the tests when a jinsb
checkout is available.

### Changing a tweak

1. Edit `tweaks/<name>/tweak.js` / `package.json` / docs.
2. `python scripts/checksums.py`
3. `python scripts/package.py`
4. `python scripts/validate.py && python scripts/verify_archives.py`
5. Run the JS and Python tests.
6. Commit the tweak edits **and** the rebuilt `source/` together. CI fails if `source/` is stale.

### Releasing

```sh
python scripts/bump_version.py gesturesxxvii 0.1.1-alpha   # edits package.json, tweak.js, CHANGELOG, checksums, rebuilds
# review and replace the CHANGELOG "TODO" bullet with real notes
python scripts/package.py && python scripts/validate.py --tag v0.1.1-alpha
python scripts/verify_archives.py
git add -A && git commit -m "gesturesxxvii 0.1.1-alpha" && git tag v0.1.1-alpha
git push --follow-tags
```

Pushing a `v*` tag runs `.github/workflows/release.yml`: it re-validates the tag against the
tweak versions, rebuilds, re-runs the tests, generates release notes and publishes a GitHub
Release with `dist/<name>-<version>.tar.gz`, `dist/SHA256SUMS` and `dist/manifest.json`.
Pushing to `main` (or opening a PR) runs `.github/workflows/ci.yml`: checksums, validation,
a fresh build, archive verification, a clean-tree check on `source/`, the JS tests and the
Python tests.

## SAFE_MODE kill switch

Each tweak directory can carry an untracked-by-default marker file named `SAFE_MODE`. When it
exists (or `X0_SAFE_MODE=1` is set in the environment), `scripts/package.py` builds that
package in forced safe mode:

- `safe_mode` pref default becomes `true` and `bridge_mode` default becomes `Off`, and
- the script is prefixed with `var __X0_SAFE_MODE__ = true;`, which `tweak.js` honors over any
  saved user preference.

A safe-mode build still detects edges and shows the indicator, but never runs an action. It
is meant to be shipped as a **new, higher version** so existing users receive it as an update.
Step-by-step instructions are in [`tweaks/gesturesxxvii/SAFE_MODE.md`](tweaks/gesturesxxvii/SAFE_MODE.md);
rollback and yank procedures are in [`docs/rollback.md`](docs/rollback.md).

## Publishing

This repository was prepared without GitHub credentials in the build environment, so the
remote operations below are the remaining manual steps:

```sh
git remote add origin https://github.com/<owner>/x0-repo.git
git push -u origin main
git push origin v0.1.1-alpha
```

1. Create the empty GitHub repository `<owner>/x0-repo` (public).
2. Push `main` and the tag as above.
3. Repository **Settings в†’ Pages в†’ Build and deployment**: Source **Deploy from a branch**,
   Branch **main**, folder **/ (root)**. The `.nojekyll` files at the root and in `source/`
   make Pages serve the files verbatim.
4. The source URL for jinsb is `https://<owner>.github.io/x0-repo/source/`; the index is
   `https://<owner>.github.io/x0-repo/source/repo.json`.
5. The tag push runs the release workflow and publishes the GitHub Release with the archive,
   checksums and manifest. (If Actions is disabled for the repository, enable it under the
   **Actions** tab; the release workflow needs `contents: write`, which is set in the file.)

If you prefer Pages to serve the built folder directly through Actions instead of from the
branch, set Pages Source to **GitHub Actions** and deploy `source/`; the source URL then
becomes `https://<owner>.github.io/x0-repo/` (without `/source/`).

## Verification

See [`docs/verification-matrix.md`](docs/verification-matrix.md) for the itemised matrix of what
has been verified (mock tests, repository checks) and what still requires a physical device.

## License

[MIT](LICENSE) В© 2026 x0
