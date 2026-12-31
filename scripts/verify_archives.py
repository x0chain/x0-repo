#!/usr/bin/env python3
"""Verify dist/: release archives, manifest.json and SHA256SUMS against the repository.

    python scripts/package.py
    python scripts/verify_archives.py

Checks:
  * every artifact scripts/package.py would produce is present in dist/ and byte-identical
    (archives are deterministic, so a stale or hand-edited archive fails here)
  * SHA256SUMS lists every artifact with the right hash
  * manifest.json matches source/repo.json (package path, sha256, size) and the current tweak files
  * each .tar.gz extracts to exactly the expected files, safely (regular files only, no absolute
    or '..' paths), and its jinsb-package.json is the exact hosted package file
  * SAFE_MODE consistency: manifest.safe_mode, the script marker and forced pref defaults agree
    with whether the SAFE_MODE marker file / X0_SAFE_MODE is set for that tweak

Exits 0 when clean, 1 otherwise.
"""

from __future__ import annotations

import argparse
import io
import json
import re
import sys
import tarfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common  # noqa: E402
import package as pkgtool  # noqa: E402


def _safe_member_names(tar: tarfile.TarFile):
    """Return (files {basename: bytes}, errors)."""
    files = {}
    errors = []
    for m in tar.getmembers():
        name = m.name
        if not m.isfile():
            errors.append(f"archive member {name!r} is not a regular file")
            continue
        if name.startswith("/") or "\\" in name or any(part in ("..", "") for part in name.split("/")):
            errors.append(f"archive member {name!r} has an unsafe path")
            continue
        parts = name.split("/")
        if len(parts) != 2:
            errors.append(f"archive member {name!r} is not directly inside the top-level folder")
            continue
        base = parts[1]
        if base in files:
            errors.append(f"archive member {name!r} appears twice")
            continue
        fh = tar.extractfile(m)
        files[base] = fh.read() if fh is not None else b""
    return files, errors


def verify(root: Path = common.ROOT):
    root = Path(root)
    errors = []
    notes = []

    try:
        outputs, repo = common.build_outputs(root)
    except common.RepoError as exc:
        return [f"cannot build repository in memory: {exc}"], notes

    base_errors = []
    import validate  # local import, avoids import cycle surprises

    base_errors += validate.validate_built_source(root)
    if base_errors:
        return ["built source/ is not valid; fix it before verifying dist/: " + e for e in base_errors], notes

    artifacts, manifest = pkgtool.expected_dist(root, outputs, repo)
    dist_dir = root / "dist"
    if not dist_dir.is_dir():
        return ["dist/ is missing; run python scripts/package.py"], notes

    # 1. dist/ contents must be exactly the freshly computed, deterministic artifacts
    #    (RELEASE_NOTES.md is allowed as an extra generated file).
    allowed_extra = {"RELEASE_NOTES.md"}
    on_disk = {p.name for p in dist_dir.iterdir() if p.is_file()}
    for name in sorted(set(artifacts) - on_disk):
        errors.append(f"dist/{name} is missing; run python scripts/package.py")
    for name in sorted(on_disk - set(artifacts) - allowed_extra):
        errors.append(f"dist/{name} is unexpected (not produced by scripts/package.py)")
    for name in sorted(set(artifacts) & on_disk):
        disk = (dist_dir / name).read_bytes()
        if disk != artifacts[name]:
            errors.append(
                f"dist/{name} differs from a fresh build "
                f"(disk sha256 {common.sha256_bytes(disk)[:12]}..., expected {common.sha256_bytes(artifacts[name])[:12]}...); "
                "run python scripts/package.py"
            )

    # 2. SHA256SUMS
    sums_path = dist_dir / "SHA256SUMS"
    sums = {}
    if sums_path.is_file():
        for lineno, raw in enumerate(sums_path.read_text(encoding="utf-8").splitlines(), 1):
            if not raw.strip():
                continue
            m = re.fullmatch(r"([0-9a-f]{64})  (\S+)", raw)
            if not m:
                errors.append(f"dist/SHA256SUMS:{lineno}: malformed line {raw!r}")
                continue
            if m.group(2) in sums:
                errors.append(f"dist/SHA256SUMS:{lineno}: duplicate entry {m.group(2)!r}")
            sums[m.group(2)] = m.group(1)
            p = dist_dir / m.group(2)
            if not p.is_file():
                errors.append(f"dist/SHA256SUMS lists {m.group(2)!r} but dist/{m.group(2)} does not exist")
            elif common.sha256_file(p) != m.group(1):
                errors.append(f"dist/SHA256SUMS: hash for {m.group(2)!r} does not match the file")
        expected_sum_names = set(artifacts) - {"SHA256SUMS"}
        for name in sorted(expected_sum_names - set(sums)):
            errors.append(f"dist/SHA256SUMS has no entry for {name!r}")
        for name in sorted(set(sums) - expected_sum_names):
            errors.append(f"dist/SHA256SUMS lists unexpected file {name!r}")
    else:
        errors.append("dist/SHA256SUMS is missing")

    # 3. manifest.json
    manifest_path = dist_dir / "manifest.json"
    disk_manifest = None
    if manifest_path.is_file():
        try:
            disk_manifest = common.load_json(manifest_path)
        except Exception as exc:  # noqa: BLE001
            errors.append(f"dist/manifest.json: {exc}")
    else:
        errors.append("dist/manifest.json is missing")

    repo_by_id = {e["id"]: e for e in repo["packages"]}
    dirs_by_name = {d.name: d for d in common.tweak_dirs(root)}

    if isinstance(disk_manifest, dict):
        if disk_manifest.get("schema") != 1:
            errors.append("dist/manifest.json: schema must be 1")
        entries = disk_manifest.get("tweaks")
        if not isinstance(entries, list) or not entries:
            errors.append("dist/manifest.json: tweaks must be a non-empty list")
            entries = []
        listed_ids = set()
        for ent in entries:
            if not isinstance(ent, dict):
                errors.append("dist/manifest.json: tweak entry must be an object")
                continue
            pid = ent.get("id")
            at = f"dist/manifest.json: {pid}"
            listed_ids.add(pid)
            index_entry = repo_by_id.get(pid)
            if index_entry is None:
                errors.append(f"{at}: not listed in source/repo.json")
                continue
            for k in ("name", "version"):
                if ent.get(k) != index_entry[k]:
                    errors.append(f"{at}: {k} {ent.get(k)!r} does not match source/repo.json ({index_entry[k]!r})")
            tdir = dirs_by_name.get(ent.get("directory"))
            if tdir is None:
                errors.append(f"{at}: tweak directory {ent.get('directory')!r} no longer exists")
                continue
            pkg = common.load_json(tdir / "package.json")
            if pkg.get("id") != pid:
                errors.append(f"{at}: directory {tdir.name} now holds a different tweak id ({pkg.get('id')!r})")
                continue
            safe_expected = common.safe_mode_requested(tdir)
            if ent.get("safe_mode") is not safe_expected:
                errors.append(
                    f"{at}: manifest safe_mode={ent.get('safe_mode')!r} but the repository says {safe_expected!r} "
                    "(run scripts/package.py)"
                )
            pkg_meta = ent.get("package") or {}
            built = outputs[index_entry["file"]]
            if pkg_meta.get("file") != index_entry["file"]:
                errors.append(f"{at}: manifest package.file does not match the index entry")
            if pkg_meta.get("sha256") != index_entry["sha256"]:
                errors.append(f"{at}: manifest package.sha256 does not match the index entry")
            if pkg_meta.get("size") != len(built):
                errors.append(f"{at}: manifest package.size does not match the built package")
            if common.sha256_bytes(built) != index_entry["sha256"]:
                errors.append(f"{at}: built package hash does not match the index entry")

            arc_meta = ent.get("archive") or {}
            arc_name = pkgtool.archive_name(tdir.name, pkg["version"])
            if arc_meta.get("file") != arc_name:
                errors.append(f"{at}: manifest archive.file should be {arc_name!r}")
            arc_path = dist_dir / arc_name
            if not arc_path.is_file():
                # already reported as missing above; nothing more to inspect
                continue
            arc_bytes = arc_path.read_bytes()
            if arc_meta.get("sha256") != common.sha256_bytes(arc_bytes):
                errors.append(f"{at}: manifest archive.sha256 does not match dist/{arc_name}")
            if arc_meta.get("size") != len(arc_bytes):
                errors.append(f"{at}: manifest archive.size does not match dist/{arc_name}")

            # 4. Extract (in memory) and verify the archive contents
            expected_files = pkgtool.archive_files(tdir, outputs, index_entry["file"])
            try:
                with tarfile.open(fileobj=io.BytesIO(arc_bytes), mode="r:gz") as tar:
                    members, member_errors = _safe_member_names(tar)
            except Exception as exc:  # noqa: BLE001
                errors.append(f"{at}: dist/{arc_name} is not a readable .tar.gz ({exc})")
                continue
            errors.extend(f"{at}: {e}" for e in member_errors)
            for fname in sorted(set(expected_files) - set(members)):
                errors.append(f"{at}: archive {arc_name} is missing {fname}")
            for fname in sorted(set(members) - set(expected_files)):
                errors.append(f"{at}: archive {arc_name} has unexpected file {fname}")
            for fname in sorted(set(expected_files) & set(members)):
                if members[fname] != expected_files[fname]:
                    errors.append(f"{at}: archive {arc_name} has a stale or modified {fname}")
            files_meta = ent.get("files") or {}
            for fname, data in expected_files.items():
                if files_meta.get(fname) != common.sha256_bytes(data):
                    errors.append(f"{at}: manifest files[{fname!r}] does not match the current file")

            # 5. SAFE_MODE consistency inside the built package
            try:
                body = json.loads(members.get(pkgtool.BUILT_PACKAGE_NAME, b"{}").decode("utf-8"))
            except Exception as exc:  # noqa: BLE001
                errors.append(f"{at}: archive {arc_name} has an unreadable {pkgtool.BUILT_PACKAGE_NAME} ({exc})")
                body = {}
            script = body.get("script", "") if isinstance(body, dict) else ""
            has_marker = common.script_has_safe_mode_marker(script)
            if safe_expected and not (has_marker and script.startswith(common.SAFE_MODE_PREFIX)):
                errors.append(f"{at}: SAFE_MODE is active but the built package lacks the forced marker prefix")
            if not safe_expected and has_marker:
                errors.append(f"{at}: built package has the SAFE_MODE marker but SAFE_MODE is not active; rebuild")
            prefs = {r.get("key"): r for r in (body.get("prefs") or []) if isinstance(r, dict)}
            if safe_expected:
                if prefs.get("safe_mode", {}).get("default") is not True:
                    errors.append(f"{at}: SAFE_MODE build must default safe_mode to true")
                if prefs.get("bridge_mode", {}).get("default") != "Off":
                    errors.append(f'{at}: SAFE_MODE build must default bridge_mode to "Off"')
            else:
                schema = {r.get("key"): r for r in (pkg.get("prefs") or []) if isinstance(r, dict)}
                if prefs.get("safe_mode", {}).get("default") != schema.get("safe_mode", {}).get("default"):
                    errors.append(f"{at}: safe_mode default drifted from package.json without SAFE_MODE")
                if prefs.get("bridge_mode", {}).get("default") != schema.get("bridge_mode", {}).get("default"):
                    errors.append(f"{at}: bridge_mode default drifted from package.json without SAFE_MODE")

            notes.append(
                f"{pid} {ent.get('version')}: dist/{arc_name} "
                f"(sha256 {arc_meta.get('sha256', '?')[:16]}..., {len(members)} files, "
                f"safe_mode={str(safe_expected).lower()})"
            )
        for pid in sorted(set(repo_by_id) - listed_ids):
            errors.append(f"dist/manifest.json: {pid} from source/repo.json is not listed")
    return errors, notes


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--root", default=str(common.ROOT), help=argparse.SUPPRESS)
    args = ap.parse_args(argv)
    errors, notes = verify(Path(args.root))
    for n in notes:
        print("verify: " + n)
    for e in errors:
        print("verify: ERROR: " + e, file=sys.stderr)
    if errors:
        print(f"verify: FAILED ({len(errors)} error(s))", file=sys.stderr)
        return 1
    print(f"verify: OK ({len(notes)} archive(s))")
    return 0


if __name__ == "__main__":
    sys.exit(main())
