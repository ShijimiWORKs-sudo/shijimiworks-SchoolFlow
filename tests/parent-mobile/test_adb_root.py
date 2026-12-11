import subprocess
import unittest
from unittest.mock import Mock
from adb_root import ensure_root


def response(stdout=b'', stderr=b'', code=0):
    return subprocess.CompletedProcess([], code, stdout, stderr)


class AdbRootTests(unittest.TestCase):
    def test_initial_root_transport_closure_reconnects_then_requires_uid_zero(self):
        run = Mock(side_effect=[response(stderr=b'adb: unable to connect for root: closed\n', code=1),
                               response(), response(), response(), response(b'0\r\n')])
        sleep = Mock()
        result = ensure_root(run, sleep)
        self.assertEqual(result['status'], 'PASS')
        self.assertTrue(result['rootConfirmed'])
        self.assertEqual(run.call_args_list[1].args[0], ['adb', 'wait-for-device'])
        self.assertEqual(run.call_args_list[-1].args[0], ['adb', 'shell', 'id', '-u'])
        sleep.assert_called_once_with(1)

    def test_root_denial_or_nonzero_uid_does_not_retry(self):
        for outputs in ([response(stderr=b'adbd cannot run as root in production builds', code=1)],
                        [response(), response(), response(b'2000\n')]):
            with self.subTest(length=len(outputs)):
                run, sleep = Mock(side_effect=outputs), Mock()
                result = ensure_root(run, sleep)
                self.assertEqual(result['status'], 'FAIL')
                self.assertFalse(result['rootConfirmed'])
                self.assertEqual(run.call_count, len(outputs))
                sleep.assert_not_called()

    def test_transport_retries_are_bounded(self):
        failure = response(stderr=b'error: closed\n', code=1)
        run, sleep = Mock(return_value=failure), Mock()
        result = ensure_root(run, sleep)
        self.assertEqual(result['status'], 'FAIL')
        self.assertEqual(run.call_count, 4)
        self.assertEqual(sleep.call_count, 3)

    def test_timeout_and_unclassified_errors_fail_without_retry(self):
        for run in (Mock(side_effect=subprocess.TimeoutExpired(['adb', 'root'], 10)),
                    Mock(return_value=response(stderr=b'unexpected error', code=1))):
            sleep = Mock()
            result = ensure_root(run, sleep)
            self.assertEqual(result['status'], 'FAIL')
            self.assertEqual(run.call_count, 1)
            sleep.assert_not_called()


if __name__ == '__main__':
    unittest.main()
