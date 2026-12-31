#!/usr/bin/env python3
"""Build the hostable jinsb source (source/) and release archives (dist/).

    python scripts/package.py              rebuild source/ and dist/
    python scripts/package.py --no-dist    rebuild source/ only
    python scripts/package.py --check      fail if source/ is stale (nothing is written)

source/ is byte-for-byte what jinsb's own `tools/make_source.py . -o <dir>` produces for this
repository (repo.json, packages/<id>-<version>.json, icons/<id>.png, icon.png) plus a
.nojekyll marker for GitHub Pages. The SAFE_MODE marker file (or X0_SAFE_MODE=1) switches a
package to its forced safe-mode build.
"""

from __future__ import annotations

import argparse
import gzip
import io
import shutil
import sys
import tarfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common  # noqa: E402

ARCHIVE_EXTRA = ("SAFE_MODE.md",)
BUILT_PACKAGE_NAME = "jinsb-package.json"


# ---------------------------------------------------------------------------------------------
# source/
# ---------------------------------------------------------------------------------------------


def source_drift(root: Path, outputs=None):
    """Compare source/ on disk with what package.py would build. Returns a list of messages."""
    root = Path(root)
    if outputs is None:
        outputs, _repo = common.build_outputs(root)
    src_dir = root / "source"
    problems = []
    if not src_dir.is_dir():
        return [f"source/ is missing: run python scripts/package.py"]
    actual = {}
    for p in src_dir.rglob("*"):
        if p.is_file():
            actual[p.relative_to(src_dir).as_posix()] = p
    for rel in sorted(set(outputs) - set(actual)):
        problems.append(f"source/{rel} is missing")
    for rel in sorted(set(actual) - set(outputs)):
        problems.append(f"source/{rel} is stale (not produced by scripts/package.py)")
    for rel in sorted(set(outputs) & set(actual)):
        if actual[rel].read_bytes() != outputs[rel]:
            want, have = common.sha256_bytes(outputs[rel]), common.sha256_file(actual[rel])
            problems.append(f"source/{rel} is out of date ({have[:12]}... on disk, {want[:12]}... expected)")
    return problems


def write_source(root: Path, outputs) -> None:
    src_dir = Path(root) / "source"
    if src_dir.exists():
        shutil.rmtree(src_dir)
    src_dir.mkdir(parents=True)
    for rel, data in outputs.items():
        dest = src_dir / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)


# ---------------------------------------------------------------------------------------------
# dist/
# ---------------------------------------------------------------------------------------------


def archive_name(name: str, version: str) -> str:
    return f"{name}-{version}.tar.gz"


def archive_files(tdir: Path, outputs, rel_package: str):
    """Ordered {file name inside the archive: bytes} for one tweak."""
    tdir = Path(tdir)
    files = {}
    for fname in common.CHECKSUM_FILES + ("checksums.txt",) + ARCHIVE_EXTRA:
        path = tdir / fname
        if path.is_file():
            files[fname] = path.read_bytes()
    files[BUILT_PACKAGE_NAME] = outputs[rel_package]
    return files


def make_archive(folder: str, files: dict) -> bytes:
    """Deterministic .tar.gz: sorted names, fixed mtime/uid/gid/mode, no gzip file name."""
    buf = io.BytesIO()
    with gzip.GzipFile(filename="", mode="wb", fileobj=buf, mtime=0, compresslevel=9) as gz:
        with tarfile.open(fileobj=gz, mode="w", format=tarfile.USTAR_FORMAT) as tar:
            for fname in sorted(files):
                data = files[fname]
                info = tarfile.TarInfo(name=f"{folder}/{fname}")
                info.size = len(data)
                info.mtime = 0
                info.mode = 0o644
                info.uid = 0
                info.gid = 0
                info.uname = ""
                info.gname = ""
                tar.addfile(info, io.BytesIO(data))
    return buf.getvalue()


def expected_dist(root: Path, outputs=None, repo=None):
    """Compute the release artifacts in memory.

    Returns (artifacts, manifest) where artifacts maps a file name inside dist/ to bytes
    (archives, manifest.json, SHA256SUMS).
    """
    root = Path(root)
    if outputs is None or repo is None:
        outputs, repo = common.build_outputs(root)
    by_id = {e["id"]: e for e in repo["packages"]}
    tweaks = []
    artifacts = {}
    for tdir in common.tweak_dirs(root):
        pkg = common.load_json(tdir / "package.json")
        entry = by_id[pkg["id"]]
        safe = common.safe_mode_requested(tdir)
        files = archive_files(tdir, outputs, entry["file"])
        folder = f"{tdir.name}-{pkg['version']}"
        arc = make_archive(folder, files)
        arc_name = archive_name(tdir.name, pkg["version"])
        artifacts[arc_name] = arc
        tweaks.append(
            {
                "id": pkg["id"],
                "directory": tdir.name,
                "name": pkg["name"],
                "version": pkg["version"],
                "safe_mode": safe,
                "package": {
                    "file": entry["file"],
                    "sha256": entry["sha256"],
                    "size": len(outputs[entry["file"]]),
                },
                "archive": {
                    "file": arc_name,
                    "sha256": common.sha256_bytes(arc),
                    "size": len(arc),
                },
                "files": {fname: common.sha256_bytes(data) for fname, data in sorted(files.items())},
            }
        )
    manifest = {"schema": 1, "name": repo["name"], "tweaks": tweaks}
    manifest_bytes = (common.json_text(manifest) + "\n").encode("utf-8")
    artifacts["manifest.json"] = manifest_bytes
    sums = [f"{common.sha256_bytes(artifacts[name])}  {name}" for name in sorted(artifacts)]
    artifacts["SHA256SUMS"] = ("\n".join(sums) + "\n").encode("utf-8")
    return artifacts, manifest


def write_dist(root: Path, artifacts) -> None:
    dist_dir = Path(root) / "dist"
    if dist_dir.exists():
        shutil.rmtree(dist_dir)
    dist_dir.mkdir(parents=True)
    for name, data in artifacts.items():
        (dist_dir / name).write_bytes(data)


# ---------------------------------------------------------------------------------------------
# Build entry points
# ---------------------------------------------------------------------------------------------


def build(root: Path = common.ROOT, check_only: bool = False, dist: bool = True, verbose: bool = True):
    """Validate inputs, build source/ (and optionally dist/). Returns (outputs, manifest)."""
    root = Path(root)
    import validate  # local import: validate imports common, not package

    input_errors, _info = validate.validate_inputs(root)
    if input_errors:
        for e in input_errors:
            print("package: " + e, file=sys.stderr)
        raise common.RepoError(f"{len(input_errors)} validation problem(s); nothing was built")

    outputs, repo = common.build_outputs(root)

    if check_only:
        drift = source_drift(root, outputs)
        if drift:
            for d in drift:
                print("package: " + d, file=sys.stderr)
            raise common.RepoError("source/ is out of date; run python scripts/package.py")
        if verbose:
            print(f"package: source/ is up to date ({len(repo['packages'])} package(s))")
        return outputs, None

    write_source(root, outputs)
    if verbose:
        print(f"package: wrote source/ ({len(outputs)} files, {len(repo['packages'])} package(s))")
        for entry in repo["packages"]:
            print(f"package:   {entry['id']} {entry['version']} -> source/{entry['file']} (sha256 {entry['sha256'][:16]}...)")

    manifest = None
    if dist:
        artifacts, manifest = expected_dist(root, outputs, repo)
        write_dist(root, artifacts)
        if verbose:
            for t in manifest["tweaks"]:
                suffix = " [SAFE_MODE]" if t["safe_mode"] else ""
                print(
                    f"package:   dist/{t['archive']['file']} "
                    f"({t['archive']['size']} bytes, sha256 {t['archive']['sha256'][:16]}...){suffix}"
                )
            print("package: wrote dist/manifest.json and dist/SHA256SUMS")
    return outputs, manifest


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true", help="verify source/ is in sync without writing")
    ap.add_argument("--no-dist", action="store_true", help="skip dist/ archive build")
    ap.add_argument("--root", default=str(common.ROOT), help=argparse.SUPPRESS)
    args = ap.parse_args(argv)
    try:
        build(Path(args.root), check_only=args.check, dist=not args.no_dist)
    except common.RepoError as exc:
        print("package: " + str(exc), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
