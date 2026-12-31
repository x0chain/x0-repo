#!/usr/bin/env python3
"""Bump one tweak's version and refresh everything that depends on it.

    python scripts/bump_version.py gesturesxxvii 0.1.1-alpha
    python scripts/bump_version.py gesturesxxvii 0.1.1-alpha --date 2027-01-05 --no-build

Updates, in order:
  1. tweaks/<name>/package.json       "version"
  2. tweaks/<name>/tweak.js           var VERSION = "..."; and the header comment
  3. tweaks/<name>/CHANGELOG.md       a new "## <version> - <date>" section with a TODO bullet
                                      (skipped if that heading already exists)
  4. tweaks/<name>/checksums.txt      rewritten by scripts/checksums.py logic
  5. source/ and dist/                rebuilt with scripts/package.py (unless --no-build)

Afterwards review CHANGELOG.md, commit tweaks/ and source/ together, and tag v<version>.
"""

from __future__ import annotations

import argparse
import datetime as _dt
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common  # noqa: E402


class BumpError(Exception):
    pass


def _replace_once(pattern: str, repl: str, text: str, what: str, flags=0) -> str:
    new, n = re.subn(pattern, repl, text, count=1, flags=flags)
    if n != 1:
        raise BumpError(f"could not find {what}; nothing was changed")
    return new


def bump(root: Path, tweak: str, new_version: str, date: str | None = None, no_build: bool = False):
    root = Path(root)
    tdir = root / "tweaks" / tweak
    pkg_path = tdir / "package.json"
    js_path = tdir / "tweak.js"
    cl_path = tdir / "CHANGELOG.md"
    for p in (pkg_path, js_path, cl_path):
        if not p.is_file():
            raise BumpError(f"tweaks/{tweak}/{p.name} is missing")

    if len(new_version) > 64 or not common.VERSION_RE.match(new_version):
        raise BumpError(
            f"{new_version!r} is not a valid version (try 0.1.1-alpha, 0.2.0 or 1.0.0-beta.1)"
        )
    date = date or _dt.date.today().isoformat()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date):
        raise BumpError(f"--date must be YYYY-MM-DD, got {date!r}")

    pkg_text = pkg_path.read_text(encoding="utf-8")
    try:
        pkg = json.loads(pkg_text)
    except Exception as exc:  # noqa: BLE001
        raise BumpError(f"tweaks/{tweak}/package.json is not valid JSON: {exc}") from exc
    old_version = pkg.get("version")
    if not isinstance(old_version, str) or not old_version:
        raise BumpError("package.json has no version")
    if old_version == new_version:
        raise BumpError(f"tweaks/{tweak} is already at {new_version}")

    # ---- compute every new file before writing anything -------------------------------------
    pkg_new = _replace_once(
        r'^(\s*"version"\s*:\s*)"' + re.escape(old_version) + r'"',
        lambda m: m.group(1) + json.dumps(new_version),
        pkg_text,
        f'"version": "{old_version}" in package.json',
        flags=re.MULTILINE,
    )
    # Make sure the edit is the only thing that changed.
    if json.loads(pkg_new).get("version") != new_version:
        raise BumpError("package.json version edit did not apply cleanly")

    js_text = js_path.read_text(encoding="utf-8")
    js_new = _replace_once(
        r'^(\s*var\s+VERSION\s*=\s*)"' + re.escape(old_version) + r'"(\s*;)',
        lambda m: m.group(1) + json.dumps(new_version) + m.group(2),
        js_text,
        f'var VERSION = "{old_version}"; in tweak.js',
        flags=re.MULTILINE,
    )
    header_re = r"^(//\s+" + re.escape(tweak) + r"\s+v)" + re.escape(old_version) + r"(\s*)$"
    if re.search(header_re, js_new, flags=re.MULTILINE):
        js_new = re.sub(header_re, lambda m: m.group(1) + new_version + m.group(2), js_new, count=1, flags=re.MULTILINE)

    cl_text = cl_path.read_text(encoding="utf-8")
    heading_re = re.compile(r"^##\s+\[?v?" + re.escape(new_version) + r"\]?(?:\s|$)", re.MULTILINE)
    changelog_note = "section already present"
    if not heading_re.search(cl_text):
        stub = (
            f"## {new_version} - {date}\n\n"
            "### Changed\n\n"
            "- TODO: describe the changes in this release.\n\n"
        )
        m = re.search(r"^##\s+", cl_text, flags=re.MULTILINE)
        if m:
            cl_new = cl_text[: m.start()] + stub + cl_text[m.start() :]
        else:
            sep = "" if cl_text.endswith("\n\n") else ("\n" if cl_text.endswith("\n") else "\n\n")
            cl_new = cl_text + sep + stub
        changelog_note = "stub inserted (edit the TODO bullet before tagging)"
    else:
        cl_new = cl_text if cl_text.endswith("\n") else cl_text + "\n"

    # ---- write ------------------------------------------------------------------------------
    pkg_path.write_text(pkg_new, encoding="utf-8", newline="\n")
    js_path.write_text(js_new if js_new.endswith("\n") else js_new + "\n", encoding="utf-8", newline="\n")
    if cl_new != cl_text:
        cl_path.write_text(cl_new, encoding="utf-8", newline="\n")
    checksums_changed = common.write_checksums(tdir)

    result = {
        "tweak": tweak,
        "old": old_version,
        "new": new_version,
        "date": date,
        "checksums_changed": checksums_changed,
        "changelog": changelog_note,
        "built": False,
    }
    if not no_build:
        import package as pkgtool  # local import keeps --no-build light

        pkgtool.build(root, verbose=True)
        result["built"] = True
    return result


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("tweak", help="tweak directory name, e.g. gesturesxxvii")
    ap.add_argument("version", help="new version, e.g. 0.1.1-alpha")
    ap.add_argument("--date", help="changelog date (default: today, YYYY-MM-DD)")
    ap.add_argument("--no-build", action="store_true", help="do not rebuild source/ and dist/")
    ap.add_argument("--root", default=str(common.ROOT), help=argparse.SUPPRESS)
    args = ap.parse_args(argv)
    try:
        r = bump(Path(args.root), args.tweak, args.version, args.date, args.no_build)
    except (BumpError, common.RepoError) as exc:
        print("bump_version: " + str(exc), file=sys.stderr)
        return 1
    print(f"bump_version: tweaks/{r['tweak']} {r['old']} -> {r['new']}")
    print(f"bump_version: CHANGELOG.md {r['changelog']}")
    print(f"bump_version: checksums.txt {'updated' if r['checksums_changed'] else 'unchanged'}")
    if r["built"]:
        print("bump_version: rebuilt source/ and dist/")
    else:
        print("bump_version: skipped build (--no-build); run python scripts/package.py and verify_archives.py")
    print(
        "bump_version: next: review CHANGELOG.md, commit tweaks/ + source/, "
        f"then tag v{r['new']} and push"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
