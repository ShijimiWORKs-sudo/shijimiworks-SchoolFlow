import unittest
from log_privacy import inspect_log


class LogPrivacyTests(unittest.TestCase):
    def test_all_levels_are_counted_without_recording_text(self):
        report = inspect_log(b'V/Test(1): ready\nD/Native(1): initialized\nI/SDK(1): loaded\nW/Test(1): warning\nE/Test(1): failed\n')
        self.assertEqual(report['status'], 'PASS')
        self.assertEqual([report['levelCounts'][level] for level in 'VDIWE'], [1, 1, 1, 1, 1])
        self.assertNotIn('initialized', str(report))

    def test_debug_and_escaped_unicode_document_text_fail(self):
        for data in (b'D/SDK: Parent native calendar', b'I/SDK: \\u6388\\u696d\\u53c2\\u89b3', 'V/SDK: 参加票'.encode()):
            with self.subTest(data=data):
                self.assertEqual(inspect_log(data)['status'], 'FAIL')

    def test_release_registrar_reflection_failure_is_not_ignored(self):
        report = inspect_log(b'W/ComponentDiscovery: Could not instantiate com.google.mlkit.vision.text.internal.TextRegistrar')
        self.assertEqual(report['status'], 'FAIL')
        self.assertEqual(report['mlKitRegistrarFailureCount'], 1)


if __name__ == '__main__':
    unittest.main()
