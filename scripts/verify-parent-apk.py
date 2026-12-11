#!/usr/bin/env python3
"""Verify the parent beta APK; retain the synthetic-preview verifier unchanged."""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import sys
import zipfile

ROOT = Path(__file__).resolve().parent.parent
SPEC = importlib.util.spec_from_file_location("schoolflow_base_apk_verifier", ROOT / "scripts/verify-mobile-apk.py")
base = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(base)
base.EXPECTED_VERSION_NAME = "0.2.0"
base.EXPECTED_VERSION_CODE = 3
base.FORBIDDEN_PERMISSIONS = (base.FORBIDDEN_PERMISSIONS - {"android.permission.CAMERA"}) | {"android.permission.SYSTEM_ALERT_WINDOW", "com.google.android.gms.permission.AD_ID"}
REQUIRED_PERMISSIONS = {"android.permission.CAMERA", "android.permission.READ_CALENDAR", "android.permission.WRITE_CALENDAR"}
DOMAINS = {"root", "file", "database", "sharedpref", "external", "device_root", "device_file", "device_database", "device_sharedpref"}
SAMPLE_NAMES = {"parent-notice.png", "parent-notice.jpg", "parent-notice.pdf", "parent-dark.png", "parent-tilted.png", "parent-small.png"}
# Official Google Maven text-recognition-japanese:16.0.1 AAR, inspected 2026-12-11.
# No network is used by this verifier. The hashes prove Japanese model assets are embedded.
MODEL_HASHES = {
    "assets/mlkit-google-ocr-models/gocr/gocr_models/line_recognition_legacy_mobile/Jpan_ctc/optical/assets.extra/LabelMap.pb": "f74a55cde73ebdd2efe9c1a64ee99a8c2be6e8e3a74c8aecd6dbbc49e70c1bdc",
    "assets/mlkit-google-ocr-models/gocr/gocr_models/line_recognition_legacy_mobile/Jpan_ctc/optical/conv_model.fb": "f3080145303cfc74a0ab3105a71eb56b1911ef0f186f86aad77bed68a0b89894",
    "assets/mlkit-google-ocr-models/gocr/gocr_models/line_recognition_legacy_mobile/Jpan_ctc/optical/lstm_model.fb": "865fd25bf048505251261b67bf6ed69f6314a5d0f336e6790b29aa259f4135d8",
    "assets/mlkit-google-ocr-models/gocr/gocr_models/line_recognition_legacy_mobile/Jpan_ctc_cpu.binarypb": "f8bdeb503ef0216bc093a92fa304290e0560c3c7441b6bd25014ea1c79b15910",
    "assets/mlkit-google-ocr-models/taser_tflite_gocrjapanese_and_latin_mbv2_aksara_layout_gcn_mobile_engine.binarypb": "8a13b60eec4165a18101d3497f86e10cef415bc68cd0de6b1978f2fb0efdd202",
}


def parent_assets() -> dict[str, str]:
    directory = ROOT / "apps/mobile/assets/parent-test"
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    base.require(manifest.get("syntheticOnly") is True, "Fixture manifest must declare synthetic-only content")
    assets = {entry["name"]: entry["sha256"] for entry in manifest["files"]}
    base.require(set(assets) == SAMPLE_NAMES, "Expected exactly six canonical parent-beta fixtures")
    for name, digest in assets.items():
        base.require(re.fullmatch(r"[a-f0-9]{64}", digest), "Invalid canonical fixture SHA256")
        with (directory / name).open("rb") as stream:
            base.require(base.sha256_stream(stream) == digest, "Canonical fixture has changed: " + name)
    return assets


base.canonical_assets = parent_assets


def xml_nodes(text: str) -> list[dict]:
    """Decode aapt dump xmltree output; values are not inferred from arbitrary text."""
    nodes = []
    stack = []
    for line in text.splitlines():
        element = re.match(r"^(\s*)E:\s+([\w-]+)(?:\s|$)", line)
        if element:
            depth = len(element.group(1))
            while stack and stack[-1]["depth"] >= depth:
                stack.pop()
            node = {"name": element.group(2), "depth": depth, "attrs": {}, "parent": stack[-1] if stack else None}
            nodes.append(node)
            stack.append(node)
        elif stack:
            attribute = re.match(r"^\s*A:\s+(?:android:)?([\w]+)(?:\([^)]*\))?=(.*)$", line)
            if not attribute:
                continue
            value = attribute.group(2).strip()
            quoted = re.match(r'^"([^\"]*)"', value)
            boolean = re.fullmatch(r"\(type 0x12\)(0x[a-fA-F0-9]+)", value)
            if quoted:
                value = quoted.group(1)
            elif boolean:
                value = "false" if int(boolean.group(1), 16) == 0 else "true"
            stack[-1]["attrs"][attribute.group(1)] = value
    return nodes


def verify_backup_rules(legacy: str, modern: str) -> None:
    old = xml_nodes(legacy)
    new = xml_nodes(modern)
    groups = [(old, "full-backup-content"), (new, "cloud-backup"), (new, "device-transfer")]
    for nodes, name in groups:
        containers = [node for node in nodes if node["name"] == name]
        base.require(len(containers) == 1, "Missing or ambiguous backup exclusion container: " + name)
        children = [node for node in nodes if node["parent"] is containers[0]]
        base.require(all(node["name"] == "exclude" for node in children), "Backup configuration must contain exclusions only")
        base.require({node["attrs"].get("domain") for node in children} == DOMAINS, "Incomplete backup domains: " + name)
        base.require(all(node["attrs"].get("path") == "." for node in children), "Backup exclusion must cover its full domain")


def verify_parent_manifest(badging: str, manifest: str, resources: str) -> dict:
    result = base.parse_manifest(badging, manifest)
    base.require(REQUIRED_PERMISSIONS <= set(result["permissions"]), "Camera and read/write calendar permissions must be declared")
    nodes = xml_nodes(manifest)
    apps = [node for node in nodes if node["name"] == "application"]
    base.require(len(apps) == 1 and apps[0]["attrs"].get("allowBackup") == "false", "Application must explicitly disable backup")
    for attribute, name in [("fullBackupContent", "schoolflow_backup_rules"), ("dataExtractionRules", "schoolflow_data_extraction_rules")]:
        resource_ids = set(re.findall(r"\bresource\s+(0x[a-fA-F0-9]+)\s+[^\s]+:xml/" + name + r"\b", resources))
        actual = apps[0]["attrs"].get(attribute, "").lstrip("@").lower()
        base.require(actual in {value.lower() for value in resource_ids}, "Application does not reference the verified " + attribute + " XML")
    expected = [("service", "jp.shijimiworks.schoolflow.device.PdfSandboxService"), ("activity", "jp.shijimiworks.schoolflow.device.PrivateCaptureActivity")]
    for tag, name in expected:
        matches = [node for node in nodes if node["name"] == tag and node["attrs"].get("name") == name]
        base.require(len(matches) == 1 and matches[0]["attrs"].get("exported") == "false", "Native document component must be non-exported: " + name)
        if tag == "service":
            base.require(matches[0]["attrs"].get("isolatedProcess") == "true", "PDF service must use an isolated UID")
    result["backup_disabled"] = True
    result["pdf_isolated_process"] = True
    result["private_camera_activity"] = True
    return result


def verify_models(apk: Path) -> dict:
    with zipfile.ZipFile(apk) as archive:
        for name, digest in MODEL_HASHES.items():
            base.require(name in archive.namelist(), "Bundled Japanese model component is missing: " + name)
            with archive.open(name) as stream:
                base.require(base.sha256_stream(stream) == digest, "Bundled Japanese model component hash differs: " + name)
    return {"bundled_japanese_model": "com.google.mlkit:text-recognition-japanese:16.0.1", "verified_model_components": len(MODEL_HASHES)}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", type=Path)
    parser.add_argument("--source-commit", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    report = {"schema_version": 1, "status": "FAIL", "source_commit": args.source_commit.lower(), "source_commit_provenance": "Caller-supplied CI checkout commit; APK bytes alone do not attest source", "runtime_ocr_and_network_observation": "not tested by this static artifact verifier", "checks": []}
    try:
        base.require(re.fullmatch(r"(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})", args.source_commit), "Full Git source commit SHA is required")
        apk = args.apk.resolve(strict=True)
        base.require(args.output.resolve() != apk, "Report must not overwrite the APK")
        report.update({"apk_name": apk.name, "apk_size_bytes": apk.stat().st_size})
        with apk.open("rb") as stream:
            report["apk_sha256"] = base.sha256_stream(stream)
        report.update(base.verify_zip(apk))
        report.update(verify_models(apk))
        report["checks"].append({"name": "hermes_arm64_six_fixtures_and_japanese_model", "status": "PASS"})
        aapt, signer = base.sdk_tools()
        dump = lambda *arguments: base.run([str(aapt), "dump", *arguments, str(apk)])
        manifest = base.run([str(aapt), "dump", "xmltree", str(apk), "AndroidManifest.xml"])
        result = verify_parent_manifest(dump("badging"), manifest, dump("resources"))
        base.require(result["manifest_abi"] == report["abi"], "Manifest ABI differs from embedded native libraries")
        report.update(result)
        legacy = base.run([str(aapt), "dump", "xmltree", str(apk), "res/xml/schoolflow_backup_rules.xml"])
        modern = base.run([str(aapt), "dump", "xmltree", str(apk), "res/xml/schoolflow_data_extraction_rules.xml"])
        verify_backup_rules(legacy, modern)
        report["checks"].append({"name": "release_permissions_backup_and_private_components", "status": "PASS"})
        java_home = os.environ.get("JAVA_HOME")
        java = Path(java_home) / "bin" / ("java.exe" if os.name == "nt" else "java") if java_home else None
        command = str(java) if java and java.is_file() else shutil.which("java")
        base.require(command, "Java is required for apksigner verification")
        digest = base.signer_digest(base.run([command, "-jar", str(signer), "verify", "--print-certs", str(apk)]))
        report["signer"] = {"signature_valid": True, "certificate_sha256": digest, "matches_expected_preview_certificate": True}
        report["build_tools_version"] = aapt.parent.name
        report["checks"].append({"name": "signature_and_public_certificate", "status": "PASS"})
        report["status"] = "PASS"
    except Exception as error:
        report["error"] = str(error)
    if args.output.resolve() != args.apk.resolve():
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"status": report["status"], "report": str(args.output), "error": report.get("error")}, ensure_ascii=False))
    return 0 if report["status"] == "PASS" else 1


if __name__ == "__main__":
    sys.exit(main())
