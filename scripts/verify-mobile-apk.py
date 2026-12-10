#!/usr/bin/env python3
"""Verify a SchoolFlow demo release APK without extracting it or reading keys.

Usage: python scripts/verify-mobile-apk.py app.apk --source-commit <sha> --output report.json
Requires Android SDK build-tools (aapt/apksigner) and Java. Uses only Python stdlib.
The supplied commit records CI provenance; APK bytes alone cannot attest source code.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import zipfile


ROOT = Path(__file__).resolve().parent.parent
EXPECTED_PACKAGE = "jp.shijimiworks.schoolflow.preview"
EXPECTED_VERSION_NAME = "0.1.0"
EXPECTED_VERSION_CODE = 2
EXPECTED_SIGNER_SHA256 = "bea92b17b199504f27f25a1f7772bafbad33acbae24ecb1aa546b0f6a34a869c"
HERMES_MAGIC = bytes.fromhex("c61fbc03c103191f")
FORBIDDEN_PERMISSIONS = {
    "android.permission.SYSTEM_ALERT_WINDOW",
    "android.permission.INTERNET",
    "android.permission.ACCESS_NETWORK_STATE",
    "android.permission.CAMERA",
    "android.permission.RECORD_AUDIO",
    "android.permission.READ_EXTERNAL_STORAGE",
    "android.permission.WRITE_EXTERNAL_STORAGE",
    "android.permission.MANAGE_EXTERNAL_STORAGE",
    "android.permission.READ_MEDIA_IMAGES",
    "android.permission.READ_MEDIA_VIDEO",
    "android.permission.READ_MEDIA_AUDIO",
    "android.permission.READ_MEDIA_VISUAL_USER_SELECTED",
}


class VerificationError(Exception):
    pass


def require(condition: object, message: str) -> None:
    if not condition:
        raise VerificationError(message)


def sha256_stream(stream) -> str:
    digest = hashlib.sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
        digest.update(chunk)
    return digest.hexdigest()


def canonical_assets() -> dict[str, str]:
    directory = ROOT / "apps/mobile/assets/samples"
    catalogue = json.loads((directory / "catalogue.json").read_text(encoding="utf-8"))
    expected: dict[str, str] = {}
    for sample in catalogue["samples"]:
        expected[sample["sourceFilename"]] = sample["sourceSha256"]
        for page in sample["pages"]:
            expected[page["imageFile"]] = page["imageSha256"]
    require(len(expected) == 6, "The canonical catalogue must contain six unique fixture files")
    for name, digest in expected.items():
        require(Path(name).name == name, "Fixture filenames must not include directories")
        require(re.fullmatch(r"[a-f0-9]{64}", digest), "Invalid fixture SHA256")
        with (directory / name).open("rb") as stream:
            require(sha256_stream(stream) == digest, f"Canonical fixture hash changed: {name}")
    return expected


def verify_zip(apk: Path) -> dict:
    expected = canonical_assets()
    located: dict[str, list[str]] = {digest: [] for digest in expected.values()}
    with zipfile.ZipFile(apk) as archive:
        entries = archive.infolist()
        names = [entry.filename for entry in entries]
        require(len(names) == len(set(names)), "APK contains duplicate ZIP paths")
        require(sum(entry.file_size for entry in entries) <= 2 * 1024**3, "APK uncompressed contents exceed the verification limit")
        require("AndroidManifest.xml" in names, "AndroidManifest.xml is missing")
        bundle_path = "assets/index.android.bundle"
        require(bundle_path in names, "Release APK is missing its embedded assets/index.android.bundle")
        with archive.open(bundle_path) as stream:
            header = stream.read(12)
        require(len(header) == 12 and header[:8] == HERMES_MAGIC, "Embedded bundle is not Hermes bytecode")
        bytecode_version = struct.unpack("<I", header[8:12])[0]
        require(bytecode_version > 0, "Invalid Hermes bytecode version")
        abi_set = set()
        for entry in entries:
            if entry.is_dir():
                continue
            require(not entry.flag_bits & 1, "APK must not contain encrypted ZIP entries")
            if entry.filename.startswith("lib/") and entry.filename.endswith(".so"):
                parts = entry.filename.split("/")
                require(len(parts) == 3, "Unexpected native library path")
                abi_set.add(parts[1])
            # Reading each member to EOF also checks the ZIP CRC, without extraction.
            with archive.open(entry) as stream:
                digest = sha256_stream(stream)
            if digest in located:
                located[digest].append(entry.filename)
        require(abi_set, "Release React Native APK has no native ABI libraries")
        require(abi_set <= {"armeabi-v7a", "arm64-v8a", "x86", "x86_64"}, "APK contains an unexpected ABI")
        require("arm64-v8a" in abi_set, "Release APK must support arm64-v8a physical Android devices")
        missing = [name for name, digest in expected.items() if not located[digest]]
        require(not missing, "Offline canonical fixtures missing from APK: " + ", ".join(missing))
    return {
        "embedded_bundle": bundle_path,
        "hermes_bytecode_version": bytecode_version,
        "abi": sorted(abi_set),
        "fixture_count": len(expected),
        "fixtures": [
            {"name": name, "sha256": digest, "apk_paths": located[digest]}
            for name, digest in expected.items()
        ],
        "zip_crc": "verified",
    }


def sdk_tools() -> tuple[Path, Path]:
    sdk_roots = [Path(value).expanduser() for variable in ("ANDROID_HOME", "ANDROID_SDK_ROOT") if (value := os.environ.get(variable))]
    require(sdk_roots, "Set ANDROID_HOME or ANDROID_SDK_ROOT to an installed Android SDK")
    candidates = []
    for sdk_root in sdk_roots:
        build_tools = sdk_root / "build-tools"
        if not build_tools.is_dir():
            continue
        for directory in build_tools.iterdir():
            if not directory.is_dir() or not re.fullmatch(r"\d+\.\d+\.\d+", directory.name):
                continue
            aapt = directory / ("aapt.exe" if os.name == "nt" else "aapt")
            signer = directory / "lib/apksigner.jar"
            if aapt.is_file() and signer.is_file():
                candidates.append((tuple(map(int, directory.name.split("."))), aapt, signer))
    require(candidates, "Android SDK stable build-tools with aapt and lib/apksigner.jar are required")
    _, aapt, signer = max(candidates, key=lambda candidate: candidate[0])
    return aapt, signer


def run(arguments: list[str]) -> str:
    result = subprocess.run(arguments, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=180, check=False,
                            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
    # No shell, signing keys or passwords are used. Limit unexpected tool diagnostics.
    require(result.returncode == 0, f"{Path(arguments[0]).name} verification failed: {(result.stderr or result.stdout).strip()[:1500]}")
    return result.stdout


def parse_manifest(badging: str, xmltree: str) -> dict:
    package_line = re.search(r"^package:\s+(.+)$", badging, re.MULTILINE)
    require(package_line, "aapt did not return the APK package")
    attributes = dict(re.findall(r"(\w+)='([^']*)'", package_line.group(1)))
    require(attributes.get("name") == EXPECTED_PACKAGE, "APK applicationId is not the SchoolFlow preview")
    require(attributes.get("versionName") == EXPECTED_VERSION_NAME, "APK versionName differs from the preview version")
    require(attributes.get("versionCode") == str(EXPECTED_VERSION_CODE), "APK versionCode differs from the preview version")
    require(not re.search(r"^application-debuggable(?:\s|$)", badging, re.MULTILINE), "APK is debuggable")
    # aapt XML tree booleans appear as (type 0x12)0xffffffff for true, or 0x0.
    for value in re.findall(r"\b(?:android:)?debuggable(?:\([^)]*\))?=([^\r\n]+)", xmltree):
        boolean = re.fullmatch(r"\s*\(type 0x12\)(0x[0-9a-fA-F]+)\s*", value)
        require(boolean and int(boolean.group(1), 16) == 0, "Manifest debuggable is true or cannot be verified false")
    require("E: application" in xmltree, "aapt XML tree did not contain the application element")
    permissions = sorted(set(re.findall(r"^uses-permission(?:-[\w-]+)?:\s+name='([^']+)'", badging, re.MULTILINE)))
    forbidden = sorted(set(permissions) & FORBIDDEN_PERMISSIONS)
    require(not forbidden, "Forbidden preview permissions: " + ", ".join(forbidden))
    native = re.search(r"^native-code:\s*(.+)$", badging, re.MULTILINE)
    abi = sorted(re.findall(r"'([^']+)'", native.group(1))) if native else []
    return {
        "package": attributes["name"],
        "version_name": attributes["versionName"],
        "version_code": int(attributes["versionCode"]),
        "debuggable": False,
        "permissions": permissions,
        "forbidden_permissions": [],
        "manifest_abi": abi,
    }


def signer_digest(output: str) -> str:
    digests = re.findall(r"^(?:Signer #\d+|V2 Signer:|V3 Signer:|V4 Signer:) certificate SHA-256 digest:\s*([a-fA-F0-9:]+)\s*$", output, re.MULTILINE)
    require(len(digests) == 1, "Expected exactly one APK signing certificate; public verifier output: " + output[:6000])
    digest = digests[0].replace(":", "").lower()
    require(digest == EXPECTED_SIGNER_SHA256, "APK signing certificate differs from the registered preview public certificate")
    return digest


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", type=Path)
    parser.add_argument("--source-commit", required=True)
    parser.add_argument("--output", required=True, type=Path)
    arguments = parser.parse_args()
    report = {
        "schema_version": 1,
        "status": "FAIL",
        "source_commit": arguments.source_commit.lower(),
        "source_commit_provenance": "Caller-supplied CI checkout commit; APK bytes alone do not attest source code",
        "device_execution": "not tested by this verifier",
        "checks": [],
    }
    try:
        require(re.fullmatch(r"(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})", arguments.source_commit), "--source-commit must be a full Git commit SHA")
        apk = arguments.apk.resolve(strict=True)
        require(apk.is_file(), "APK path is not a file")
        require(arguments.output.resolve() != apk, "Report output must not overwrite the APK")
        report["apk_name"] = apk.name
        report["apk_size_bytes"] = apk.stat().st_size
        with apk.open("rb") as stream:
            report["apk_sha256"] = sha256_stream(stream)
        report.update(verify_zip(apk))
        report["checks"].append({"name": "embedded_bundle_and_offline_fixtures", "status": "PASS"})
        aapt, signer = sdk_tools()
        manifest = parse_manifest(run([str(aapt), "dump", "badging", str(apk)]), run([str(aapt), "dump", "xmltree", str(apk), "AndroidManifest.xml"]))
        require(manifest["manifest_abi"] == report["abi"], "Manifest ABI and ZIP native libraries disagree")
        report.update(manifest)
        report["checks"].append({"name": "release_manifest_and_permissions", "status": "PASS"})
        java_home = os.environ.get("JAVA_HOME")
        java = Path(java_home) / "bin" / ("java.exe" if os.name == "nt" else "java") if java_home else None
        java_command = str(java) if java and java.is_file() else shutil.which("java")
        require(java_command, "Java is required to verify the APK signing certificate")
        certificate = signer_digest(run([java_command, "-jar", str(signer), "verify", "--print-certs", str(apk)]))
        report["signer"] = {"signature_valid": True, "certificate_sha256": certificate, "matches_expected_preview_certificate": True}
        report["build_tools_version"] = aapt.parent.name
        report["checks"].append({"name": "apksigner_signature_and_certificate", "status": "PASS"})
        report["status"] = "PASS"
    except (VerificationError, OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile, subprocess.SubprocessError) as error:
        report["error"] = str(error)
    # Do not overwrite the input APK even when that mistake itself caused failure.
    if arguments.output.resolve() == arguments.apk.resolve():
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 1
    arguments.output.parent.mkdir(parents=True, exist_ok=True)
    arguments.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"status": report["status"], "report": str(arguments.output), "error": report.get("error")}, ensure_ascii=False))
    return 0 if report["status"] == "PASS" else 1


if __name__ == "__main__":
    sys.exit(main())
