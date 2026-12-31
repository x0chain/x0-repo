# SAFE_MODE — kill switch for gesturesxxvii

`SAFE_MODE` is a packaging-time kill switch. It lets the maintainer publish a new package build
that cannot run any action, without touching the script or relying on the user's saved settings.

## How to enable it

jinsb decides whether an installed tweak has an update by comparing version strings
(`NSNumericSearch`), not checksums. Installing the same version again is therefore not offered
as an update. To make a kill switch reach existing users, **bump the version first**, then add
the marker, rebuild and publish:

```sh
# macOS / Linux
python3 scripts/bump_version.py gesturesxxvii 0.1.1-alpha --no-build
touch tweaks/gesturesxxvii/SAFE_MODE
python3 scripts/package.py
python3 scripts/verify_archives.py
git add -A tweaks/gesturesxxvii source/
git commit -m "gesturesxxvii: 0.1.1-alpha SAFE_MODE kill switch"
git tag v0.1.1-alpha && git push --follow-tags
```

```powershell
# Windows PowerShell
py scripts\bump_version.py gesturesxxvii 0.1.1-alpha --no-build
New-Item -ItemType File -Path tweaks\gesturesxxvii\SAFE_MODE
py scripts\package.py
py scripts\verify_archives.py
git add -A tweaks\gesturesxxvii source/
git commit -m "gesturesxxvii: 0.1.1-alpha SAFE_MODE kill switch"
git tag v0.1.1-alpha
git push --follow-tags
```

As an alternative that does not require a file, set `X0_SAFE_MODE=1` in the environment for the
`scripts/package.py` run. CI and release builds treat the file as the source of truth; do not
rely on the environment variable there.

## What a SAFE_MODE build does

When the marker is present, `scripts/package.py` builds `source/packages/com.x0.gesturesxxvii-<version>.json`
differently from a normal build:

1. In `prefs`, the `safe_mode` switch default becomes `true` and the `bridge_mode` choice default
   becomes `"Off"`.
2. The script is prefixed with:

   ```js
   /* SAFE_MODE build: forced by the SAFE_MODE kill-switch at packaging time */
   var __X0_SAFE_MODE__ = true;
   ```

   `tweak.js` reads this flag once at start:

   - `cfg.safeMode` is `true` regardless of `pref("safe_mode")`.
   - `cfg.bridgeMode` is `"off"` regardless of `pref("bridge_mode")`.

   So even a user who has previously saved `safe_mode = false` in jinsb stays in safe mode after
   installing the new build.

In safe mode:

- The edge strips and indicator still work, so you can confirm touches and geometry are alive.
- On SpringBoard surfaces and in foreground apps the gesture is detected, logged and shown, and
  then the action is skipped with `action skipped: safe mode is on (detect + indicator only)`.
- The app-bridge classification reports `surface=app <bundle> (safe mode)` for foreground apps.
- To disable gestures completely instead, use jinsb's tweak switch, the `enabled` setting, or
  uninstall the package.

## Verifying a SAFE_MODE build

```sh
python3 scripts/validate.py
python3 scripts/verify_archives.py
python3 -c "import json;d=json.load(open('source/packages/com.x0.gesturesxxvii-0.1.0-alpha.json',encoding='utf-8'));print(d['script'].splitlines()[1]);print([r for r in d['prefs'] if r.get('key') in ('safe_mode','bridge_mode')])"
```

`scripts/validate.py` and the unit tests in `tests/test_repo.py` cover the safe-mode build path
(forced defaults, marker line, archive manifest `safe_mode: true`).

## Turning it off again

Delete the `SAFE_MODE` file, bump the version (`scripts/bump_version.py gesturesxxvii <new-version>`),
rebuild with `scripts/package.py`, verify, and commit the marker removal together with the
rebuilt `source/` folder. The new version is what makes jinsb show `UPDATE` for users who are on
the safe-mode build.
