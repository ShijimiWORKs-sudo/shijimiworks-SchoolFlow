"""Static release/security fences; does not claim Android/iOS native execution."""
from pathlib import Path
import json
import re
import unittest
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[2]
MODULE = ROOT / "apps/mobile/modules/schoolflow-device"
ANDROID = MODULE / "android/src/main"
A = "{http://schemas.android.com/apk/res/android}"
T = "{http://schemas.android.com/tools}"


class NativeBoundaryTests(unittest.TestCase):
    def source(self, suffix):
        return next(MODULE.rglob(suffix)).read_text(encoding="utf-8")

    def test_release_module_cannot_add_internet_and_requires_private_components(self):
        manifest = ET.parse(ANDROID / "AndroidManifest.xml").getroot()
        permissions = {node.attrib[A + "name"]: node.attrib for node in manifest.findall("uses-permission")}
        for permission in ["INTERNET", "ACCESS_NETWORK_STATE"]:
            self.assertEqual(permissions["android.permission." + permission].get(T + "node"), "remove")
        self.assertFalse(any(name.endswith(("READ_EXTERNAL_STORAGE", "WRITE_EXTERNAL_STORAGE", "RECORD_AUDIO")) for name in permissions))
        app = manifest.find("application")
        self.assertEqual(app.attrib[A + "allowBackup"], "false")
        for component in list(app):
            self.assertEqual(component.attrib[A + "exported"], "false")
        sandbox = app.find("service")
        self.assertEqual(sandbox.attrib[A + "isolatedProcess"], "true")

    def test_cloud_and_device_transfer_exclude_every_storage_domain(self):
        expected = {"root", "file", "database", "sharedpref", "external", "device_root", "device_file", "device_database", "device_sharedpref"}
        legacy = ET.parse(ANDROID / "res/xml/schoolflow_backup_rules.xml").getroot()
        modern = ET.parse(ANDROID / "res/xml/schoolflow_data_extraction_rules.xml").getroot()
        for rules in [legacy, modern.find("cloud-backup"), modern.find("device-transfer")]:
            self.assertIsNotNone(rules)
            self.assertEqual({item.attrib["domain"] for item in rules.findall("exclude")}, expected)
            self.assertTrue(all(item.attrib["path"] == "." for item in rules.findall("exclude")))
            self.assertEqual(rules.findall("include"), [])

    def test_bundled_japanese_only_and_no_remote_ocr_or_raw_logging(self):
        dependencies = (MODULE / "android/build.gradle").read_text(encoding="utf-8")
        self.assertIn("com.google.mlkit:text-recognition-japanese:16.0.1", dependencies)
        self.assertNotIn("play-services-mlkit", dependencies)
        forbidden = re.compile(r"\b(?:URLSession|HttpURLConnection|OkHttpClient|FirebaseAnalytics|FirebaseStorage|MediaScannerConnection|UIImageWriteToSavedPhotosAlbum|PHPhotoLibrary|Log\.[vdiew]|NSLog|printStackTrace)\b")
        for file in list(MODULE.rglob("*.kt")) + list(MODULE.rglob("*.swift")):
            self.assertIsNone(forbidden.search(file.read_text(encoding="utf-8")), file.name)
        self.assertNotIn("ACTION_IMAGE_CAPTURE", self.source("PrivateCaptureActivity.kt"))

    def test_picker_has_both_local_request_and_provider_result_fences(self):
        source = self.source("SchoolFlowDeviceModule.kt")
        for required in ["EXTRA_LOCAL_ONLY,true", 'uri.scheme=="content"', "uri.authority in providers", "FLAG_SYSTEM", "FLAG_VIRTUAL_DOCUMENT", "FLAG_PARTIAL", "OsConstants.S_IFREG"]:
            self.assertIn(required, source)
        providers = re.search(r"private val providers=setOf\(([^\n]+)\)", source).group(1)
        self.assertEqual(set(re.findall(r'"([^"]+)"', providers)), {"com.android.externalstorage.documents", "com.android.providers.downloads.documents", "com.android.providers.media.documents"})
        self.assertNotIn("takePersistableUriPermission", source)

    def test_release_keeps_reflectively_constructed_mlkit_registrars(self):
        gradle = (MODULE / "android/build.gradle").read_text(encoding="utf-8")
        self.assertRegex(gradle, r"consumerProguardFiles\s+['\"]consumer-rules\.pro['\"]")
        rules = (MODULE / "android/consumer-rules.pro").read_text(encoding="utf-8")
        active = re.sub(r"#.*", "", rules)
        self.assertRegex(active, r"-keep\s+class\s+\*\s+implements\s+com\.google\.firebase\.components\.ComponentRegistrar\s*\{\s*public\s+<init>\(\);\s*\}")
        self.assertNotRegex(active, r"-dont(?:shrink|optimize|obfuscate)")

    def test_untrusted_pdf_receives_descriptors_and_has_a_process_watchdog(self):
        service = self.source("PdfSandboxService.kt")
        for required in ["ParcelFileDescriptor", "Process.killProcess(Process.myPid())", "20_000", "renderer.pageCount in 1..50", "4_000_000.0"]:
            self.assertIn(required, service)
        self.assertNotIn("File(", service)
        caller = self.source("PdfSandbox.kt")
        self.assertIn("result.get(23,TimeUnit.SECONDS)", caller)
        self.assertIn("context.unbindService(connection)", caller)

    def test_vault_uses_authenticated_encryption_new_keys_and_no_backup_storage(self):
        android = self.source("PrivateVault.kt")
        for required in ["context.noBackupFilesDir", '"AndroidKeyStore"', '"AES/GCM/NoPadding"', "setKeySize(256)", "setRandomizedEncryptionRequired(true)", "updateAAD", "UUID.randomUUID()", "atomic.finishWrite", "store.deleteEntry(oldAlias)"]:
            self.assertIn(required, android)
        apple = self.source("PrivateVault.swift")
        for required in ["AES.GCM.seal", "AES.GCM.open", "kSecAttrSynchronizable as String: false", "kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly", "isExcludedFromBackup = true", ".completeFileProtection", "try deleteKey(oldId)"]:
            self.assertIn(required, apple)

    def test_ios_does_not_open_a_cloud_capable_file_picker(self):
        swift = self.source("SchoolFlowDeviceModule.swift")
        picker = re.search(r'AsyncFunction\("pickDocument"\)([^\n]+)', swift).group(1)
        self.assertIn("LOCAL_PICKER_UNAVAILABLE", picker)
        self.assertNotIn("UIDocumentPickerViewController(", swift)
        self.assertIn("VNRecognizeTextRequestRevision3", swift)
        self.assertIn('supportedRecognitionLanguages().contains("ja-JP")', swift)

    def test_only_the_six_generated_synthetic_assets_can_be_imported_by_name(self):
        expected = {"parent-notice.png", "parent-notice.jpg", "parent-notice.pdf", "parent-dark.png", "parent-tilted.png", "parent-small.png"}
        source = self.source("SchoolFlowDeviceModule.kt")
        allowed = re.search(r"private val samples=setOf\(([^\n]+)\)", source).group(1)
        self.assertEqual(set(re.findall(r'"([^"]+)"', allowed)), expected)
        self.assertIn('checkDevice(name in samples,"INVALID_SAMPLE")', source)
        config = json.loads((MODULE / "expo-module.config.json").read_text(encoding="utf-8"))
        self.assertEqual(config["android"]["modules"], ["jp.shijimiworks.schoolflow.device.SchoolFlowDeviceModule"])


if __name__ == "__main__":
    unittest.main()
