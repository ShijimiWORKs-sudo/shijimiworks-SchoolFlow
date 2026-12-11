"""Fault injection for aapt/model verification; no APK/device execution claimed."""
import importlib.util
from pathlib import Path
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("verify_parent_apk", ROOT / "scripts/verify-parent-apk.py")
CHECK = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CHECK)

BADGING = """package: name='jp.shijimiworks.schoolflow.preview' versionCode='3' versionName='0.2.0'
native-code: 'arm64-v8a' 'x86_64'
uses-permission: name='android.permission.CAMERA'
uses-permission: name='android.permission.READ_CALENDAR'
uses-permission: name='android.permission.WRITE_CALENDAR'
"""
MANIFEST = """E: manifest (line=1)
  E: application (line=4)
    A: android:allowBackup(0x01010280)=(type 0x12)0x0
    A: android:fullBackupContent(0x010104eb)=@0x7f120001
    A: android:dataExtractionRules(0x0101063e)=@0x7f120002
    E: service (line=7)
      A: android:name(0x01010003)="jp.shijimiworks.schoolflow.device.PdfSandboxService"
      A: android:exported(0x01010010)=(type 0x12)0x0
      A: android:isolatedProcess(0x010103a9)=(type 0x12)0xffffffff
    E: activity (line=10)
      A: android:name(0x01010003)="jp.shijimiworks.schoolflow.device.PrivateCaptureActivity"
      A: android:exported(0x01010010)=(type 0x12)0x0
"""
RESOURCES = """spec resource 0x7f120001 jp.shijimiworks.schoolflow.preview:xml/schoolflow_backup_rules: flags=0x0
spec resource 0x7f120002 jp.shijimiworks.schoolflow.preview:xml/schoolflow_data_extraction_rules: flags=0x0
"""


def backup_group(name, depth=0, domains=None):
    indent = " " * depth
    result = indent + "E: " + name + "\n"
    for domain in domains if domains is not None else sorted(CHECK.DOMAINS):
        result += indent + '  E: exclude\n' + indent + f'    A: domain="{domain}"\n' + indent + '    A: path="."\n'
    return result


class ParentApkTests(unittest.TestCase):
    def test_expected_parent_version_permission_and_private_components_pass(self):
        result = CHECK.verify_parent_manifest(BADGING, MANIFEST, RESOURCES)
        self.assertEqual(result["version_code"], 3)
        self.assertTrue(result["pdf_isolated_process"])
        self.assertFalse(result["debuggable"])

    def test_internet_missing_calendar_or_old_version_fail(self):
        for badging in [BADGING + "uses-permission: name='android.permission.INTERNET'\n", BADGING.replace("uses-permission: name='android.permission.WRITE_CALENDAR'\n", ""), BADGING.replace("versionCode='3'", "versionCode='1'")]:
            with self.subTest(badging=badging), self.assertRaises(CHECK.base.VerificationError):
                CHECK.verify_parent_manifest(badging, MANIFEST, RESOURCES)

    def test_exported_camera_nonisolated_pdf_and_wrong_backup_reference_fail(self):
        for manifest in [MANIFEST.replace("isolatedProcess(0x010103a9)=(type 0x12)0xffffffff", "isolatedProcess(0x010103a9)=(type 0x12)0x0"), MANIFEST.replace("exported(0x01010010)=(type 0x12)0x0", "exported(0x01010010)=(type 0x12)0xffffffff"), MANIFEST.replace("fullBackupContent(0x010104eb)=@0x7f120001", "fullBackupContent(0x010104eb)=@0x7f129999")]:
            with self.subTest(manifest=manifest), self.assertRaises(CHECK.base.VerificationError):
                CHECK.verify_parent_manifest(BADGING, manifest, RESOURCES)

    def test_backup_rules_need_both_transport_types_and_all_domains(self):
        old = backup_group("full-backup-content")
        cloud = backup_group("cloud-backup", 2)
        device = backup_group("device-transfer", 2)
        modern = "E: data-extraction-rules\n" + cloud + device
        CHECK.verify_backup_rules(old, modern)
        for invalid in ["E: data-extraction-rules\n" + cloud, modern.replace('A: domain="device_root"', 'A: domain="root"'), modern.replace("E: exclude", "E: include", 1)]:
            with self.subTest(invalid=invalid), self.assertRaises(CHECK.base.VerificationError):
                CHECK.verify_backup_rules(old, invalid)

    def test_japanese_model_missing_or_changed_is_rejected(self):
        with tempfile.TemporaryDirectory(prefix="sf-parent-apk-") as directory:
            apk = Path(directory) / "synthetic.apk"
            with zipfile.ZipFile(apk, "w") as archive:
                archive.writestr("assets/unrelated-model.bin", b"not Japanese model")
            with self.assertRaisesRegex(CHECK.base.VerificationError, "missing"):
                CHECK.verify_models(apk)
            with zipfile.ZipFile(apk, "w") as archive:
                for name in CHECK.MODEL_HASHES:
                    archive.writestr(name, b"corrupted model")
            with self.assertRaisesRegex(CHECK.base.VerificationError, "hash differs"):
                CHECK.verify_models(apk)

    def test_canonical_assets_are_the_six_synthetic_parent_fixtures(self):
        assets = CHECK.parent_assets()
        self.assertEqual(set(assets), CHECK.SAMPLE_NAMES)
        self.assertEqual(len(set(assets.values())), 6)

    def test_release_resource_paths_are_resolved_from_named_entries(self):
        resources = RESOURCES + '''
      config (default):
        resource 0x7f120001 jp.shijimiworks.schoolflow.preview:xml/schoolflow_backup_rules: t=0x03 d=0x00000101 (s=0x0008 r=0x00)
          (string8) "res/A1.xml"
        resource 0x7f120002 jp.shijimiworks.schoolflow.preview:xml/schoolflow_data_extraction_rules: t=0x03 d=0x00000102 (s=0x0008 r=0x00)
          (string8) "res/B2.xml"
        resource 0x7f120003 jp.shijimiworks.schoolflow.preview:xml/unrelated: t=0x03 d=0x00000103 (s=0x0008 r=0x00)
          (string8) "res/not-backup.xml"
      config v31:
        resource 0x7f120002 jp.shijimiworks.schoolflow.preview:xml/schoolflow_data_extraction_rules: t=0x03 d=0x00000104 (s=0x0008 r=0x00)
          (string8) "res/C3.xml"
'''
        members = {"res/A1.xml", "res/B2.xml", "res/C3.xml", "res/not-backup.xml"}
        self.assertEqual(CHECK.xml_resource_paths(resources, "schoolflow_backup_rules", members), ["res/A1.xml"])
        self.assertEqual(CHECK.xml_resource_paths(resources, "schoolflow_data_extraction_rules", members), ["res/B2.xml", "res/C3.xml"])
        for invalid, available in [(RESOURCES, members), (resources, members - {"res/C3.xml"}), (resources.replace("xml/schoolflow_data_extraction_rules", "xml/other"), members)]:
            with self.subTest(invalid=invalid), self.assertRaises(CHECK.base.VerificationError):
                CHECK.xml_resource_paths(invalid, "schoolflow_data_extraction_rules", available)


if __name__ == "__main__":
    unittest.main()
