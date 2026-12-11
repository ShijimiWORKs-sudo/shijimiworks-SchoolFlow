import subprocess
import unittest
from adb_stability import observe_stability


class AdbStabilityTests(unittest.TestCase):
    def observe(self, run, required=3, deadline=8):
        now = [0]
        def sleep(seconds):
            now[0] += seconds
        return observe_stability(run, sleep, lambda: now[0], required, deadline)

    @staticmethod
    def healthy(command, **kwargs):
        return subprocess.CompletedProcess(command, 0, b'device\n' if command[1] == 'get-state' else b'0\n', b'')

    def test_requires_consecutive_root_and_device_roundtrips(self):
        report = self.observe(self.healthy)
        self.assertEqual(report['status'], 'PASS')
        self.assertEqual(report['observedConsecutiveSamples'], 3)
        self.assertEqual(report['durationSeconds'], 2)

    def test_transport_gap_restarts_observation_before_monitoring_only(self):
        calls = [0]
        def run(command, **kwargs):
            calls[0] += 1
            if calls[0] == 3:
                return subprocess.CompletedProcess(command, 1, b'', b'error: device offline')
            return self.healthy(command, **kwargs)
        report = self.observe(run)
        self.assertEqual(report['status'], 'PASS')
        self.assertEqual(report['durationSeconds'], 4)
        self.assertFalse(report['reconnectedDuringMonitoring'])

    def test_nonroot_and_unknown_errors_fail_immediately(self):
        for stdout, code in [(b'2000\n', 0), (b'unknown', 1)]:
            def run(command, **kwargs):
                if command[1] == 'get-state':
                    return self.healthy(command, **kwargs)
                return subprocess.CompletedProcess(command, code, stdout, b'')
            report = self.observe(run)
            self.assertEqual(report['status'], 'FAIL')
            self.assertEqual(report['durationSeconds'], 0)

    def test_persistent_transport_failure_is_bounded(self):
        report = self.observe(lambda command, **kwargs: subprocess.CompletedProcess(command, 1, b'', b'error: closed'))
        self.assertEqual(report['status'], 'FAIL')
        self.assertEqual(report['durationSeconds'], 8)
        self.assertEqual(report['observedConsecutiveSamples'], 0)


if __name__ == '__main__':
    unittest.main()
