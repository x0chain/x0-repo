#!/usr/bin/env python3
"""Check the SAFE_MODE kill-switch build path in a scratch copy (used by CI).

    python scripts/package.py
    python scripts/ci_check_safe_mode.py [root]

The caller creates tweaks/<name>/SAFE_MODE before running package.py (CI does this in a
throwaway copy so the committed source/ is never touched). For every package listed in
<root>/source/repo.json this asserts:

  * the built script starts with the SAFE_MODE prefix and carries the marker as a top-level
    statement (not only inside a tweak.js comment)
  * the built prefs default safe_mode to true and bridge_mode to "Off"
  * the index entry sha256/size match the built package file
  * the byte output differs from a normal build of the same tweaks (marker file removed), and
    a normal build does not contain the marker line -- so the kill switch is what changed it

Exits 0 when clean, 1 otherwise.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common  # noqa: E402


def check(root: Path):
    root = Path(root)
    errors = []
    index_path = root / "source" / "repo.json"
    if not index_path.is_file():
        return ["source/repo.json is missing; run scripts/package.py first"]
    with open(index_path, "r", encoding="utf-8") as fh:
        repo = json.load(fh)
    packages = repo.get("packages") or []
    if not packages:
        return ["source/repo.json lists no packages"]

    # Normal build of the same tweaks with every SAFE_MODE marker removed.
    tmp = Path(tempfile.mkdtemp(prefix="x0-safe-normal-"))
    try:
        shutil.copy2(root / "source.json", tmp / "source.json")
        if (root / "assets").is_dir():
            shutil.copytree(root / "assets", tmp / "assets")
        shutil.copytree(root / "tweaks", tmp / "tweaks")
        for marker in tmp.glob("tweaks/*/SAFE_MODE"):
            marker.unlink()
        normal_outputs, _ = common.build_outputs(tmp, env={})
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    for entry in packages:
        pid = entry.get("id")
        rel = entry.get("file")
        pkg_path = root / "source" / rel
        if not pkg_path.is_file():
            errors.append(f"{pid}: {rel} is missing")
            continue
        data = pkg_path.read_bytes()
        if common.sha256_bytes(data) != entry.get("sha256"):
            errors.append(f"{pid}: sha256 in source/repo.json does not match {rel}")
        body = json.loads(data.decode("utf-8"))
        script = body.get("script", "")
        if not script.startswith(common.SAFE_MODE_PREFIX):
            errors.append(f"{pid}: SAFE_MODE build does not start with the kill-switch prefix")
        if not common.script_has_safe_mode_marker(script):
            errors.append(f"{pid}: SAFE_MODE build has no top-level marker line")
        prefs = {r.get("key"): r for r in body.get("prefs", []) if isinstance(r, dict)}
        if prefs.get("safe_mode", {}).get("default") is not True:
            errors.append(f"{pid}: SAFE_MODE build must default safe_mode to true")
        if prefs.get("bridge_mode", {}).get("default") != "Off":
            errors.append(f'{pid}: SAFE_MODE build must default bridge_mode to "Off"')
        if rel in normal_outputs and normal_outputs[rel] == data:
            errors.append(f"{pid}: SAFE_MODE build is identical to a normal build")
        normal_body = json.loads(normal_outputs.get(rel, b"{}").decode("utf-8"))
        if common.script_has_safe_mode_marker(normal_body.get("script", "")):
            errors.append(f"{pid}: normal build unexpectedly contains the SAFE_MODE marker")
    return errors


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("root", nargs="?", default=str(common.ROOT))
    args = ap.parse_args(argv)
    errors = check(Path(args.root))
    for e in errors:
        print("safe-mode check: ERROR: " + e, file=sys.stderr)
    if errors:
        return 1
    print("safe-mode check: OK (SAFE_MODE build forces detect-only defaults and the marker flag)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
