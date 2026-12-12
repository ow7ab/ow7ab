#!/usr/bin/env python3
"""Automatic standard Semantic Versioning manager for PMP PAINTS ERP.

Rules:
- Format: vMAJOR.MINOR.PATCH (three-part Semantic Versioning)
- Regular update (bump=patch) increments PATCH by 1 with NO reset at 10
  (e.g. v0.0.1 -> v0.0.2, v0.0.9 -> v0.0.10, v0.0.10 -> v0.0.11, v0.0.99 -> v0.0.100).
- Explicit bump=minor increments MINOR by 1 and resets PATCH to 0
  (e.g. v0.0.10 -> v0.1.0, v0.9.9 -> v0.10.0).
- Explicit bump=major increments MAJOR by 1 and resets MINOR and PATCH to 0.
- versionCode is a strictly increasing integer and never reused or decreased.
- Duplicate release tags and version rollbacks are rejected/prevented.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import urllib.request
from datetime import datetime, timezone
from typing import Dict, List, Optional, Set, Tuple

THREE_PART_SEMVER_RE = re.compile(r"^[vV]*(\d+)\.(\d+)\.(\d+)$")
ANY_SEMVER_RE = re.compile(r"^[vV]*(\d+)\.(\d+)(?:\.(\d+))?")
GRADLE_CODE_RE = re.compile(r"(versionCode\s*=\s*)(\d+)")
GRADLE_NAME_RE = re.compile(r'(versionName\s*=\s*")([^"]+)(")')


def parse_semver(raw: str) -> Tuple[int, int, int]:
    """Parse version string into (major, minor, patch) non-negative integers."""
    text = (raw or "").strip().split("-", 1)[0].split(" ", 1)[0]
    m = ANY_SEMVER_RE.match(text)
    if not m:
        raise ValueError(f"Invalid semantic version string: {raw!r}")
    major = int(m.group(1))
    minor = int(m.group(2))
    patch = int(m.group(3)) if m.group(3) is not None else 0
    return (major, minor, patch)


def is_three_part_semver(raw: str) -> bool:
    """Return True if raw matches strict [v]MAJOR.MINOR.PATCH format."""
    return bool(THREE_PART_SEMVER_RE.match((raw or "").strip()))


def format_semver(version: Tuple[int, int, int]) -> str:
    """Format (major, minor, patch) tuple strictly as vMAJOR.MINOR.PATCH."""
    major, minor, patch = version
    if major < 0 or minor < 0 or patch < 0:
        raise ValueError(f"Negative version component not allowed: {version}")
    return f"v{major}.{minor}.{patch}"


def calculate_next_version(current_raw: str, bump: str = "patch") -> str:
    """Advance version using standard Semantic Versioning rules (no auto-reset at 10)."""
    major, minor, patch = parse_semver(current_raw)
    bump_norm = (bump or "patch").strip().lower()
    if bump_norm == "patch":
        patch += 1
    elif bump_norm == "minor":
        minor += 1
        patch = 0
    elif bump_norm == "major":
        major += 1
        minor = 0
        patch = 0
    else:
        raise ValueError(f"Unsupported bump type {bump!r}; expected patch, minor, or major.")
    return format_semver((major, minor, patch))


def read_gradle_version(gradle_path: str = "app/build.gradle.kts") -> Tuple[int, str]:
    """Read versionCode and versionName from app/build.gradle.kts."""
    if not os.path.isfile(gradle_path):
        return (22, "v0.0.1")
    with open(gradle_path, "r", encoding="utf-8") as gf:
        content = gf.read()
    m_code = GRADLE_CODE_RE.search(content)
    m_name = GRADLE_NAME_RE.search(content)
    code = int(m_code.group(2)) if m_code else 22
    raw_name = m_name.group(2).strip() if m_name else "v0.0.1"
    return (code, format_semver(parse_semver(raw_name)))


def update_gradle_version(
    version_code: int,
    version_name: str,
    gradle_path: str = "app/build.gradle.kts",
) -> None:
    """Persist new versionCode and versionName strictly into defaultConfig block."""
    if version_code <= 0:
        raise ValueError(f"Invalid versionCode: {version_code}")
    normalized_name = format_semver(parse_semver(version_name))

    with open(gradle_path, "r", encoding="utf-8") as gf:
        content = gf.read()

    updated, code_count = GRADLE_CODE_RE.subn(rf"\g<1>{version_code}", content, count=1)
    if code_count != 1:
        raise RuntimeError(f"Failed to locate versionCode assignment in {gradle_path}")
    updated, name_count = GRADLE_NAME_RE.subn(rf"\g<1>{normalized_name}\g<3>", updated, count=1)
    if name_count != 1:
        raise RuntimeError(f"Failed to locate versionName assignment in {gradle_path}")

    with open(gradle_path, "w", encoding="utf-8") as gf:
        gf.write(updated)


def read_version_json(path: str = "version.json") -> Tuple[int, Optional[str]]:
    """Read published versionCode and versionName from version.json."""
    if not os.path.isfile(path):
        return (0, None)
    try:
        with open(path, "r", encoding="utf-8") as vf:
            data = json.load(vf)
        code = int(data.get("versionCode", 0))
        name = str(data.get("versionName", "")).strip() or None
        return (code, name)
    except Exception:
        return (0, None)


def read_history_releases(path: str = "public/releases-history.json") -> List[Tuple[int, str]]:
    """Read (versionCode, versionName) tuples from releases-history.json."""
    if not os.path.isfile(path):
        return []
    out: List[Tuple[int, str]] = []
    try:
        with open(path, "r", encoding="utf-8") as hf:
            data = json.load(hf)
        for item in data.get("releases", []) or []:
            if not isinstance(item, dict):
                continue
            code = int(item.get("versionCode", 0))
            name = str(item.get("versionName", "")).strip()
            if code > 0 and name:
                out.append((code, name))
    except Exception:
        pass
    return out


def fetch_github_releases(repo: str, token: str = "") -> Tuple[int, Optional[str], Set[str]]:
    """Return (highest_code, version_name_of_highest_code, existing_tags)."""
    highest_code = 0
    highest_name: Optional[str] = None
    existing_tags: Set[str] = set()

    if not repo:
        return (highest_code, highest_name, existing_tags)

    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "PMP-Paints-Release-Pipeline",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"

    try:
        req = urllib.request.Request(
            f"https://api.github.com/repos/{repo}/releases?per_page=100",
            headers=headers,
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            if resp.status != 200:
                return (highest_code, highest_name, existing_tags)
            releases = json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
        print(f"Note: GitHub Releases API lookup skipped ({exc}); using repository metadata.")
        return (highest_code, highest_name, existing_tags)

    if not isinstance(releases, list):
        return (highest_code, highest_name, existing_tags)

    for rel in releases:
        if not isinstance(rel, dict):
            continue
        tag = str(rel.get("tag_name", "")).strip()
        if tag:
            existing_tags.add(tag)
        if rel.get("draft") or rel.get("prerelease") or tag.startswith("desktop-"):
            continue

        rel_code = 0
        title_and_body = f"{rel.get('name', '')} {rel.get('body', '')}"
        for m in re.finditer(r"(?:Build|versionCode)\s*[:=`#]*\s*(\d+)", title_and_body, re.IGNORECASE):
            val = int(m.group(1))
            if 1 <= val < 2_000_000_000 and val > rel_code:
                rel_code = val
        for asset in rel.get("assets", []) or []:
            am = re.search(r"-b(\d+)\.apk", str(asset.get("name", "")), re.IGNORECASE)
            if am:
                val = int(am.group(1))
                if val > rel_code:
                    rel_code = val

        if rel_code > highest_code:
            highest_code = rel_code
            highest_name = tag if is_three_part_semver(tag) else highest_name
        elif rel_code == highest_code and is_three_part_semver(tag):
            highest_name = tag

    return (highest_code, highest_name, existing_tags)


def read_local_git_tags() -> Set[str]:
    """Read local git tags matching v* when running inside a git repository."""
    try:
        proc = subprocess.run(
            ["git", "tag", "-l", "v*"],
            text=True,
            capture_output=True,
            timeout=5,
        )
        if proc.returncode == 0:
            return {line.strip() for line in proc.stdout.splitlines() if line.strip()}
    except Exception:
        pass
    return set()


def resolve_next_release(
    gradle_code: int,
    gradle_name: str,
    published_entries: List[Tuple[int, Optional[str]]],
    existing_tags: Set[str],
    requested_code: Optional[int] = None,
    requested_name: Optional[str] = None,
    allow_same_as_gradle: bool = False,
    bump: str = "patch",
) -> Dict[str, object]:
    """Compute next strictly monotonic versionCode and vMAJOR.MINOR.PATCH versionName.

    Ranks releases by versionCode FIRST so legacy two-part tags (e.g. v21.0 at Build 21)
    never override the current three-part line (e.g. v0.0.1 at Build 22).
    """
    highest_code = 0
    baseline_three_part: Optional[Tuple[int, int, int]] = None
    baseline_code_for_three_part = 0

    for code, raw_name in published_entries:
        if code > highest_code:
            highest_code = code
        if raw_name and is_three_part_semver(raw_name):
            parsed = parse_semver(raw_name)
            if code > baseline_code_for_three_part or (
                code == baseline_code_for_three_part
                and (baseline_three_part is None or parsed > baseline_three_part)
            ):
                baseline_code_for_three_part = code
                baseline_three_part = parsed

    # Also inspect existing three-part tags so we never generate an already-used tag
    existing_three_part_tags: Set[str] = set()
    for tag in existing_tags:
        if is_three_part_semver(tag):
            existing_three_part_tags.add(format_semver(parse_semver(tag)))

    gradle_semver = parse_semver(gradle_name) if is_three_part_semver(gradle_name) else (0, 0, 1)
    if baseline_three_part is None:
        baseline_three_part = gradle_semver
        baseline_code_for_three_part = gradle_code

    # Determine next versionCode strictly greater than any published release
    effective_floor = max(highest_code, gradle_code if not allow_same_as_gradle else 0)
    if requested_code is not None:
        if requested_code <= 0:
            raise ValueError(f"Requested versionCode must be positive: {requested_code}")
        next_code = requested_code if requested_code > highest_code else highest_code + 1
    else:
        next_code = effective_floor + 1

    if next_code <= highest_code:
        raise RuntimeError(
            f"Version rollback prevented: computed versionCode={next_code} <= highest published={highest_code}"
        )

    # Determine baseline versionName (prefer highest three-part release; also respect explicit gradle bump)
    effective_base_semver = baseline_three_part
    if gradle_semver > effective_base_semver:
        effective_base_semver = gradle_semver

    if requested_name and requested_name.strip():
        req_clean = requested_name.strip()
        if not is_three_part_semver(req_clean):
            raise ValueError(
                f"Requested versionName must use vMAJOR.MINOR.PATCH format, got {req_clean!r}"
            )
        req_semver = parse_semver(req_clean)
        candidate_name = format_semver(req_semver)
        if req_semver <= effective_base_semver or candidate_name in existing_three_part_tags:
            candidate_name = calculate_next_version(format_semver(effective_base_semver), bump=bump)
    else:
        candidate_name = calculate_next_version(format_semver(effective_base_semver), bump=bump)

    # Guarantee zero duplicate release tags by advancing PATCH using standard SemVer if already taken
    safety_counter = 0
    while candidate_name in existing_three_part_tags:
        candidate_name = calculate_next_version(candidate_name, bump="patch")
        safety_counter += 1
        if safety_counter > 1000:
            raise RuntimeError("Exceeded safety limit while searching for unused release tag.")

    if parse_semver(candidate_name) <= effective_base_semver and candidate_name in existing_three_part_tags:
        raise RuntimeError(f"Duplicate/rollback tag detected: {candidate_name}")

    return {
        "previousVersionCode": highest_code,
        "previousVersionName": format_semver(baseline_three_part),
        "versionCode": next_code,
        "versionName": candidate_name,
        "cleanVersionName": candidate_name.lstrip("vV"),
        "tag": candidate_name,
    }


def _cmd_resolve(args: argparse.Namespace) -> int:
    repo = os.environ.get("GITHUB_REPOSITORY", args.repo)
    gh_token = os.environ.get("GITHUB_TOKEN", "").strip()
    git_sha_full = os.environ.get("GITHUB_SHA", "").strip()
    git_commit = git_sha_full[:8] if git_sha_full else "9a8b7c6d"
    published_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    gradle_code, gradle_name = read_gradle_version(args.gradle_file)
    vjson_code, vjson_name = read_version_json(args.version_json)
    history_entries = read_history_releases(args.history_json)
    gh_code, gh_name, gh_tags = fetch_github_releases(repo, gh_token)
    local_tags = read_local_git_tags()
    all_tags = gh_tags | local_tags

    published_entries: List[Tuple[int, Optional[str]]] = []
    if vjson_code > 0:
        published_entries.append((vjson_code, vjson_name))
    published_entries.extend(history_entries)
    if gh_code > 0:
        published_entries.append((gh_code, gh_name))

    req_code: Optional[int] = None
    raw_req_code = (args.requested_code or "").strip()
    if raw_req_code:
        req_code = int(raw_req_code)

    raw_req_name = (args.requested_name or "").strip() or None

    resolved = resolve_next_release(
        gradle_code=gradle_code,
        gradle_name=gradle_name,
        published_entries=published_entries,
        existing_tags=all_tags,
        requested_code=req_code,
        requested_name=raw_req_name,
        bump=args.bump,
    )

    v_code = int(resolved["versionCode"])
    v_name = str(resolved["versionName"])
    v_clean = str(resolved["cleanVersionName"])
    prev_name = str(resolved["previousVersionName"])
    prev_code = int(resolved["previousVersionCode"])

    owner, repo_name = (repo.split("/", 1) + ["ow7ab"])[:2]
    public_base = (args.public_base_url or "").strip().rstrip("/") or f"https://{owner}.github.io/{repo_name}"
    notes = (args.release_notes or "").strip()
    if not notes:
        notes = (
            f"إصدار PMP PAINTS {v_name} (بناء #{v_code} - Commit {git_commit}): "
            f"تحديث تلقائي موقّع ومتحقق منه عبر GitHub Actions "
            f"(ترقية من {prev_name} / بناء #{prev_code} مع الحفاظ الكامل على البيانات)."
        )

    build_id = f"PMP-{v_name}-b{v_code}-{git_commit}"
    apk_filename = f"pmp-paints-{v_name}-b{v_code}.apk"
    aab_filename = f"pmp-paints-{v_name}-b{v_code}.aab"
    pages_download_url = f"{public_base}/{apk_filename}"
    github_release_url = f"https://github.com/{repo}/releases/download/{v_name}/{apk_filename}"

    if args.write_github_env:
        env_path = os.environ["GITHUB_ENV"]
        with open(env_path, "a", encoding="utf-8") as ef:
            ef.write(f"PREV_V_CODE={prev_code}\n")
            ef.write(f"PREV_V_NAME={prev_name}\n")
            ef.write(f"V_CODE={v_code}\n")
            ef.write(f"V_NAME={v_name}\n")
            ef.write(f"V_TAG={v_name}\n")
            ef.write(f"V_CLEAN={v_clean}\n")
            ef.write(f"GIT_COMMIT_SHORT={git_commit}\n")
            ef.write(f"PUBLISHED_AT_UTC={published_at}\n")
            ef.write(f"BUILD_ID={build_id}\n")
            ef.write(f"APK_FILENAME={apk_filename}\n")
            ef.write(f"AAB_FILENAME={aab_filename}\n")
            ef.write(f"PRIMARY_DOWNLOAD_URL={github_release_url}\n")
            ef.write(f"PAGES_DOWNLOAD_URL={pages_download_url}\n")
            ef.write(f"GITHUB_RELEASE_URL={github_release_url}\n")

    if args.notes_file:
        with open(args.notes_file, "w", encoding="utf-8") as nf:
            nf.write(notes)

    resolved_output = {
        **resolved,
        "buildId": build_id,
        "apkFilename": apk_filename,
        "aabFilename": aab_filename,
        "gitCommit": git_commit,
        "publishedAt": published_at,
        "releaseNotes": notes,
    }
    print(json.dumps(resolved_output, ensure_ascii=False, indent=2))
    return 0


def _cmd_next(args: argparse.Namespace) -> int:
    print(calculate_next_version(args.current, bump=args.bump))
    return 0


def _cmd_update_gradle(args: argparse.Namespace) -> int:
    update_gradle_version(
        version_code=args.version_code,
        version_name=args.version_name,
        gradle_path=args.gradle_file,
    )
    print(
        f"Updated {args.gradle_file}: versionCode={args.version_code}, "
        f"versionName={format_semver(parse_semver(args.version_name))}"
    )
    return 0


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="PMP PAINTS ERP Automatic Semantic Versioning")
    sub = parser.add_subparsers(dest="command", required=True)

    p_next = sub.add_parser("next", help="Calculate next vMAJOR.MINOR.PATCH version")
    p_next.add_argument("current", help="Current version string (e.g. v0.0.1)")
    p_next.add_argument("--bump", choices=["patch", "minor", "major"], default="patch")
    p_next.set_defaults(func=_cmd_next)

    p_res = sub.add_parser("resolve", help="Resolve next monotonic release version and metadata")
    p_res.add_argument("--repo", default="ow7ab/ow7ab")
    p_res.add_argument("--gradle-file", default="app/build.gradle.kts")
    p_res.add_argument("--version-json", default="version.json")
    p_res.add_argument("--history-json", default="public/releases-history.json")
    p_res.add_argument("--requested-code", default="")
    p_res.add_argument("--requested-name", default="")
    p_res.add_argument("--bump", choices=["patch", "minor", "major"], default="patch")
    p_res.add_argument("--release-notes", default="")
    p_res.add_argument("--public-base-url", default="")
    p_res.add_argument("--notes-file", default="")
    p_res.add_argument("--write-github-env", action="store_true")
    p_res.set_defaults(func=_cmd_resolve)

    p_upd = sub.add_parser("update-gradle", help="Update versionCode and versionName in app/build.gradle.kts")
    p_upd.add_argument("--version-code", type=int, required=True)
    p_upd.add_argument("--version-name", required=True)
    p_upd.add_argument("--gradle-file", default="app/build.gradle.kts")
    p_upd.set_defaults(func=_cmd_update_gradle)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
