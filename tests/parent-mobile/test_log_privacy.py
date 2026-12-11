import unittest
import json
from pathlib import Path
import tempfile
import struct
from unittest.mock import patch
from log_privacy import BinaryLogFormatError, UidLogFilter, classify_diagnostic, diagnostic_summary, inspect_log, retry_before_launch, scrub_saved_report, watch_log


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

    def test_diagnostics_emit_only_allowlisted_labels_and_hashes(self):
        for raw, label in ((b'adb: device offline\n', 'adb_device_offline'),
                           (b"adb: device 'emulator-5554' not found\n", 'adb_device_missing'),
                           (b'logcat: unrecognized option --uid=10123\n', 'unsupported_option'),
                           (b'unexpected private diagnostic', 'unclassified')):
            with self.subTest(label=label):
                report = diagnostic_summary(raw, 1)
                self.assertEqual(classify_diagnostic(raw), label)
                self.assertNotIn(raw.decode().strip(), json.dumps(report))
                self.assertEqual(report['readerExitCode'], 1)

    def test_retry_is_bounded_and_never_allowed_after_prelaunch_ready(self):
        self.assertTrue(retry_before_launch(1, False, 'adb_device_offline'))
        self.assertFalse(retry_before_launch(3, False, 'adb_device_offline'))
        self.assertFalse(retry_before_launch(1, True, 'adb_device_offline'))
        self.assertFalse(retry_before_launch(1, False, 'unsupported_option'))
        self.assertFalse(retry_before_launch(1, False, 'unclassified'))

    def test_startup_retry_preserves_diagnostic_history_and_later_gap_failure(self):
        def report(ready, category):
            return {'status': 'FAIL', 'prelaunchReady': ready, 'durationSeconds': 0.2,
                    'diagnosticCategory': category, 'readerExitCode': 1,
                    'diagnosticByteCount': 20, 'diagnosticSha256': 'a' * 64}
        with patch('log_privacy.capture_once', side_effect=[report(False, 'adb_device_offline'),
                                                          report(True, 'adb_transport_closed')]) as capture, \
                patch('log_privacy.time.sleep'):
            result = watch_log('10123', Path('unused'))
        self.assertEqual(capture.call_count, 2)
        self.assertEqual(result['status'], 'FAIL')
        self.assertEqual(len(result['startupAttempts']), 2)

    def test_exit_scrub_removes_late_automation_logs_without_turning_failure_into_pass(self):
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder)
            (out / 'app-log-privacy.json').write_text(json.dumps({'status': 'FAIL', 'captureComplete': False}))
            log = out / 'flow' / 'logs' / 'device-logcat.txt'
            log.parent.mkdir(parents=True)
            log.write_text('synthetic text that must not be retained')
            result = scrub_saved_report(out)
            self.assertFalse(log.exists())
            self.assertEqual(result['status'], 'FAIL')
            self.assertEqual(len(result['discardedAutomationLogs']), 1)
            self.assertNotIn('synthetic text', json.dumps(result))

    def test_binary_uid_filter_handles_fragmented_records_and_process_restarts(self):
        def record(uid, pid, payload):
            return struct.pack('<HHiIIIII', len(payload), 28, pid, pid, 1, 0, 0, uid) + payload
        unrelated = record(10001, 41, b'\x03SDK\x00Parent native calendar\x00')
        selected = record(10167, 42, b'\x04SDK\x00initialized\x00') + record(10167, 43, b'\x03SDK\x00ready\x00')
        filtered = UidLogFilter(10167)
        stream = unrelated + selected
        for offset in range(0, len(stream), 7):
            filtered.feed(stream[offset:offset + 7])
        filtered.finish()
        result = inspect_log(bytes(filtered.selected))
        self.assertEqual(result['status'], 'PASS')
        self.assertEqual(filtered.selected_records, 2)
        self.assertEqual(filtered.other_records, 1)
        self.assertEqual(result['levelCounts']['I'], 1)
        self.assertEqual(result['levelCounts']['D'], 1)
        self.assertNotIn(b'Parent native calendar', filtered.selected)

    def test_binary_same_uid_document_text_and_unknown_or_truncated_headers_fail(self):
        payload = b'\x03SDK\x00Parent native calendar\x00'
        stream = struct.pack('<HHiIIIII', len(payload), 28, 12, 12, 1, 0, 0, 10167) + payload
        filtered = UidLogFilter(10167)
        filtered.feed(stream)
        self.assertEqual(inspect_log(bytes(filtered.selected))['status'], 'FAIL')
        with self.assertRaises(BinaryLogFormatError):
            UidLogFilter(10167).feed(struct.pack('<HH', 20, 24))
        with self.assertRaises(BinaryLogFormatError):
            UidLogFilter(10167).feed(struct.pack('<HH', 5093, 28))
        truncated = UidLogFilter(10167)
        truncated.feed(stream[:-1])
        with self.assertRaises(BinaryLogFormatError):
            truncated.finish()


if __name__ == '__main__':
    unittest.main()
