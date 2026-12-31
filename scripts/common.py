"""Shared helpers for the x0 repo tooling.

Standard library only, Python 3.9+. Everything here mirrors what jinsb's own
`tools/make_source.py` and `jinsb/Sources.m` accept, so that the built `source/`
folder can be served to jinsb without changes.
"""

from __future__ import annotations

import copy
import hashlib
import json
import os
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Fields that make_source.py copies from package.json into the index entry / package body.
INDEX_FIELDS = ("id", "name", "version", "author", "description", "section", "only")

# Limits enforced by jinsb (Sources.m / Script.m).
MAX_INDEX_BYTES = 8 * 1024 * 1024
MAX_PACKAGE_BYTES = 2 * 1024 * 1024
MAX_ICON_BYTES = 4 * 1024 * 1024

ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")
# Keep versions simple and NSNumericSearch-friendly: numeric dot segments, optional
# -prerelease / +build metadata made of ASCII alphanumerics, dots and hyphens.
VERSION_RE = re.compile(
    r"^[0-9]+(?:\.[0-9]+)*(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$"
)
PREF_KINDS = ("switch", "slider", "text", "choice", "note")
PREF_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")

# Files that every tweak directory must have and that checksums.txt covers.
CHECKSUM_FILES = ("package.json", "tweak.js", "icon.png", "README.md", "CHANGELOG.md")
# Extra documentation files that are allowed but not hashed.
OPTIONAL_DOC_FILES = ("SAFE_MODE.md", "SAFE_MODE.example")

ICON_SIZE = 180
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"

SAFE_MODE_FILE = "SAFE_MODE"
SAFE_MODE_ENV = "X0_SAFE_MODE"
SAFE_MODE_MARKER = "var __X0_SAFE_MODE__ = true;"
SAFE_MODE_PREFIX = (
    "/* SAFE_MODE build: forced by the " + SAFE_MODE_FILE + " kill-switch at packaging time */\n"
    + SAFE_MODE_MARKER
    + "\n"
)

DEFAULT_SOURCE_ICON = "icon.png"
DEFAULT_TWEAK_ICON = "icon.png"


class RepoError(Exception):
    """A user-facing repository/build error."""


# ---------------------------------------------------------------------------------------------
# Hashing and JSON
# ---------------------------------------------------------------------------------------------


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def load_json(path: Path):
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def json_text(obj) -> str:
    """Serialization used by jinsb's make_source.py: ensure_ascii=False, indent=1."""
    return json.dumps(obj, ensure_ascii=False, indent=1)


def png_info(data: bytes):
    """Return (width, height) for PNG bytes, or None if this is not a PNG."""
    if len(data) < 24 or data[:8] != PNG_SIGNATURE or data[12:16] != b"IHDR":
        return None
    return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")


# ---------------------------------------------------------------------------------------------
# Repository layout
# ---------------------------------------------------------------------------------------------


def tweak_dirs(root: Path = ROOT):
    """Tweak directories (those containing package.json), sorted by directory name."""
    base = Path(root) / "tweaks"
    if not base.is_dir():
        return []
    return sorted(
        (p for p in base.iterdir() if p.is_dir() and (p / "package.json").is_file()),
        key=lambda p: p.name,
    )


def safe_mode_from_env(env=None) -> bool:
    env = os.environ if env is None else env
    return str(env.get(SAFE_MODE_ENV, "")).strip().lower() in ("1", "true", "yes", "on")


def safe_mode_requested(tweak_dir: Path, env=None) -> bool:
    """The SAFE_MODE kill switch is on when the marker file exists or X0_SAFE_MODE is truthy."""
    return (Path(tweak_dir) / SAFE_MODE_FILE).exists() or safe_mode_from_env(env)


# ---------------------------------------------------------------------------------------------
# Pref validation (mirrors sources_prefs_schema in jinsb/Sources.m)
# ---------------------------------------------------------------------------------------------


def is_number(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def validate_prefs(prefs, where: str):
    """Return a list of problems that would make jinsb drop or misread a prefs schema."""
    errors = []
    if prefs is None:
        return errors
    if not isinstance(prefs, list):
        return [f"{where}: \"prefs\" must be a list"]
    seen_keys = set()
    seen_titles = set()
    for i, row in enumerate(prefs):
        at = f"{where}: prefs[{i}]"
        if not isinstance(row, dict):
            errors.append(f"{at}: must be an object")
            continue
        kind = row.get("kind")
        if kind not in PREF_KINDS:
            errors.append(f"{at}: kind {kind!r} must be one of {', '.join(PREF_KINDS)}")
            continue
        title = row.get("title")
        if not isinstance(title, str) or not title.strip():
            errors.append(f"{at}: needs a non-empty \"title\"")
            title = None
        key = row.get("key")
        if kind == "note":
            if "default" in row or "options" in row or "min" in row or "max" in row:
                errors.append(f"{at}: note rows only take \"title\"")
            continue
        if not isinstance(key, str) or not key:
            errors.append(f"{at}: {kind} rows need a non-empty \"key\"")
            continue
        if not PREF_KEY_RE.match(key):
            errors.append(f"{at}: key {key!r} should match {PREF_KEY_RE.pattern}")
        if key in seen_keys:
            errors.append(f"{at}: duplicate pref key {key!r}")
        seen_keys.add(key)
        if title is not None:
            if title in seen_titles:
                errors.append(f"{at}: duplicate pref title {title!r}")
            seen_titles.add(title)
        at = f"{where}: prefs[{key}]"
        default = row.get("default")
        if kind == "switch":
            if not isinstance(default, bool):
                errors.append(f"{at}: switch default must be true or false")
        elif kind == "slider":
            lo, hi, step = row.get("min"), row.get("max"), row.get("step")
            if not all(is_number(v) for v in (lo, hi, step, default)):
                errors.append(f"{at}: slider needs numeric min, max, step and default")
            else:
                if hi <= lo:
                    errors.append(f"{at}: slider max ({hi}) must be greater than min ({lo})")
                if step <= 0:
                    errors.append(f"{at}: slider step must be positive")
                if not (lo <= default <= hi):
                    errors.append(f"{at}: slider default {default} is outside [{lo}, {hi}]")
                # jinsb clamps the default, but a default off the step grid is almost always a typo.
                if step > 0 and abs(((default - lo) / step) - round((default - lo) / step)) > 1e-9:
                    errors.append(f"{at}: slider default {default} is not on the min/step grid")
        elif kind == "text":
            if not isinstance(default, str):
                errors.append(f"{at}: text default must be a string")
        elif kind == "choice":
            options = row.get("options")
            if not isinstance(options, list) or not options:
                errors.append(f"{at}: choice needs a non-empty \"options\" list")
            else:
                if any(not isinstance(o, str) or not o for o in options):
                    errors.append(f"{at}: choice options must be non-empty strings")
                if len(set(options)) != len(options):
                    errors.append(f"{at}: choice options must be unique")
                if default not in options:
                    errors.append(f"{at}: choice default {default!r} is not one of the options")
    return errors


# ---------------------------------------------------------------------------------------------
# Package body and repository build (mirrors make_source.py byte format)
# ---------------------------------------------------------------------------------------------


def prepare_package(pkg: dict, script_text: str, safe_mode: bool = False):
    """Apply the SAFE_MODE kill switch to a package copy and its script."""
    p = copy.deepcopy(pkg)
    script = script_text
    if safe_mode:
        prefs = []
        for row in p.get("prefs", []):
            row = dict(row)
            if row.get("kind") == "switch" and row.get("key") == "safe_mode":
                row["default"] = True
            if (
                row.get("kind") == "choice"
                and row.get("key") == "bridge_mode"
                and isinstance(row.get("options"), list)
                and "Off" in row["options"]
            ):
                row["default"] = "Off"
            prefs.append(row)
        p["prefs"] = prefs
        # Do not test for the marker text as a substring: tweak.js mentions it in a comment.
        if not script.startswith(SAFE_MODE_PREFIX):
            script = SAFE_MODE_PREFIX + script
    return p, script


def script_has_safe_mode_marker(script: str) -> bool:
    """True when the script has the packaging-time marker as a top-level statement."""
    return bool(re.search(r"(?m)^" + re.escape(SAFE_MODE_MARKER) + r"\s*$", script))


def package_body(pkg: dict, script_text: str, safe_mode: bool = False) -> dict:
    p, script = prepare_package(pkg, script_text, safe_mode)
    body = {k: p[k] for k in INDEX_FIELDS if k in p}
    body["prefs"] = p.get("prefs", [])
    body["script"] = script
    return body


def package_bytes(pkg: dict, script_text: str, safe_mode: bool = False) -> bytes:
    """Exact bytes jinsb's make_source.py would write for packages/<id>-<version>.json."""
    return json_text(package_body(pkg, script_text, safe_mode)).encode("utf-8")


def source_icon_rel(root: Path, src: dict):
    icon = src.get("icon", DEFAULT_SOURCE_ICON)
    if not isinstance(icon, str) or not icon or icon.startswith("/") or "\\" in icon or ".." in Path(icon).parts:
        raise RepoError(f"source.json: \"icon\" must be a relative path without '..': {icon!r}")
    return icon


def build_outputs(root: Path = ROOT, env=None):
    """Build every file of the hostable source/ folder in memory.

    Returns (outputs, index) where outputs maps posix-style relative paths to bytes and index is
    the parsed repo.json object.
    """
    root = Path(root)
    src_path = root / "source.json"
    if not src_path.is_file():
        raise RepoError("source.json is missing")
    src = load_json(src_path)
    if not isinstance(src, dict):
        raise RepoError("source.json must be a JSON object")
    name = src.get("name")
    if not isinstance(name, str) or not name.strip():
        raise RepoError("source.json needs a non-empty \"name\"")
    description = src.get("description", "")
    if not isinstance(description, str):
        raise RepoError("source.json \"description\" must be text")

    outputs = {}
    repo = {"name": name, "description": description, "packages": []}

    icon_rel = source_icon_rel(root, src)
    icon_path = root / icon_rel
    if icon_path.is_file():
        icon_data = icon_path.read_bytes()
        if len(icon_data) > MAX_ICON_BYTES:
            raise RepoError(f"source icon {icon_rel} is larger than {MAX_ICON_BYTES} bytes")
        outputs["icon.png"] = icon_data
        repo["icon"] = "icon.png"

    seen_ids = set()
    for tdir in tweak_dirs(root):
        try:
            pkg = load_json(tdir / "package.json")
        except Exception as exc:  # noqa: BLE001 - report any parse failure uniformly
            raise RepoError(f"tweaks/{tdir.name}/package.json: {exc}") from exc
        if not isinstance(pkg, dict):
            raise RepoError(f"tweaks/{tdir.name}/package.json must be a JSON object")
        for k in ("id", "name", "version"):
            if not isinstance(pkg.get(k), str) or not pkg[k]:
                raise RepoError(f"tweaks/{tdir.name}/package.json needs \"{k}\" (text)")
        if not ID_RE.match(pkg["id"]):
            raise RepoError(f"tweaks/{tdir.name}: id {pkg['id']!r} is not accepted by jinsb")
        if pkg["id"] in seen_ids:
            raise RepoError(f"tweaks/{tdir.name}: duplicate id {pkg['id']!r}")
        seen_ids.add(pkg["id"])
        script_path = tdir / "tweak.js"
        if not script_path.is_file():
            raise RepoError(f"tweaks/{tdir.name}: tweak.js is missing")
        script_text = script_path.read_text(encoding="utf-8")
        safe = safe_mode_requested(tdir, env)
        data = package_bytes(pkg, script_text, safe)
        if len(data) > MAX_PACKAGE_BYTES:
            raise RepoError(
                f"tweaks/{tdir.name}: built package is {len(data)} bytes, over jinsb's "
                f"{MAX_PACKAGE_BYTES}-byte package limit"
            )
        rel = f"packages/{pkg['id']}-{pkg['version']}.json"
        outputs[rel] = data
        entry = {k: pkg[k] for k in INDEX_FIELDS if k in pkg}
        entry["file"] = rel
        entry["sha256"] = sha256_bytes(data)
        icon_path = tdir / DEFAULT_TWEAK_ICON
        if icon_path.is_file():
            icon_data = icon_path.read_bytes()
            if len(icon_data) > MAX_ICON_BYTES:
                raise RepoError(f"tweaks/{tdir.name}/icon.png is larger than {MAX_ICON_BYTES} bytes")
            outputs[f"icons/{pkg['id']}.png"] = icon_data
            entry["icon"] = f"icons/{pkg['id']}.png"
        repo["packages"].append(entry)

    index_bytes = json_text(repo).encode("utf-8")
    if len(index_bytes) > MAX_INDEX_BYTES:
        raise RepoError(f"repo.json would be {len(index_bytes)} bytes, over jinsb's limit")
    outputs["repo.json"] = index_bytes
    outputs[".nojekyll"] = b""
    return outputs, repo


def read_checksums(tweak_dir: Path):
    """Parse checksums.txt -> (ordered dict name -> hash, list of errors)."""
    path = Path(tweak_dir) / "checksums.txt"
    entries = {}
    errors = []
    if not path.is_file():
        return entries, ["checksums.txt is missing"]
    text = path.read_text(encoding="utf-8")
    for lineno, raw in enumerate(text.splitlines(), 1):
        if not raw.strip():
            continue
        m = re.fullmatch(r"([0-9a-f]{64})  (\S+)", raw)
        if not m:
            errors.append(f"checksums.txt:{lineno}: expected '<64 hex>  <file>', got {raw!r}")
            continue
        digest, fname = m.group(1), m.group(2)
        if fname in entries:
            errors.append(f"checksums.txt:{lineno}: duplicate entry for {fname}")
        entries[fname] = digest
    return entries, errors


def checksum_text(tweak_dir: Path) -> str:
    tweak_dir = Path(tweak_dir)
    lines = [f"{sha256_file(tweak_dir / name)}  {name}" for name in CHECKSUM_FILES]
    return "\n".join(lines) + "\n"


def write_checksums(tweak_dir: Path) -> bool:
    """Rewrite checksums.txt. Returns True when the file changed."""
    tweak_dir = Path(tweak_dir)
    text = checksum_text(tweak_dir)
    path = tweak_dir / "checksums.txt"
    old = path.read_text(encoding="utf-8") if path.is_file() else None
    if old == text:
        return False
    path.write_text(text, encoding="utf-8", newline="\n")
    return True
