"""Repository tooling tests (stdlib unittest only; no third-party packages).

Run from the repository root:
    python -m unittest discover -s tests -p "test_*.py" -v
"""

from __future__ import annotations

import io
import json
import os
import shutil
import sys
import tarfile
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import bump_version  # noqa: E402
import checksums  # noqa: E402
import common  # noqa: E402
import package as pkgtool  # noqa: E402
import release_notes  # noqa: E402
import validate  # noqa: E402
import verify_archives  # noqa: E402


@contextmanager
def clean_env():
    """Make sure X0_SAFE_MODE from the developer's shell cannot leak into a test."""
    env = {k: v for k, v in os.environ.items() if k != common.SAFE_MODE_ENV}
    with mock.patch.dict(os.environ, env, clear=True):
        yield


class RepoFixture(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="x0repo-test-")
        self.root = Path(self._tmp.name)
        shutil.copy2(ROOT / "source.json", self.root / "source.json")
        shutil.copytree(ROOT / "assets", self.root / "assets")
        shutil.copytree(ROOT / "tweaks", self.root / "tweaks")
        # Never let a developer's real marker files or env leak into a fixture.
        for marker in self.root.glob("tweaks/*/SAFE_MODE"):
            marker.unlink()

    def tearDown(self):
        self._tmp.cleanup()

    def tw(self, name="gesturesxxvii") -> Path:
        return self.root / "tweaks" / name

    def build(self, dist=True):
        with clean_env():
            return pkgtool.build(self.root, dist=dist, verbose=False)

    def validate(self, check_built=True, tag=None):
        with clean_env():
            return validate.validate_repo(self.root, check_built=check_built, tag=tag, node=None)

    def verify(self):
        with clean_env():
            return verify_archives.verify(self.root)


class CleanRepoTest(RepoFixture):
    def test_inputs_and_built_source_validate(self):
        # The committed repository itself, including the committed source/ folder.
        with clean_env():
            errors, _warnings, meta = validate.validate_repo(ROOT, check_built=True, node=None)
        self.assertEqual(errors, [])
        self.assertEqual(len(meta["tweaks"]), 1)
        self.assertEqual(meta["tweaks"][0]["pkg"]["id"], "com.x0.gesturesxxvii")
        self.assertEqual(meta["tweaks"][0]["pkg"]["version"], "0.1.0-alpha")
        # Inputs alone validate in a clean fixture too.
        self.assertEqual(self.validate(check_built=False)[0], [])

    def test_committed_source_matches_fresh_build(self):
        with clean_env():
            outputs, repo = common.build_outputs(ROOT)
            self.assertEqual(pkgtool.source_drift(ROOT, outputs), [])
        self.assertEqual(repo["name"], "x0 repo")
        self.assertEqual(repo["icon"], "icon.png")
        self.assertEqual(len(repo["packages"]), 1)

    def test_fixture_builds_and_verifies(self):
        self.build()
        errors, notes = self.verify()
        self.assertEqual(errors, [])
        self.assertEqual(len(notes), 1)
        self.assertIn("gesturesxxvii-0.1.0-alpha.tar.gz", notes[0])
        self.assertIn("safe_mode=false", notes[0])
        self.assertEqual(self.validate()[0], [])

    def test_build_is_deterministic(self):
        o1, r1 = common.build_outputs(self.root, env={})
        o2, r2 = common.build_outputs(self.root, env={})
        self.assertEqual(o1, o2)
        self.assertEqual(r1, r2)
        a1, m1 = pkgtool.expected_dist(self.root)
        a2, m2 = pkgtool.expected_dist(self.root)
        self.assertEqual(a1, a2)
        self.assertEqual(m1, m2)

    def test_repo_json_matches_jinsb_make_source_rules(self):
        outputs, repo = common.build_outputs(ROOT, env={})
        idx = json.loads(outputs["repo.json"].decode("utf-8"))
        self.assertEqual(idx, repo)
        self.assertEqual(set(idx), {"name", "description", "packages", "icon"})
        entry = idx["packages"][0]
        self.assertEqual(
            set(entry),
            {"id", "name", "version", "author", "description", "section", "file", "sha256", "icon"},
        )
        self.assertNotIn("only", entry)
        rel = entry["file"]
        self.assertEqual(rel, "packages/com.x0.gesturesxxvii-0.1.0-alpha.json")
        data = outputs[rel]
        self.assertEqual(entry["sha256"], common.sha256_bytes(data))
        self.assertLessEqual(len(data), common.MAX_PACKAGE_BYTES)
        # make_source.py writes package files with json.dumps(..., ensure_ascii=False, indent=1).
        body = json.loads(data.decode("utf-8"))
        self.assertEqual(data, json.dumps(body, ensure_ascii=False, indent=1).encode("utf-8"))
        self.assertEqual(
            list(body),
            ["id", "name", "version", "author", "description", "section", "prefs", "script"],
        )
        self.assertEqual(body["id"], entry["id"])
        self.assertEqual(body["version"], entry["version"])
        self.assertEqual(body["script"], (self.tw() / "tweak.js").read_text(encoding="utf-8"))
        self.assertEqual(outputs["icons/com.x0.gesturesxxvii.png"], (self.tw() / "icon.png").read_bytes())
        self.assertEqual(outputs["icon.png"], (ROOT / "assets" / "source-icon.png").read_bytes())
        self.assertEqual(outputs[".nojekyll"], b"")

    def test_prefs_schema_is_well_formed(self):
        pkg = common.load_json(self.tw() / "package.json")
        self.assertEqual(common.validate_prefs(pkg["prefs"], "test"), [])
        by_key = {r["key"]: r for r in pkg["prefs"] if r["kind"] != "note"}
        self.assertEqual(by_key["safe_mode"]["default"], False)
        self.assertEqual(by_key["bridge_mode"]["default"], "All apps except exclusions")
        self.assertEqual(by_key["bridge_mode"]["options"], [
            "All apps except exclusions", "Allow list only", "Observe only", "Off",
        ])
        # Defaults used by tweak.js fallbacks and README must match package.json.
        self.assertEqual(by_key["edge_width"]["default"], 16)
        self.assertEqual(by_key["gesture_action"]["default"], "Smart back")
        self.assertEqual(by_key["trigger_distance"]["default"], 72)
        self.assertEqual(by_key["fling_velocity"]["default"], 800)
        self.assertIn("com.apple.Preferences", by_key["bridge_deny"]["default"])
        # jinsb drops any row it cannot parse; every row must have a title.
        self.assertTrue(all(isinstance(r.get("title"), str) and r["title"] for r in pkg["prefs"]))

    def test_checksums_are_current(self):
        self.assertEqual(checksums.check_tweak(self.tw()), [])
        entries, _ = common.read_checksums(self.tw())
        self.assertEqual(list(entries), list(common.CHECKSUM_FILES))
        self.assertEqual((self.tw() / "checksums.txt").read_text(encoding="utf-8"), common.checksum_text(self.tw()))

    def test_archive_layout_and_metadata(self):
        self.build()
        dist = self.root / "dist"
        arc = dist / "gesturesxxvii-0.1.0-alpha.tar.gz"
        self.assertTrue(arc.is_file())
        with tarfile.open(arc, "r:gz") as tar:
            members = tar.getmembers()
            names = [m.name for m in members]
            self.assertEqual(names, sorted(names))
            self.assertEqual(
                names,
                [
                    "gesturesxxvii-0.1.0-alpha/CHANGELOG.md",
                    "gesturesxxvii-0.1.0-alpha/README.md",
                    "gesturesxxvii-0.1.0-alpha/SAFE_MODE.md",
                    "gesturesxxvii-0.1.0-alpha/checksums.txt",
                    "gesturesxxvii-0.1.0-alpha/icon.png",
                    "gesturesxxvii-0.1.0-alpha/jinsb-package.json",
                    "gesturesxxvii-0.1.0-alpha/package.json",
                    "gesturesxxvii-0.1.0-alpha/tweak.js",
                ],
            )
            for m in members:
                self.assertTrue(m.isfile())
                self.assertEqual(m.mtime, 0)
                self.assertEqual((m.uid, m.gid), (0, 0))
                self.assertEqual(m.mode, 0o644)
            built = tar.extractfile("gesturesxxvii-0.1.0-alpha/jinsb-package.json").read()
        outputs, repo = common.build_outputs(self.root, env={})
        self.assertEqual(built, outputs[repo["packages"][0]["file"]])
        # SHA256SUMS covers the archive and manifest.json, but not itself.
        sums = (dist / "SHA256SUMS").read_text(encoding="utf-8").splitlines()
        names = [line.split("  ", 1)[1] for line in sums]
        self.assertEqual(names, ["gesturesxxvii-0.1.0-alpha.tar.gz", "manifest.json"])
        for line in sums:
            digest, name = line.split("  ", 1)
            self.assertEqual(digest, common.sha256_file(dist / name))
        manifest = common.load_json(dist / "manifest.json")
        self.assertEqual(manifest["schema"], 1)
        self.assertEqual(manifest["name"], "x0 repo")
        self.assertEqual(manifest["tweaks"][0]["safe_mode"], False)

    def test_release_notes_include_version_and_hashes(self):
        self.build()
        text = release_notes.build_notes(self.root, "v0.1.0-alpha")
        self.assertIn("# gesturesxxvii v0.1.0-alpha", text)
        self.assertIn("`com.x0.gesturesxxvii`", text)
        self.assertIn("First public alpha", text)
        manifest = common.load_json(self.root / "dist" / "manifest.json")
        self.assertIn(manifest["tweaks"][0]["archive"]["sha256"], text)
        self.assertIn(manifest["tweaks"][0]["package"]["sha256"], text)
        self.assertIn("docs/rollback.md", text)


class SafeModeTest(RepoFixture):
    def test_marker_file_forces_safe_mode_build(self):
        normal, _ = common.build_outputs(self.root, env={})
        rel = "packages/com.x0.gesturesxxvii-0.1.0-alpha.json"
        normal_body = json.loads(normal[rel].decode("utf-8"))
        self.assertEqual(normal_body["script"], (self.tw() / "tweak.js").read_text(encoding="utf-8"))
        self.assertFalse(common.script_has_safe_mode_marker(normal_body["script"]))

        (self.tw() / "SAFE_MODE").write_text("", encoding="utf-8")
        outputs, repo = common.build_outputs(self.root, env={})
        self.assertNotEqual(normal[rel], outputs[rel])
        self.assertEqual(repo["packages"][0]["sha256"], common.sha256_bytes(outputs[rel]))
        body = json.loads(outputs[rel].decode("utf-8"))
        script = body["script"]
        self.assertTrue(script.startswith(common.SAFE_MODE_PREFIX))
        self.assertTrue(common.script_has_safe_mode_marker(script))
        self.assertEqual(script[len(common.SAFE_MODE_PREFIX):], (self.tw() / "tweak.js").read_text(encoding="utf-8"))
        prefs = {r["key"]: r for r in body["prefs"] if r["kind"] != "note"}
        self.assertIs(prefs["safe_mode"]["default"], True)
        self.assertEqual(prefs["bridge_mode"]["default"], "Off")
        # Everything else is untouched.
        normal_prefs = {r["key"]: r for r in normal_body["prefs"] if r["kind"] != "note"}
        for key in normal_prefs:
            if key not in ("safe_mode", "bridge_mode"):
                self.assertEqual(prefs[key], normal_prefs[key], key)

        self.build()
        errors, notes = self.verify()
        self.assertEqual(errors, [])
        self.assertIn("safe_mode=true", notes[0])
        manifest = common.load_json(self.root / "dist" / "manifest.json")
        self.assertTrue(manifest["tweaks"][0]["safe_mode"])
        # The marker lives inside jinsb-package.json, not in a separate archive member.
        self.assertNotIn("SAFE_MODE", manifest["tweaks"][0]["files"])
        self.assertIn("jinsb-package.json", manifest["tweaks"][0]["files"])
        self.assertEqual(self.validate()[0], [])

    def test_ci_safe_mode_check(self):
        import ci_check_safe_mode

        with clean_env():
            self.build(dist=False)
        # Without the marker the built tree is a normal build, so the check must complain.
        errors = ci_check_safe_mode.check(self.root)
        self.assertTrue(any("does not start with the kill-switch prefix" in e for e in errors), errors)
        self.assertTrue(any("must default safe_mode to true" in e for e in errors), errors)
        (self.tw() / "SAFE_MODE").write_text("", encoding="utf-8")
        with clean_env():
            self.build(dist=False)
            self.assertEqual(ci_check_safe_mode.check(self.root), [])
        # A package file edited after packaging is caught by the index sha256 check.
        pkg_file = self.root / "source" / "packages" / "com.x0.gesturesxxvii-0.1.0-alpha.json"
        pkg_file.write_bytes(pkg_file.read_bytes() + b"\n")
        errors = ci_check_safe_mode.check(self.root)
        self.assertTrue(any("does not match" in e for e in errors), errors)

    def test_env_var_also_forces_safe_mode(self):
        normal, _ = common.build_outputs(self.root, env={})
        forced, _ = common.build_outputs(self.root, env={common.SAFE_MODE_ENV: "1"})
        self.assertNotEqual(normal["packages/com.x0.gesturesxxvii-0.1.0-alpha.json"],
                            forced["packages/com.x0.gesturesxxvii-0.1.0-alpha.json"])
        off, _ = common.build_outputs(self.root, env={common.SAFE_MODE_ENV: "0"})
        self.assertEqual(normal, off)


class TamperDetectionTest(RepoFixture):
    def setUp(self):
        super().setUp()
        self.build()
        self.outputs, self.repo = common.build_outputs(self.root, env={})
        self.rel = self.repo["packages"][0]["file"]

    def test_tampered_package_file_is_detected(self):
        p = self.root / "source" / self.rel
        data = p.read_bytes()
        p.write_bytes(data.replace(b"safe_mode", b"safe_modE", 1))
        errors = validate.validate_built_source(self.root)
        self.assertTrue(any("sha256 does not match" in e for e in errors), errors)
        errors2, _ = self.verify()
        self.assertTrue(any("built source/ is not valid" in e and "sha256 does not match" in e for e in errors2), errors2)
        # The checksum-independent check catches it too.
        self.assertTrue(any("out of date" in d for d in validate.validate_sync(self.root)))

    def test_index_with_bad_sha_and_path_is_detected(self):
        idx_path = self.root / "source" / "repo.json"
        idx = common.load_json(idx_path)
        idx["packages"][0]["sha256"] = "0" * 64
        idx["packages"][0]["file"] = "../escape.json"
        idx_path.write_text(common.json_text(idx), encoding="utf-8")
        errors = validate.validate_built_source(self.root)
        self.assertTrue(any('"file" must be a relative path' in e for e in errors), errors)
        self.assertTrue(any("stale" in e or "out of date" in e for e in validate.validate_sync(self.root)))

    def test_missing_and_stale_source_files_are_detected(self):
        p = self.root / "source" / "icons" / "com.x0.gesturesxxvii.png"
        p.unlink()
        (self.root / "source" / "extra.txt").write_text("stale", encoding="utf-8")
        drift = validate.validate_sync(self.root)
        self.assertTrue(any("icons/com.x0.gesturesxxvii.png is missing" in d for d in drift), drift)
        self.assertTrue(any("extra.txt is stale" in d for d in drift), drift)

    def test_changed_tweak_without_rebuild_is_detected(self):
        js = self.tw() / "tweak.js"
        js.write_text(js.read_text(encoding="utf-8") + "\n// edited without rebuilding\n", encoding="utf-8")
        errors, _, _ = self.validate()
        self.assertTrue(any("checksums.txt" in e for e in errors), errors)
        self.assertTrue(any("source/packages/com.x0.gesturesxxvii-0.1.0-alpha.json is out of date" in e for e in errors), errors)
        self.assertTrue(any("source/repo.json is out of date" in e for e in errors), errors)

    def test_verify_detects_stale_and_extra_dist_files(self):
        (self.root / "dist" / "extra.tar.gz").write_bytes(b"not an archive")
        arc = self.root / "dist" / "gesturesxxvii-0.1.0-alpha.tar.gz"
        data = bytearray(arc.read_bytes())
        data[-1] ^= 0xFF
        arc.write_bytes(bytes(data))
        errors, _ = self.verify()
        self.assertTrue(any("extra.tar.gz is unexpected" in e for e in errors), errors)
        self.assertTrue(any("differs from a fresh build" in e for e in errors), errors)
        # RELEASE_NOTES.md is the one allowed extra file in dist/.
        (self.root / "dist" / "extra.tar.gz").unlink()
        self.build()
        (self.root / "dist" / "RELEASE_NOTES.md").write_text("notes", encoding="utf-8")
        self.assertEqual(self.verify()[0], [])

    def test_unsafe_archive_member_is_rejected(self):
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w:gz") as tar:
            info = tarfile.TarInfo("../evil.txt")
            info.size = 3
            tar.addfile(info, io.BytesIO(b"bad"))
        tar = tarfile.open(fileobj=io.BytesIO(buf.getvalue()), mode="r:gz")
        files, errors = verify_archives._safe_member_names(tar)
        self.assertEqual(files, {})
        self.assertTrue(any("unsafe path" in e for e in errors), errors)

    def test_package_check_mode(self):
        with clean_env():
            pkgtool.build(self.root, check_only=True, verbose=False)  # no exception
            (self.root / "source" / "repo.json").write_bytes(b"{}")
            with self.assertRaises(common.RepoError):
                pkgtool.build(self.root, check_only=True, verbose=False)


class ChecksumsTest(RepoFixture):
    def test_checksums_detect_modification_and_update(self):
        self.assertEqual(checksums.check_tweak(self.tw()), [])
        readme = self.tw() / "README.md"
        readme.write_text(readme.read_text(encoding="utf-8") + "\nedited\n", encoding="utf-8")
        errors = checksums.check_tweak(self.tw())
        self.assertTrue(any("README.md" in e for e in errors), errors)
        self.assertTrue(common.write_checksums(self.tw()))
        self.assertFalse(common.write_checksums(self.tw()))
        self.assertEqual(checksums.check_tweak(self.tw()), [])

    def test_checksums_reject_extra_or_missing_entries(self):
        path = self.tw() / "checksums.txt"
        lines = [l for l in path.read_text(encoding="utf-8").splitlines() if not l.endswith("  README.md")]
        path.write_text("\n".join(lines + ["0" * 64 + "  extra.txt"]) + "\n", encoding="utf-8")
        errors = checksums.check_tweak(self.tw())
        self.assertTrue(any("no entry for README.md" in e for e in errors), errors)
        self.assertTrue(any("unexpected file extra.txt" in e for e in errors), errors)


class ValidationRulesTest(RepoFixture):
    def _pkg(self):
        return common.load_json(self.tw() / "package.json")

    def _write_pkg(self, pkg):
        (self.tw() / "package.json").write_text(common.json_text(pkg) + "\n", encoding="utf-8")

    def test_bad_versions_ids_and_prefs_are_rejected(self):
        pkg = self._pkg()
        pkg["version"] = "one point oh"
        pkg["id"] = "bad id!"
        pkg["prefs"].append({"key": "edge_width", "title": "dup", "kind": "slider", "default": 999, "min": 8, "max": 40, "step": 2})
        pkg["prefs"].append({"key": "empty_choice", "title": "x", "kind": "choice", "default": "A", "options": []})
        pkg["prefs"].append({"kind": "mystery", "key": "m", "title": "m"})
        self._write_pkg(pkg)
        errors, _, _ = self.validate(check_built=False)
        joined = "\n".join(errors)
        self.assertIn("version 'one point oh'", joined)
        self.assertIn("id 'bad id!'", joined)
        self.assertIn("duplicate pref key 'edge_width'", joined)
        self.assertIn("outside [8, 40]", joined)
        self.assertIn("non-empty \"options\"", joined)
        self.assertIn("kind 'mystery'", joined)

    def test_bad_js_and_icon_are_rejected(self):
        (self.tw() / "tweak.js").write_text("import x from 'y';\nexport const z = 1;\nconst a = require('fs');\n", encoding="utf-8")
        (self.tw() / "icon.png").write_bytes(b"not a png")
        errors, _, _ = self.validate(check_built=False)
        joined = "\n".join(errors)
        self.assertIn("import/export", joined)
        self.assertIn("require()", joined)
        self.assertIn("VERSION", joined)
        self.assertIn("not a valid PNG", joined)

    def test_missing_changelog_section_and_safe_doc_are_rejected(self):
        cl = self.tw() / "CHANGELOG.md"
        cl.write_text("# Changelog\n\n## 0.0.1 - 2026-01-01\n\nold\n", encoding="utf-8")
        (self.tw() / "SAFE_MODE.md").unlink()
        common.write_checksums(self.tw())
        errors, _, _ = self.validate(check_built=False)
        joined = "\n".join(errors)
        self.assertIn("no '## 0.1.0-alpha' section", joined)
        self.assertIn("SAFE_MODE.md is missing or empty", joined)

    def test_tag_must_match_a_version(self):
        self.assertEqual(validate.validate_tag(self.root, "v0.1.0-alpha"), [])
        self.assertEqual(validate.validate_tag(self.root, "0.1.0-alpha"), [])
        errors = validate.validate_tag(self.root, "v0.2.0")
        self.assertTrue(any("no tweak has version '0.2.0'" in e for e in errors), errors)
        self.assertTrue(validate.validate_tag(self.root, "vnext"))

    def test_duplicate_ids_across_tweaks_are_rejected(self):
        other = self.root / "tweaks" / "clone"
        shutil.copytree(self.tw(), other)
        errors, _, _ = self.validate(check_built=False)
        self.assertTrue(any("id 'com.x0.gesturesxxvii' is already used by tweaks/" in e for e in errors), errors)
        self.assertTrue(any("directory name and package \"name\"" in e for e in errors), errors)


class BumpVersionTest(RepoFixture):
    def test_bump_updates_everything_and_rebuilds(self):
        with clean_env():
            result = bump_version.bump(self.root, "gesturesxxvii", "0.1.1-alpha", date="2027-01-02")
        self.assertEqual((result["old"], result["new"]), ("0.1.0-alpha", "0.1.1-alpha"))
        self.assertTrue(result["built"])
        pkg = common.load_json(self.tw() / "package.json")
        self.assertEqual(pkg["version"], "0.1.1-alpha")
        js = (self.tw() / "tweak.js").read_text(encoding="utf-8")
        self.assertIn('// gesturesxxvii v0.1.1-alpha', js)
        self.assertIn('var VERSION = "0.1.1-alpha";', js)
        self.assertNotIn('var VERSION = "0.1.0-alpha";', js)
        self.assertNotIn("0.1.0-alpha", js.splitlines()[0])
        cl = (self.tw() / "CHANGELOG.md").read_text(encoding="utf-8")
        self.assertTrue(cl.index("## 0.1.1-alpha - 2027-01-02") < cl.index("## 0.1.0-alpha - 2026-12-30"))
        self.assertIn("- TODO: describe the changes in this release.", cl)
        self.assertEqual(checksums.check_tweak(self.tw()), [])

        new_rel = "packages/com.x0.gesturesxxvii-0.1.1-alpha.json"
        old_rel = "packages/com.x0.gesturesxxvii-0.1.0-alpha.json"
        self.assertTrue((self.root / "source" / new_rel).is_file())
        self.assertFalse((self.root / "source" / old_rel).exists())
        self.assertTrue((self.root / "dist" / "gesturesxxvii-0.1.1-alpha.tar.gz").is_file())
        self.assertFalse((self.root / "dist" / "gesturesxxvii-0.1.0-alpha.tar.gz").exists())
        errors, _, _ = self.validate()
        self.assertEqual(errors, [])
        self.assertEqual(self.validate(tag="v0.1.1-alpha")[0], [])
        self.assertTrue(self.validate(tag="v0.1.0-alpha")[0])
        self.assertEqual(self.verify()[0], [])

    def test_bump_no_build_leaves_source_stale_until_packaged(self):
        with clean_env():
            result = bump_version.bump(self.root, "gesturesxxvii", "0.2.0", date="2027-02-03", no_build=True)
        self.assertFalse(result["built"])
        self.assertTrue(self.validate(check_built=True)[0])  # source/ still has the old version
        self.assertEqual(self.validate(check_built=False)[0], [])
        self.build()
        self.assertEqual(self.validate()[0], [])

    def test_bump_rejects_bad_inputs_without_touching_files(self):
        before = {p.name: p.read_bytes() for p in self.tw().iterdir() if p.is_file()}
        for bad in ("0.1.0-alpha", "v1.0", "1.0 beta", ""):
            with self.assertRaises(bump_version.BumpError):
                bump_version.bump(self.root, "gesturesxxvii", bad, date="2027-01-01", no_build=True)
        with self.assertRaises(bump_version.BumpError):
            bump_version.bump(self.root, "no-such-tweak", "1.0.0", no_build=True)
        after = {p.name: p.read_bytes() for p in self.tw().iterdir() if p.is_file()}
        self.assertEqual(before, after)

    def test_bump_twice_keeps_existing_changelog_section(self):
        with clean_env():
            bump_version.bump(self.root, "gesturesxxvii", "0.1.1-alpha", date="2027-01-02", no_build=True)
        cl_path = self.tw() / "CHANGELOG.md"
        cl = cl_path.read_text(encoding="utf-8").replace(
            "- TODO: describe the changes in this release.", "- Real note."
        )
        cl_path.write_text(cl, encoding="utf-8")
        common.write_checksums(self.tw())
        with clean_env():
            result = bump_version.bump(self.root, "gesturesxxvii", "0.1.2-alpha", date="2027-01-03", no_build=True)
        cl2 = cl_path.read_text(encoding="utf-8")
        self.assertEqual(cl2.count("## 0.1.1-alpha - 2027-01-02"), 1)
        self.assertIn("- Real note.", cl2)
        self.assertEqual(cl2.count("## 0.1.2-alpha - 2027-01-03"), 1)
        self.assertEqual(result["changelog"], "stub inserted (edit the TODO bullet before tagging)")


if __name__ == "__main__":
    unittest.main()
