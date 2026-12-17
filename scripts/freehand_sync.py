#!/usr/bin/env python3
"""Keep the Freehand vendor snapshot and its small local patch series reviewable."""
from __future__ import annotations

import argparse
import difflib
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / "freehand"
LOCK = ROOT / "freehand-upstream.lock.json"
PATCH_DIR = ROOT / "patches" / "freehand"
# The local changes, as a series of patches over the pinned upstream base: each is reviewed on its own.
PATCH_SERIES = (
    ("0001-optional-tool-plugins.patch", (
        "src/freehand/runtime/agent.py",
        "src/freehand/runtime/plugins.py",
        "tests/test_plugins.py",
        "docs/plugins.md",
        "examples/plugins/greeting/plugin.json",
        "examples/plugins/greeting/plugin.py",
    )),
    ("0002-mobile-ui-adaptation.patch", (
        "src/freehand/web/index.html",
        "src/freehand/web/app.css",
        "src/freehand/web/app.js",
        "src/freehand/web/workbench.css",
        "src/freehand/web/panels.css",
        "tests/test_web_mobile.py",
    )),
)
COMMIT_RE = re.compile(r"^[0-9a-f]{40}$")


def read_lock() -> dict:
    data = json.loads(LOCK.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not COMMIT_RE.fullmatch(str(data.get("commit", ""))):
        raise ValueError(f"invalid upstream lock file: {LOCK}")
    return data


def fetch_archive(commit: str) -> tuple[bytes, str]:
    if not COMMIT_RE.fullmatch(commit):
        raise ValueError("upstream commit must be a full 40-character hexadecimal SHA")
    url = f"https://codeload.github.com/microsoft/FreeHand/tar.gz/{commit}"
    request = urllib.request.Request(url, headers={"User-Agent": "Telos-Freehand-sync/1"})
    with urllib.request.urlopen(request, timeout=90) as response:
        data = response.read(100 * 1024 * 1024 + 1)
    if len(data) > 100 * 1024 * 1024:
        raise ValueError("upstream archive exceeds the 100 MB safety limit")
    return data, hashlib.sha256(data).hexdigest()


def unpack(data: bytes, destination: Path) -> None:
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(prefix="freehand-upstream-", suffix=".tar.gz", delete=False) as handle:
        handle.write(data)
        archive = Path(handle.name)
    try:
        with tarfile.open(archive, "r:gz") as tar:
            members = tar.getmembers()
            if not members:
                raise ValueError("upstream archive is empty")
            roots = {PurePosixPath(member.name).parts[0] for member in members if PurePosixPath(member.name).parts}
            if len(roots) != 1:
                raise ValueError("upstream archive must contain exactly one root directory")
            for member in members:
                name = PurePosixPath(member.name)
                if name.is_absolute() or ".." in name.parts or "\\" in member.name:
                    raise ValueError(f"unsafe path in upstream archive: {member.name!r}")
                if not (member.isdir() or member.isfile()):
                    raise ValueError(f"unsupported link or special file in archive: {member.name!r}")
                rel = name.parts[1:]
                if not rel or rel[0] == ".github":
                    continue
                target = destination.joinpath(*rel)
                if destination.resolve() not in target.resolve().parents and target.resolve() != destination.resolve():
                    raise ValueError(f"archive path escapes staging directory: {member.name!r}")
                if member.isdir():
                    target.mkdir(parents=True, exist_ok=True)
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                source = tar.extractfile(member)
                if source is None:
                    raise ValueError(f"could not read archive member: {member.name!r}")
                with source, target.open("xb") as out:
                    shutil.copyfileobj(source, out)
    finally:
        archive.unlink(missing_ok=True)


def patch_text(base: Path, paths: tuple[str, ...]) -> str:
    chunks: list[str] = []
    for rel in paths:
        old, new = base / rel, VENDOR / rel
        if not new.is_file():
            raise FileNotFoundError(f"extension file is missing: {new}")
        before = old.read_text(encoding="utf-8").splitlines(keepends=True) if old.is_file() else []
        after = new.read_text(encoding="utf-8").splitlines(keepends=True)
        if before == after:
            continue
        chunks.extend(difflib.unified_diff(before, after, fromfile=("a/" + rel if old.exists() else "/dev/null"),
                                           tofile="b/" + rel, lineterm="\n"))
    return "".join(chunks)


def make_patch() -> None:
    lock = read_lock()
    data, digest = fetch_archive(lock["commit"])
    expected = lock.get("archive_sha256")
    if expected and digest != expected:
        raise ValueError(f"pinned archive checksum mismatch: expected {expected}, got {digest}")
    with tempfile.TemporaryDirectory(prefix="telos-freehand-base-") as temp:
        base = Path(temp) / "upstream"
        unpack(data, base)
        PATCH_DIR.mkdir(parents=True, exist_ok=True)
        for name, paths in PATCH_SERIES:
            text = patch_text(base, paths)
            if not text:
                raise ValueError(f"the patch would be empty: {name}")
            (PATCH_DIR / name).write_text(text, encoding="utf-8")
            print(f"Wrote patches/freehand/{name} ({len(text.splitlines())} lines, base {lock['commit']}).")


def prepare(commit: str, *, check: bool = False) -> None:
    data, digest = fetch_archive(commit)
    if check:
        lock = read_lock()
        if commit != lock["commit"] or digest != lock.get("archive_sha256"):
            raise ValueError("pinned Freehand archive does not match freehand-upstream.lock.json")
        with tempfile.TemporaryDirectory(prefix="telos-freehand-check-") as temp:
            stage = Path(temp) / "upstream"
            unpack(data, stage)
            apply_patches(stage)
            for _, paths in PATCH_SERIES:
                for rel in paths:
                    staged, local = stage / rel, VENDOR / rel
                    if not staged.is_file() or staged.read_bytes() != local.read_bytes():
                        raise ValueError(f"local extension does not match its patch: {rel}")
        print(f"PASS: pinned upstream {commit}, archive SHA-256 {digest}, patches apply and match local files.")
        return
    stage = Path(tempfile.mkdtemp(prefix=f"telos-freehand-{commit[:12]}-")) / "freehand"
    unpack(data, stage)
    apply_patches(stage)
    print(json.dumps({"commit": commit, "archive_sha256": digest, "staged_path": str(stage),
                      "patches": [str((PATCH_DIR / name).relative_to(ROOT)) for name, _ in PATCH_SERIES],
                      "github_workflows": "excluded"}, indent=2))


def apply_patches(stage: Path) -> None:
    for name, _ in PATCH_SERIES:
        apply_patch(stage, PATCH_DIR / name)


def apply_patch(stage: Path, patch: Path) -> None:
    if not patch.is_file():
        raise FileNotFoundError(f"patch file is missing: {patch}; run --refresh-patch")
    result = subprocess.run(["patch", "-p1", "--batch", "--forward", "-i", str(patch)], cwd=stage,
                            check=False, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if result.returncode:
        raise RuntimeError(f"Freehand patch did not apply cleanly ({patch.name}):\n" + result.stdout)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--refresh-patch", action="store_true", help="regenerate the local patch from the pinned base")
    group.add_argument("--check", action="store_true", help="verify the pinned base, patch, and working tree")
    group.add_argument("--prepare", metavar="COMMIT", help="stage an upstream commit and reapply local patches")
    args = parser.parse_args()
    try:
        if args.refresh_patch:
            make_patch()
        else:
            commit = read_lock()["commit"] if args.check else args.prepare
            prepare(commit, check=args.check)
    except (OSError, ValueError, RuntimeError, tarfile.TarError) as exc:
        print(f"Freehand sync failed: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
