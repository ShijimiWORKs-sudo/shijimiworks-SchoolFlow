"""Artificial evidence only: exercises the release gate, never an APK/device."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
GATE = ROOT / 'scripts/verify-parent-runtime.py'
SOURCE, TEST_COMMIT, APK_SHA = 'a' * 40, 'b' * 40, 'c' * 64
BUILD_RUN, NATIVE_RUN, REGRESSION_RUN = 101, 202, 303
FLOWS = ['offline', 'calendar-create', 'calendar-update', 'calendar-delete', 'quality',
         'background-preview', 'invalid-input', 'valid-picker', 'camera', 'online',
         'large-text', 'delete-original', 'delete-item', 'corrupt-storage', 'reset', 'reset-restart']


class RuntimeGateTests(unittest.TestCase):
    def setUp(self):
        # TemporaryDirectory removes only this checked, workspace-owned directory.
        owner = ROOT / '.local/parent-release-tests'
        self.assertTrue(owner.resolve().is_relative_to(ROOT.resolve()))
        owner.mkdir(parents=True, exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(prefix='synthetic-', dir=owner)
        self.directory = Path(self.temporary.name).resolve()
        self.assertTrue(self.directory.is_relative_to(owner.resolve()))
        self.addCleanup(self.temporary.cleanup)
        self.sequence = 0
        self.verification = self.directory / 'artificial-verification.json'
        self.write_json(self.verification, {'status': 'PASS', 'source_commit': SOURCE, 'apk_sha256': APK_SHA})
        for api in (30, 36):
            directory = self.directory / f'SchoolFlow-parent-api-{api}-{NATIVE_RUN}'
            directory.mkdir()
            self.write_json(directory / 'provenance.json', {
                'apkSourceCommit': SOURCE, 'testCommit': TEST_COMMIT,
                'buildRun': BUILD_RUN, 'nativeRun': NATIVE_RUN, 'androidApi': api,
                'installedApkSha256': APK_SHA, 'workflowAttempt': 1,
                'applicationSourceIdentical': True, 'probeOnly': False,
                'physicalDeviceTested': False, 'googleSyncTested': False})
            (directory / 'android-api.txt').write_text(str(api), encoding='utf-8')
            (directory / 'cpu-abi.txt').write_text('x86_64', encoding='utf-8')
            self.write_json(directory / 'adb-root-preflight.json', {'status': 'PASS', 'rootConfirmed': True})
            self.write_json(directory / 'adb-stability.json', {
                'status': 'PASS', 'observedConsecutiveSamples': 20, 'reconnectedDuringMonitoring': False})
            for flow in FLOWS:
                (directory / (flow + '.xml')).write_text(
                    '<testsuites><testsuite tests="1" failures="0" time="1">'
                    f'<testcase name="artificial-{flow}" status="SUCCESS"/>'
                    '</testsuite></testsuites>', encoding='utf-8')
            self.write_json(directory / 'network-observation.json', {
                'status': 'PASS', 'onlineValidated': True,
                'traffic': {version: {'packets': 0, 'bytes': 0} for version in ('ipv4', 'ipv6')}})
            self.write_json(directory / 'app-log-privacy.json', {
                'status': 'PASS', 'continuousCapture': True, 'captureComplete': True,
                'lineCount': 1, 'durationSeconds': 60, 'syntheticSentinelMatches': 0,
                'mlKitRegistrarFailureCount': 0, 'rawLogsStored': False,
                'prelaunchReady': True, 'binaryFormatError': False, 'selectedRecordCount': 1})
            for phase, count in [('created', 1), ('updated', 1), ('deleted', 0)]:
                self.write_json(directory / ('calendar-' + phase + '.json'), {'status': 'PASS', 'eventCount': count})
            for phase in ['foreground', 'background', 'before-delete', 'after-delete', 'reset']:
                self.write_json(directory / ('vault-' + phase + '.json'), {
                    'status': 'PASS', 'plaintextSentinelMatches': 0,
                    'temporaryCounts': {'staging': 0, 'previews': 0}, 'rawMediaHeaderCount': 0,
                    'removedObjectCount': 3, 'documentCount': 0, 'objectCount': 1})
            self.write_json(directory / 'state-corruption.json', {
                'status': 'PASS', 'automaticResetObserved': False,
                'explicitResetRemovedObjectsAndMarkers': True})
            for phase in ('before', 'after'):
                (directory / ('gallery-' + phase + '.txt')).write_text('artificial empty gallery\n', encoding='utf-8')
        self.platform = self.directory / f'SchoolFlow-parent-api-36-{NATIVE_RUN}'

    @staticmethod
    def write_json(path, value):
        path.write_text(json.dumps(value), encoding='utf-8')

    @contextmanager
    def changed(self, filename, *, fields=None, text=None, absent=False):
        path = self.platform / filename
        original = path.read_bytes()
        try:
            if absent:
                path.unlink()
            elif fields is not None:
                value = json.loads(original)
                value.update(fields)
                self.write_json(path, value)
            else:
                path.write_text(text, encoding='utf-8')
            yield
        finally:
            path.write_bytes(original)

    def invoke(self, optimized=False):
        self.sequence += 1
        output = self.directory / f'artificial-result-{self.sequence}.json'
        command = [sys.executable, *(['-O'] if optimized else []), str(GATE), str(self.directory),
                   '--run', str(NATIVE_RUN), '--build-run', str(BUILD_RUN),
                   '--regression-run', str(REGRESSION_RUN), '--verification', str(self.verification),
                   '--test-commit', TEST_COMMIT, '--output', str(output)]
        environment = os.environ.copy()
        environment.pop('PYTHONOPTIMIZE', None)
        environment['PYTHONUTF8'] = '1'
        result = subprocess.run(command, cwd=ROOT, env=environment, capture_output=True,
                                text=True, encoding='utf-8', timeout=20)
        return result, output

    def rejected(self, optimized=False):
        result, output = self.invoke(optimized)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertNotIn('PASS: two platforms', result.stdout)
        self.assertFalse(output.exists(), 'A rejected artificial fixture must not create PASS evidence')
        return result

    def test_complete_artificial_evidence_is_accepted(self):
        result, output = self.invoke()
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(output.read_text(encoding='utf-8'))
        self.assertEqual(report['status'], 'PASS')
        self.assertEqual(report['apk_sha256'], APK_SHA)
        self.assertEqual(set(report['platforms']), {'30', '36'})
        self.assertTrue(all(value['flowCount'] == 16 for value in report['platforms'].values()))
        self.assertFalse(report['physical_device_tested'])

    def test_api_or_architecture_mixup_is_rejected(self):
        for filename, change in [('provenance.json', {'fields': {'androidApi': 30}}),
                                 ('android-api.txt', {'text': '30'}), ('cpu-abi.txt', {'text': 'arm64-v8a'})]:
            with self.subTest(filename=filename), self.changed(filename, **change):
                self.rejected()

    def test_different_installed_apk_digest_is_rejected(self):
        with self.changed('provenance.json', fields={'installedApkSha256': 'd' * 64}):
            self.rejected()

    def test_wrong_run_or_source_is_rejected(self):
        for field, value in [('buildRun', 999), ('nativeRun', 999), ('testCommit', 'd' * 40), ('apkSourceCommit', 'e' * 40)]:
            with self.subTest(field=field), self.changed('provenance.json', fields={field: value}):
                self.rejected()

    def test_claimed_test_count_without_executed_case_is_rejected(self):
        with self.changed('offline.xml', text='<testsuites><testsuite tests="1" failures="0"/></testsuites>'):
            self.rejected()

    def test_missing_or_incomplete_monitoring_is_rejected(self):
        changes = [('app-log-privacy.json', {'absent': True}),
                   ('app-log-privacy.json', {'fields': {'captureComplete': False}}),
                   ('app-log-privacy.json', {'fields': {'prelaunchReady': False}}),
                   ('adb-stability.json', {'fields': {'observedConsecutiveSamples': 19}})]
        for filename, change in changes:
            with self.subTest(filename=filename, change=change), self.changed(filename, **change):
                self.rejected()

    def test_outbound_packet_or_missing_online_validation_is_rejected(self):
        for version in ('ipv4', 'ipv6'):
            traffic = {key: {'packets': 0, 'bytes': 0} for key in ('ipv4', 'ipv6')}
            traffic[version] = {'packets': 1, 'bytes': 64}
            with self.subTest(version=version), self.changed('network-observation.json', fields={'traffic': traffic}):
                self.rejected()
        with self.changed('network-observation.json', fields={'onlineValidated': False}):
            self.rejected()

    def test_optimized_python_execution_is_explicitly_rejected(self):
        result = self.rejected(optimized=True)
        self.assertIn('optimized execution is forbidden', result.stderr)


if __name__ == '__main__':
    unittest.main()
