#!/usr/bin/env python3
"""Write GitHub release notes for a tag to dist/RELEASE_NOTES.md (or --out).

    python scripts/package.py
    python scripts/release_notes.py v0.1.0-alpha

Notes are assembled from package.json, the matching CHANGELOG.md section and dist/manifest.json.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common  # noqa: E402


def changelog_section(text: str, version: str):
    lines = text.splitlines()
    start = None
    heading = re.compile(r"^##\s+\[?v?" + re.escape(version) + r"\]?(?:\s|$)")
    for i, line in enumerate(lines):
        if heading.match(line):
            start = i
            break
    if start is None:
        return ""
    body = []
    for line in lines[start + 1 :]:
        if re.match(r"^##\s+", line):
            break
        body.append(line)
    return "\n".join(body).strip()


def build_notes(root: Path, tag: str, source_url: str | None = None) -> str:
    root = Path(root)
    version = tag[1:] if tag.startswith("v") else tag
    manifest = None
    mpath = root / "dist" / "manifest.json"
    if mpath.is_file():
        manifest = common.load_json(mpath)
    manifest_tweaks = {t["id"]: t for t in (manifest or {}).get("tweaks", [])}

    matched = []
    for tdir in common.tweak_dirs(root):
        pkg = common.load_json(tdir / "package.json")
        if pkg.get("version") == version:
            matched.append((tdir, pkg))
    if not matched:
        raise SystemExit(f"release_notes: no tweak has version {version!r} (tag {tag!r})")

    primary_name = matched[0][1]["name"]
    out = [f"# {primary_name} {tag}", ""]

    for tdir, pkg in matched:
        out.append(f"**{pkg['name']}** `{pkg['id']}` — {pkg.get('description', '')}")
        out.append("")

    out += ["## Install in jinsb", ""]
    url = source_url or "https://<owner>.github.io/x0-repo/source/"
    out.append(f"1. In jinsb, add this source URL: `{url}` (the `source/` folder of this repository is the hostable index).")
    for tdir, pkg in matched:
        out.append(f"2. Install **{pkg['name']}** (`{pkg['id']}`, version `{pkg['version']}`).")
        entry = manifest_tweaks.get(pkg["id"])
        if entry:
            p = entry["package"]
            out.append(f"   Direct hosted package file: `source/{p['file']}` (sha256 `{p['sha256']}`).")
    out.append("")
    out.append("jinsb does not work in LiveContainer. See each tweak's README for limitations before installing.")
    out.append("")

    out += ["## Changes", ""]
    for tdir, pkg in matched:
        note = changelog_section((tdir / "CHANGELOG.md").read_text(encoding="utf-8"), version)
        if note:
            if len(matched) > 1:
                out.append(f"### {pkg['name']}")
                out.append("")
            out.append(note)
            out.append("")

    out += ["## Release artifacts", ""]
    out += ["| File | Size | SHA-256 |", "| --- | ---: | --- |"]
    for tdir, pkg in matched:
        entry = manifest_tweaks.get(pkg["id"])
        if not entry:
            continue
        a = entry["archive"]
        out.append(f"| `dist/{a['file']}` | {a['size']} bytes | `{a['sha256']}` |")
    for extra in ("manifest.json", "SHA256SUMS"):
        p = root / "dist" / extra
        if p.is_file():
            data = p.read_bytes()
            out.append(f"| `dist/{extra}` | {len(data)} bytes | `{common.sha256_bytes(data)}` |")
    out.append("")
    out.append("Verify downloads against `dist/SHA256SUMS` (for example `sha256sum -c SHA256SUMS` inside `dist/`).")
    out.append("")

    out += ["## Status and rollback", ""]
    out.append("- Verification status, device-test gaps and known limits: `docs/verification-matrix.md` and each tweak's README at this tag.")
    out.append("- If this release misbehaves: `docs/rollback.md` covers yanking the release, the `SAFE_MODE` kill switch and re-tagging a fixed build.")
    out.append("")
    return "\n".join(out)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("tag", help="release tag, e.g. v0.1.0-alpha")
    ap.add_argument("--out", default=None, help="output file (default: dist/RELEASE_NOTES.md)")
    ap.add_argument("--source-url", default=None, help="source URL shown in the install steps")
    ap.add_argument("--root", default=str(common.ROOT), help=argparse.SUPPRESS)
    args = ap.parse_args(argv)
    root = Path(args.root)
    out_path = Path(args.out) if args.out else root / "dist" / "RELEASE_NOTES.md"
    text = build_notes(root, args.tag, args.source_url)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(text, encoding="utf-8", newline="\n")
    print(f"release_notes: wrote {out_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
