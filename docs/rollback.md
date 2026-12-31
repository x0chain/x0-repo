# Rollback and recovery

How to recover from a bad `gesturesxxvii` release, from the smallest user-side action to
pulling the package from the source. Read the [jinsb rules that constrain rollbacks](#jinsb-rules-that-constrain-rollbacks)
first — they are why "just revert the commit" is not a rollback for people who already installed.

## jinsb rules that constrain rollbacks

These come from jinsb's source (`jinsb/Sources.m`, `jinsb/SourcesUI.m`), not from guesswork:

- **Updates only go forward.** jinsb compares the source version with the installed version
  using `[a compare:b options:NSNumericSearch]` and only offers `UPDATE` when the source
  version is *greater*. Publishing an older version, or the same version with different bytes,
  is never offered as an update. A bump to a higher version is the only way to push a fix,
  a rollback or a kill switch to people who already installed.
- **Beware the pre-release suffix.** `NSNumericSearch` compares punctuation and resolves a
  prefix in favour of the longer string, so `0.1.1-alpha` sorts **after** `0.1.1`. To leave or
  roll back a `-alpha`, bump a numeric segment (`0.1.1-alpha` → `0.1.2-alpha` or `0.2.0`), do
  not just drop the suffix at the same numbers.
- **Installed files persist; hooks and overlays do not.** Respring, force-quitting jinsb or
  `rl_hooks_remove_all()` removes every hook and overlay window, but the package stays
  installed and is injected again the next time jinsb is active. There is no "uninstall on
  source removal".
- **Removing a package from the source stops distribution; it does not uninstall.** Devices
  that already installed it keep it until the user uninstalls it or installs a higher version.
- **GitHub Pages caches.** After a push, the old `repo.json` / package file can still be served
  for several minutes (and jinsb may have fetched it already). Refreshing the source in jinsb
  later is what picks up the new state.

## Triage: something is wrong on a device

| Symptom | User action right now (no maintainer needed) | Maintainer follow-up |
|---|---|---|
| An action fires when it should not, or fires in the wrong app | Turn the tweak off with jinsb's Tweak switch, or Settings → `enabled` off. Both hide the strips and indicator and cancel any gesture in progress. | Ship a SAFE_MODE release (below) or a fixed version. |
| Only foreground apps misbehave | Set **In foreground apps** (`bridge_mode`) to **Off** or `Observe only`. core-shell keeps working. | Fix the app-bridge / add the bundle ID to `bridge_deny` in the defaults. |
| Edge swipes feel wrong or too eager | `gesture_action` = `Observe only`, or narrow `edge_width`, or turn off one edge. | Adjust defaults / thresholds in a new version. |
| Screen does not respond at the edges after a crash | Gesture strips are `UIWindow`s owned by the tweak; a respring or force-quitting jinsb tears down hooks and windows. If jinsb itself is alive but confused, toggle jinsb's Tweak switch. | Investigate the teardown path. |
| Tweak does nothing at all | Expected on first run if the hook failed; check jinsb's log for `[gesturesxxvii]` lines. | Read the log line and fix. |
| jinsb is unusable on launch | jinsb launch arg `source=<url>` can point at a different source; `uninstall=<id>` removes the package; or uninstall/reinstall jinsb. Tweaks cannot be added except through a source, so an empty/alternate source leaves nothing injected. | Yank the release, then ship a fixed higher version. |

The last line is the fail-safe: tweaks only exist on a device because jinsb fetched them from
a source the user added. Pointing jinsb at another source or uninstalling the package removes
the script from the next injection.

## 1. Yank a release (stop distributing it)

Use when the release is broken and you want nobody else to install it. This does **not** remove
it from devices that already have it.

```sh
git revert --no-edit <bad-commit>          # or edit the files back to the last good state
python scripts/validate.py --no-built      # inputs are sane
python scripts/package.py                  # rebuild source/ + dist/ (clears the stale package)
python scripts/validate.py                 # built source/ matches inputs
python scripts/verify_archives.py
git add -A && git commit -m "Yank gesturesxxvii <bad-version> from the source"
git push
```

What this does:

- `source/repo.json` no longer lists the package (or lists the last good version). New installs
  see nothing; devices with the bad version get no update offer and keep it until they
  uninstall.
- The old `source/packages/<id>-<version>.json` is deleted from the tree by `package.py`.
- Allow a few minutes for Pages to refresh, then confirm
  `https://<owner>.github.io/x0-repo/source/repo.json` no longer lists the bad version.

If the release GitHub Release exists, mark it as such so nobody downloads the archive:

```sh
gh release edit v<bad-version> --prerelease --notes "Yanked: see docs/rollback.md"
```

or delete it if the tag never worked (`gh release delete v<bad-version>`).

## 2. Ship the SAFE_MODE kill switch (neutralise it for existing users)

Use when the package is already installed and you want existing users to receive a build that
**cannot run any action**.

1. Bump the version to something numerically higher than the bad one:

   ```sh
   python scripts/bump_version.py gesturesxxvii <new-version> --no-build
   # e.g. 0.1.1-alpha -> 0.1.2-alpha (do NOT use plain 0.1.1; see the rules above)
   ```

2. Edit the new `CHANGELOG.md` section (replace the `TODO` bullet).
3. Create the marker file and rebuild:

   ```sh
   touch tweaks/gesturesxxvii/SAFE_MODE        # PowerShell: New-Item -ItemType File tweaks\gesturesxxvii\SAFE_MODE
   python scripts/package.py
   python scripts/validate.py --tag v<new-version>
   python scripts/verify_archives.py           # shows safe_mode=true
   ```

   `scripts/package.py` prints the package `[SAFE_MODE]`, forces the `safe_mode` default to
   `true` and `bridge_mode` to `Off`, and prefixes the script with `var __X0_SAFE_MODE__ = true;`.
   The script then stays in detect + indicator mode even for users whose saved preferences say
   otherwise.

4. Commit and publish:

   ```sh
   git add -A && git commit -m "gesturesxxvii <new-version>: SAFE_MODE kill switch"
   git tag v<new-version> && git push --follow-tags
   ```

5. The tag runs the Release workflow, which validates `tag` against the tweak version, rebuilds,
   verifies `safe_mode=true` and publishes the GitHub Release. Existing users see `UPDATE` in
   jinsb and after installing get the detect-only build.

6. When the underlying problem is fixed, bump **again** (e.g. `0.1.3-alpha`), delete the
   `SAFE_MODE` file, rebuild, tag and push.

Full detail on the kill switch: [`tweaks/gesturesxxvii/SAFE_MODE.md`](../tweaks/gesturesxxvii/SAFE_MODE.md).

## 3. Roll back to the previous good build

- **Nobody installed the bad version yet:** do the yank (step 1) and restore the previous
  package files. Leave the old tag in place; it is a historical record.
- **People already installed the bad version:** a lower version is never offered as an update.
  Re-publish the previous good code under a **new, higher** version number (for example, if
  `0.1.1-alpha` is bad and `0.1.0-alpha` was good, ship the `0.1.0-alpha` code as
  `0.1.2-alpha` with a changelog line saying it restores 0.1.0 behaviour). Alternatively ship
  the SAFE_MODE build (step 2) first to neutralise the bad version, then ship the restored code
  as the next higher version.

## 4. Fix a bad tag or a failed Release workflow

Prefer a new higher version over moving a tag, because a moved tag confuses anyone who already
fetched the archive and because GitHub caches release assets by tag.

If the tag was just pushed, Actions failed, **no GitHub Release was published**, and you are
certain nobody installed it:

```sh
git push origin :refs/tags/v<version>     # delete the remote tag
git tag -d v<version>                     # delete the local tag
# fix the problem, rebuild source/, verify, commit
git tag v<version>
git push origin v<version>
```

If a GitHub Release already exists, delete it first (`gh release delete v<version> --yes`) or,
better, bump the version. A workflow re-run from the Actions tab is safe for transient
failures (network, Pages hiccup); it rebuilds deterministically and re-verifies the archives
before publishing.

## 5. Roll back the tooling or the Pages content

- The source is just static files in `source/` served from `main` `/`. Reverting a commit on
  `main` and pushing re-deploys the previous `source/` through Pages; allow a few minutes for
  the CDN.
- If `source/` on `main` is wrong but the inputs (`tweaks/`, `source.json`) are right, run
  `python scripts/package.py --check` to see the drift, then `python scripts/package.py` and
  commit the regenerated `source/`. CI (`package.py --check` + `git diff --exit-code -- source/`)
  blocks pushes where `source/` does not match the inputs.
- The tweak logic itself never lives in `source/`: `source/` is only a build product of
  `tweaks/<name>/tweak.js` and `package.json`. Roll back the inputs and rebuild.

## Post-rollback checklist

- [ ] `python scripts/validate.py --tag v<version>` passes
- [ ] `python scripts/verify_archives.py` passes and shows the expected `safe_mode=` state
- [ ] `node tests/run_tweak_tests.mjs` passes (22 tests)
- [ ] `python -m unittest discover -s tests -p "test_*.py"` passes
- [ ] `source/repo.json` on Pages lists the intended version (or nothing)
- [ ] GitHub Release (if any) is published/yanked deliberately, notes point to this file
- [ ] Rollback reason and follow-up version are recorded in `tweaks/gesturesxxvii/CHANGELOG.md`
