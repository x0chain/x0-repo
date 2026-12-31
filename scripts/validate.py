#!/usr/bin/env python3
"""Validate the x0 repo inputs, the built source/ folder and (optionally) a release tag.

    python scripts/validate.py                  # everything, including source/ sync
    python scripts/validate.py --no-built       # skip source/repo.json checks (inputs only)
    python scripts/validate.py --tag v0.1.0-alpha

Checks performed:
  * source.json, its icon, every tweak directory (package.json, prefs schema, tweak.js syntax
    and size limits, icon PNG format/size, README/CHANGELOG/SAFE_MODE.md, checksums.txt)
  * source/repo.json and every package it lists (schema, id/version, sha256, sizes, icon)
  * that source/ is byte-for-byte what `scripts/package.py` builds right now
  * that a tag name matches the version of at least one tweak

Exits 0 when clean, 1 otherwise.
"""

from __future__ import annotations

import argparse
import re
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common  # noqa: E402
import checksums  # noqa: E402

JS_MODULE_RE = re.compile(r"^\s*(?:import|export)\b", re.MULTILINE)
JS_REQUIRE_RE = re.compile(r"\brequire\s*\(")
JS_VERSION_RE = re.compile(r'var\s+VERSION\s*=\s*"([^"]+)"\s*;')
DIR_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")


def _heading_re(version: str):
    return re.compile(r"^##\s+\[?v?" + re.escape(version) + r"\]?(?:\s|$)", re.MULTILINE)


def _rel_safe(rel: str) -> bool:
    if not isinstance(rel, str) or not rel or rel.startswith("/") or "\\" in rel:
        return False
    p = Path(rel)
    return ".." not in p.parts and not p.is_absolute()


def _icon_problems(data: bytes, where: str, require_180: bool):
    errors = []
    if len(data) > common.MAX_ICON_BYTES:
        errors.append(f"{where}: icon is {len(data)} bytes, over jinsb's {common.MAX_ICON_BYTES}-byte limit")
    info = common.png_info(data)
    if info is None:
        return errors + [f"{where}: not a valid PNG file"]
    w, h = info
    if w <= 0 or h <= 0:
        errors.append(f"{where}: PNG has invalid dimensions {w}x{h}")
    if w != h:
        errors.append(f"{where}: icon should be square, got {w}x{h}")
    if require_180 and (w, h) != (common.ICON_SIZE, common.ICON_SIZE):
        errors.append(f"{where}: tweak icon must be {common.ICON_SIZE}x{common.ICON_SIZE}, got {w}x{h}")
    if not require_180 and not (60 <= w <= 1024):
        errors.append(f"{where}: source icon should be 60-1024 px square, got {w}x{h}")
    return errors


# ---------------------------------------------------------------------------------------------
# Inputs: source.json, tweaks/
# ---------------------------------------------------------------------------------------------


def validate_source_json(root: Path):
    errors = []
    warnings = []
    path = Path(root) / "source.json"
    if not path.is_file():
        return ["source.json is missing"], warnings, None
    try:
        src = common.load_json(path)
    except Exception as exc:  # noqa: BLE001
        return [f"source.json: {exc}"], warnings, None
    if not isinstance(src, dict):
        return ["source.json must be a JSON object"], warnings, None
    if not isinstance(src.get("name"), str) or not src["name"].strip():
        errors.append('source.json: needs a non-empty "name"')
    if "description" in src and not isinstance(src["description"], str):
        errors.append('source.json: "description" must be text')
    try:
        rel = common.source_icon_rel(root, src)
    except common.RepoError as exc:
        errors.append(str(exc))
        return errors, warnings, src
    icon_path = Path(root) / rel
    if not icon_path.is_file():
        errors.append(f"source.json: icon {rel!r} does not exist")
    else:
        errors.extend(_icon_problems(icon_path.read_bytes(), f"source icon {rel}", require_180=False))
    if rel != "assets/source-icon.png":
        warnings.append(
            f"source.json: icon is {rel!r}; the repository convention is 'assets/source-icon.png' "
            "(built source/ always publishes it as icon.png)"
        )
    return errors, warnings, src


def validate_js(path: Path, where: str, node: str | None):
    errors = []
    data = path.read_bytes()
    if not data:
        return [f"{where}: file is empty"]
    if len(data) > common.MAX_PACKAGE_BYTES:
        errors.append(f"{where}: {len(data)} bytes, over jinsb's {common.MAX_PACKAGE_BYTES}-byte package limit")
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError as exc:
        return errors + [f"{where}: not valid UTF-8 ({exc})"]
    if "\x00" in text:
        errors.append(f"{where}: contains NUL bytes")
    if JS_MODULE_RE.search(text):
        errors.append(f"{where}: uses import/export; jinsb runs tweaks as plain scripts")
    if JS_REQUIRE_RE.search(text):
        errors.append(f"{where}: uses require(); jinsb tweaks run in a bare JavaScriptCore context")
    if node:
        try:
            proc = subprocess.run(
                [node, "--check", str(path)], capture_output=True, text=True, timeout=60
            )
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{where}: could not run {node} --check ({exc})")
        else:
            if proc.returncode != 0:
                detail = (proc.stderr or proc.stdout or "").strip().splitlines()
                errors.append(f"{where}: JavaScript syntax check failed: " + " | ".join(detail[:4]))
    return errors


def validate_tweak_dir(tdir: Path, root: Path, node: str | None):
    errors = []
    warnings = []
    name = tdir.name
    where = f"tweaks/{name}"
    if not DIR_NAME_RE.match(name):
        errors.append(f"{where}: directory name must be letters, digits, '.', '-' or '_'")
    try:
        pkg = common.load_json(tdir / "package.json")
    except Exception as exc:  # noqa: BLE001
        return [f"{where}/package.json: {exc}"], warnings, None
    if not isinstance(pkg, dict):
        return [f"{where}/package.json must be a JSON object"], warnings, None

    for k in ("id", "name", "version", "author", "description", "section"):
        if not isinstance(pkg.get(k), str) or not pkg[k].strip():
            errors.append(f'{where}/package.json: "{k}" must be a non-empty string')
    if isinstance(pkg.get("name"), str) and pkg["name"] != name:
        errors.append(f'{where}: directory name and package "name" ({pkg["name"]!r}) must match')
    if isinstance(pkg.get("id"), str) and not common.ID_RE.match(pkg["id"]):
        errors.append(f'{where}: id {pkg["id"]!r} must match {common.ID_RE.pattern}')
    version = pkg.get("version")
    if isinstance(version, str):
        if len(version) > 64 or not common.VERSION_RE.match(version):
            errors.append(
                f"{where}: version {version!r} should look like 1.2.3, 0.1.0-alpha or 1.0.0-beta.1 "
                "(numeric dot segments, optional -prerelease/+build; compared with NSNumericSearch)"
            )
    if "only" in pkg and pkg["only"] not in ("duo", "bar"):
        errors.append(f'{where}: "only" must be "duo" or "bar" when present')
    errors.extend(common.validate_prefs(pkg.get("prefs"), where))

    js_path = tdir / "tweak.js"
    version_ok = False
    if not js_path.is_file():
        errors.append(f"{where}: tweak.js is missing")
    else:
        errors.extend(validate_js(js_path, f"{where}/tweak.js", node))
        text = js_path.read_text(encoding="utf-8", errors="replace")
        m = JS_VERSION_RE.search(text)
        if not m:
            errors.append(f'{where}/tweak.js: needs var VERSION = "<version>"; so the startup log matches package.json')
        else:
            if isinstance(version, str) and m.group(1) != version:
                errors.append(
                    f"{where}/tweak.js: VERSION is {m.group(1)!r} but package.json says {version!r}; "
                    "use scripts/bump_version.py"
                )
            else:
                version_ok = True

    icon_path = tdir / common.DEFAULT_TWEAK_ICON
    if not icon_path.is_file():
        errors.append(f"{where}: icon.png is missing")
    else:
        errors.extend(_icon_problems(icon_path.read_bytes(), f"{where}/icon.png", require_180=True))

    for doc in ("README.md", "CHANGELOG.md", "SAFE_MODE.md"):
        p = tdir / doc
        if not p.is_file() or not p.read_text(encoding="utf-8").strip():
            errors.append(f"{where}: {doc} is missing or empty")

    readme = tdir / "README.md"
    if readme.is_file():
        has_readme = readme.read_text(encoding="utf-8")
        if isinstance(pkg.get("id"), str) and pkg["id"] not in has_readme:
            warnings.append(f"{where}/README.md does not mention the package id {pkg['id']}")
    changelog = tdir / "CHANGELOG.md"
    if changelog.is_file() and isinstance(version, str):
        if not _heading_re(version).search(changelog.read_text(encoding="utf-8")):
            errors.append(f"{where}/CHANGELOG.md: no '## {version}' section for the current version")

    errors.extend(checksums.check_tweak(tdir))

    # Size of the built package files (normal and safe-mode variants).
    if js_path.is_file() and isinstance(version, str):
        script_text = js_path.read_text(encoding="utf-8")
        for safe in (False, True):
            try:
                size = len(common.package_bytes(pkg, script_text, safe))
            except Exception as exc:  # noqa: BLE001
                errors.append(f"{where}: could not build package file: {exc}")
                break
            if size > common.MAX_PACKAGE_BYTES:
                label = "SAFE_MODE build" if safe else "package"
                errors.append(f"{where}: {label} would be {size} bytes, over jinsb's {common.MAX_PACKAGE_BYTES}-byte limit")

    info = {"dir": name, "pkg": pkg, "errors": not errors, "safe_mode": common.safe_mode_requested(tdir)}
    return errors, warnings, info


def validate_inputs(root: Path = common.ROOT, node: str | None = "__auto__"):
    """Validate repository inputs (everything except source/ and dist/)."""
    root = Path(root)
    if node == "__auto__":
        node = shutil.which("node")
    errors = []
    warnings = []
    e, w, _src = validate_source_json(root)
    errors += e
    warnings += w

    dirs = common.tweak_dirs(root)
    if not dirs:
        errors.append("tweaks/: no tweak directory with a package.json was found")
    infos = []
    seen_ids = {}
    for tdir in dirs:
        e, w, info = validate_tweak_dir(tdir, root, node)
        errors += e
        warnings += w
        if info:
            infos.append(info)
            pid = info["pkg"].get("id")
            if isinstance(pid, str):
                if pid in seen_ids:
                    errors.append(f"tweaks/{tdir.name}: id {pid!r} is already used by tweaks/{seen_ids[pid]}")
                else:
                    seen_ids[pid] = tdir.name
    return errors, {"tweaks": infos, "warnings": warnings}


# ---------------------------------------------------------------------------------------------
# Built source/ folder
# ---------------------------------------------------------------------------------------------


def validate_built_source(root: Path):
    """Structural checks on source/repo.json and the files it references."""
    root = Path(root)
    src_dir = root / "source"
    errors = []
    index_path = src_dir / "repo.json"
    if not index_path.is_file():
        return ["source/repo.json is missing; run python scripts/package.py"]
    raw = index_path.read_bytes()
    if len(raw) > common.MAX_INDEX_BYTES:
        errors.append(f"source/repo.json is {len(raw)} bytes, over jinsb's {common.MAX_INDEX_BYTES}-byte limit")
    try:
        repo = common.load_json(index_path)
    except Exception as exc:  # noqa: BLE001
        return errors + [f"source/repo.json: {exc}"]
    if not isinstance(repo, dict):
        return errors + ["source/repo.json must be a JSON object"]
    if not isinstance(repo.get("name"), str) or not repo["name"].strip():
        errors.append("source/repo.json: needs a non-empty \"name\"")
    if "description" in repo and not isinstance(repo["description"], str):
        errors.append("source/repo.json: \"description\" must be text")
    icon = repo.get("icon")
    if icon is not None:
        if not _rel_safe(icon):
            errors.append(f"source/repo.json: icon {icon!r} must be a relative path")
        elif not (src_dir / icon).is_file():
            errors.append(f"source/repo.json: icon file {icon!r} is missing")
        else:
            errors.extend(_icon_problems((src_dir / icon).read_bytes(), f"source/{icon}", require_180=False))
    packages = repo.get("packages")
    if not isinstance(packages, list) or not packages:
        return errors + ["source/repo.json: \"packages\" must be a non-empty list"]

    seen = set()
    for i, entry in enumerate(packages):
        at = f"source/repo.json: packages[{i}]"
        if not isinstance(entry, dict):
            errors.append(f"{at}: must be an object")
            continue
        for k in ("id", "name", "version"):
            if not isinstance(entry.get(k), str) or not entry[k]:
                errors.append(f'{at}: needs a non-empty "{k}"')
        pid = entry.get("id")
        at = f"source/repo.json: packages[{pid or i}]"
        if isinstance(pid, str):
            if not common.ID_RE.match(pid):
                errors.append(f"{at}: id is not accepted by jinsb")
            if pid in seen:
                errors.append(f"{at}: duplicate id in the index")
            seen.add(pid)
        version = entry.get("version")
        if isinstance(version, str) and not common.VERSION_RE.match(version):
            errors.append(f"{at}: version {version!r} is not NSNumericSearch-friendly")
        file_rel = entry.get("file")
        if not _rel_safe(file_rel):
            errors.append(f"{at}: \"file\" must be a relative path, got {file_rel!r}")
            continue
        pkg_path = src_dir / file_rel
        if not pkg_path.is_file():
            errors.append(f"{at}: package file {file_rel!r} is missing")
            continue
        data = pkg_path.read_bytes()
        if len(data) > common.MAX_PACKAGE_BYTES:
            errors.append(f"{at}: {file_rel} is {len(data)} bytes, over the {common.MAX_PACKAGE_BYTES}-byte limit")
        want = entry.get("sha256")
        if not isinstance(want, str) or not re.fullmatch(r"[0-9a-f]{64}", want):
            errors.append(f"{at}: needs a lowercase hex sha256")
        elif want != common.sha256_bytes(data):
            errors.append(f"{at}: sha256 does not match {file_rel}")
        try:
            body = common.load_json(pkg_path)
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{at}: {file_rel} is not valid JSON ({exc})")
            continue
        if not isinstance(body, dict):
            errors.append(f"{at}: {file_rel} must be a JSON object")
            continue
        if body.get("id") != pid:
            errors.append(f"{at}: package file id {body.get('id')!r} does not match the index entry")
        if body.get("version") != version:
            errors.append(f"{at}: package file version {body.get('version')!r} does not match the index entry")
        script = body.get("script")
        if not isinstance(script, str) or not script.strip():
            errors.append(f"{at}: package file has no script")
        errors.extend(common.validate_prefs(body.get("prefs"), f"{at} ({file_rel})"))
        picon = entry.get("icon")
        if picon is not None:
            if not _rel_safe(picon):
                errors.append(f"{at}: icon {picon!r} must be a relative path")
            elif not (src_dir / picon).is_file():
                errors.append(f"{at}: icon file {picon!r} is missing")
            else:
                errors.extend(_icon_problems((src_dir / picon).read_bytes(), f"source/{picon}", require_180=True))
    return errors


def validate_sync(root: Path = common.ROOT):
    """source/ must be byte-for-byte what package.py builds from the current inputs."""
    import package as pkgtool

    try:
        outputs, _repo = common.build_outputs(root)
    except common.RepoError as exc:
        return [f"cannot build source in memory: {exc}"]
    return pkgtool.source_drift(root, outputs)


def validate_tag(root: Path, tag: str):
    version = tag[1:] if tag.startswith("v") else tag
    errors = []
    if not common.VERSION_RE.match(version):
        return [f"tag {tag!r}: {version!r} is not a valid version string"]
    versions = []
    for tdir in common.tweak_dirs(root):
        try:
            pkg = common.load_json(tdir / "package.json")
        except Exception:  # noqa: BLE001
            continue
        versions.append((tdir.name, pkg.get("version")))
    if not any(v == version for _, v in versions):
        have = ", ".join(f"{d}={v}" for d, v in versions) or "none"
        errors.append(f"tag {tag!r}: no tweak has version {version!r} (found: {have})")
    return errors


# ---------------------------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------------------------


def validate_repo(root: Path = common.ROOT, check_built: bool = True, tag: str | None = None, node="__auto__"):
    root = Path(root)
    errors, meta = validate_inputs(root, node=node)
    warnings = list(meta.get("warnings", []))
    if check_built:
        errors.extend(validate_built_source(root))
        errors.extend(validate_sync(root))
    if tag:
        errors.extend(validate_tag(root, tag))
    return errors, warnings, meta


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--root", default=str(common.ROOT), help=argparse.SUPPRESS)
    ap.add_argument("--no-built", action="store_true", help="skip source/ checks (inputs only)")
    ap.add_argument("--tag", help="also check that the tag (v1.2.3) matches a tweak version")
    ap.add_argument("--quiet", action="store_true")
    ap.add_argument("--no-node", action="store_true", help="skip `node --check` even if node is installed")
    args = ap.parse_args(argv)

    errors, warnings, meta = validate_repo(
        Path(args.root), check_built=not args.no_built, tag=args.tag, node=None if args.no_node else "__auto__"
    )
    for w in warnings:
        print("validate: warning: " + w, file=sys.stderr)
    for e in errors:
        print("validate: ERROR: " + e, file=sys.stderr)
    if errors:
        print(f"validate: FAILED ({len(errors)} error(s))", file=sys.stderr)
        return 1
    if not args.quiet:
        node_note = "node --check: " + ("ran" if shutil.which("node") and not args.no_node else "skipped")
        tweaks = ", ".join(f"{t['dir']} {t['pkg']['version']}" for t in meta["tweaks"])
        scope = "inputs + source/" if not args.no_built else "inputs"
        print(f"validate: OK [{scope}] - {tweaks}; {node_note}")
        for t in meta["tweaks"]:
            if t["safe_mode"]:
                print(f"validate: note: SAFE_MODE is active for {t['dir']} (builds as detect-only)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
