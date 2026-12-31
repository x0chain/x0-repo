#!/usr/bin/env python3
"""Update or check tweaks/<name>/checksums.txt.

Usage:
    python scripts/checksums.py            # rewrite checksums.txt for every tweak
    python scripts/checksums.py --check    # exit 1 if any checksums.txt is missing or stale
    python scripts/checksums.py gesturesxxvii [...]
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common  # noqa: E402


def check_tweak(tdir: Path):
    errors = []
    entries, parse_errors = common.read_checksums(tdir)
    errors.extend(f"tweaks/{tdir.name}: {e}" for e in parse_errors)
    for name in common.CHECKSUM_FILES:
        path = tdir / name
        if not path.is_file():
            errors.append(f"tweaks/{tdir.name}: {name} is missing")
            continue
        want = common.sha256_file(path)
        have = entries.get(name)
        if have is None:
            errors.append(f"tweaks/{tdir.name}: checksums.txt has no entry for {name}")
        elif have != want:
            errors.append(
                f"tweaks/{tdir.name}: checksum mismatch for {name} "
                f"(checksums.txt {have[:12]}..., file {want[:12]}...); run scripts/checksums.py"
            )
    extra = sorted(set(entries) - set(common.CHECKSUM_FILES))
    for name in extra:
        errors.append(f"tweaks/{tdir.name}: checksums.txt lists unexpected file {name}")
    return errors


def selected_dirs(names):
    dirs = common.tweak_dirs()
    if not names:
        return dirs
    by_name = {d.name: d for d in dirs}
    out = []
    for n in names:
        if n not in by_name:
            raise SystemExit(f"checksums: no tweak directory named {n!r}")
        out.append(by_name[n])
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("tweaks", nargs="*", help="tweak directory names (default: all)")
    ap.add_argument("--check", action="store_true", help="verify instead of rewriting")
    args = ap.parse_args(argv)

    dirs = selected_dirs(args.tweaks)
    if not dirs:
        print("checksums: no tweaks found", file=sys.stderr)
        return 1

    if args.check:
        errors = []
        for tdir in dirs:
            errors.extend(check_tweak(tdir))
        for e in errors:
            print("checksums: " + e, file=sys.stderr)
        if errors:
            return 1
        print(f"checksums: OK ({', '.join(d.name for d in dirs)})")
        return 0

    for tdir in dirs:
        changed = common.write_checksums(tdir)
        print(f"checksums: {'updated' if changed else 'unchanged'} tweaks/{tdir.name}/checksums.txt")
    return 0


if __name__ == "__main__":
    sys.exit(main())
