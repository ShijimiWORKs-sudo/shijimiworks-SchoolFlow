"""Fault-injection tests for APK inspection; these do not build/sign/run an APK."""
import importlib.util
from pathlib import Path
import struct
import tempfile
import unittest
import zipfile


ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("verify_mobile_apk", ROOT / "scripts/verify-mobile-apk.py")
VERIFIER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(VERIFIER)


class ApkVerifierTest(unittest.TestCase):
    def fixture_apk(self, directory: Path, omit=None, bundle=b"\xc6\x1f\xbc\x03\xc1\x03\x19\x1f" + struct.pack("<I", 99), abi="arm64-v8a") -> Path:
        target = directory / "synthetic-test.apk"
        with zipfile.ZipFile(target, "w") as archive:
            archive.writestr("AndroidManifest.xml", b"synthetic manifest; aapt is tested separately")
            archive.writestr("assets/index.android.bundle", bundle)
            archive.writestr(f"lib/{abi}/libsynthetic.so", b"synthetic library")
            for index, name in enumerate(VERIFIER.canonical_assets()):
                if name != omit:
                    archive.write(ROOT / "apps/mobile/assets/samples" / name, f"res/raw/asset_{index}")
        return target

    def manifest(self, extra="", xml="E: application\n"):
        badging = "package: name='jp.shijimiworks.schoolflow.preview' versionCode='2' versionName='0.1.0'\nnative-code: 'arm64-v8a'\n" + extra
        return VERIFIER.parse_manifest(badging, xml)

    def test_all_six_hashes_are_detected_with_hashed_apk_names(self):
        with tempfile.TemporaryDirectory(prefix="schoolflow-apk-check-") as temporary:
            result = VERIFIER.verify_zip(self.fixture_apk(Path(temporary)))
        self.assertEqual(result["fixture_count"], 6)
        self.assertEqual(result["hermes_bytecode_version"], 99)
        self.assertEqual(result["abi"], ["arm64-v8a"])
        self.assertEqual(result["zip_crc"], "verified")

    def test_missing_fixture_and_non_hermes_bundle_fail(self):
        with tempfile.TemporaryDirectory(prefix="schoolflow-apk-check-") as temporary:
            with self.assertRaisesRegex(VERIFIER.VerificationError, "fixtures missing"):
                VERIFIER.verify_zip(self.fixture_apk(Path(temporary), omit="synthetic-notice.pdf"))
            with self.assertRaisesRegex(VERIFIER.VerificationError, "Hermes"):
                VERIFIER.verify_zip(self.fixture_apk(Path(temporary), bundle=b"ordinary JavaScript"))

    def test_release_manifest_accepts_absent_or_false_debuggable(self):
        self.assertFalse(self.manifest()["debuggable"])
        self.assertFalse(self.manifest(xml="E: application\nA: android:debuggable(0x0101000f)=(type 0x12)0x0\n")["debuggable"])

    def test_emulator_only_apk_is_rejected_for_physical_installation(self):
        with tempfile.TemporaryDirectory(prefix="schoolflow-apk-check-") as temporary:
            with self.assertRaisesRegex(VERIFIER.VerificationError, "arm64-v8a"):
                VERIFIER.verify_zip(self.fixture_apk(Path(temporary), abi="x86_64"))

    def test_debuggable_and_each_forbidden_permission_fail(self):
        with self.assertRaisesRegex(VERIFIER.VerificationError, "debuggable"):
            self.manifest(extra="application-debuggable\n")
        with self.assertRaisesRegex(VERIFIER.VerificationError, "debuggable"):
            self.manifest(xml="E: application\nA: android:debuggable(0x0101000f)=(type 0x12)0xffffffff\n")
        for permission in VERIFIER.FORBIDDEN_PERMISSIONS:
            with self.subTest(permission=permission), self.assertRaisesRegex(VERIFIER.VerificationError, "Forbidden"):
                self.manifest(extra=f"uses-permission-sdk-23: name='{permission}'\n")

    def test_only_expected_single_signing_certificate_is_accepted(self):
        output = f"Signer #1 certificate SHA-256 digest: {VERIFIER.EXPECTED_SIGNER_SHA256}\n"
        self.assertEqual(VERIFIER.signer_digest(output), VERIFIER.EXPECTED_SIGNER_SHA256)
        self.assertEqual(VERIFIER.signer_digest(output.replace("Signer #1", "V2 Signer:")), VERIFIER.EXPECTED_SIGNER_SHA256)
        with self.assertRaisesRegex(VERIFIER.VerificationError, "differs"):
            VERIFIER.signer_digest("Signer #1 certificate SHA-256 digest: " + "0" * 64)
        with self.assertRaisesRegex(VERIFIER.VerificationError, "exactly one"):
            VERIFIER.signer_digest(output + output.replace("#1", "#2"))


if __name__ == "__main__":
    unittest.main()
