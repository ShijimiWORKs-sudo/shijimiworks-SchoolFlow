"""Scan every level for the synthetic app UID without persisting log contents."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import selectors
import struct
import subprocess
import time
from vault_assert import SENTINELS


def classify_diagnostic(raw):
    """Only fixed labels leave memory, never arbitrary adb/SDK stderr."""
    value = raw.lower()
    for label, pattern in (
        ('adb_device_offline', rb'device offline'),
        ('adb_device_missing', rb'no devices/emulators found|device [^\n]*not found'),
        ('adb_transport_closed', rb'closed|connection reset|transport error'),
        ('unsupported_option', rb'unknown option|unrecognized option|invalid option|unknown argument'),
        ('permission_denied', rb'permission denied|not permitted|not allowed'),
        ('logcat_unexpected_eof', rb'unexpected eof'),
        ('logcat_buffer_error', rb'failed to (?:open|read|get).*log|unable to open log'),
    ):
        if re.search(pattern, value):
            return label
    return 'none' if not raw else 'unclassified'


def diagnostic_summary(raw, exit_code):
    return {'diagnosticCategory': classify_diagnostic(raw), 'readerExitCode': exit_code,
            'diagnosticByteCount': len(raw), 'diagnosticSha256': hashlib.sha256(raw).hexdigest()}


def retry_before_launch(attempt, became_ready, category):
    return (attempt < 3 and not became_ready and category in {
        'adb_device_offline', 'adb_device_missing', 'adb_transport_closed'})


class BinaryLogFormatError(ValueError):
    pass


class UidLogFilter:
    """Android logger_entry (v4 layout): 28-byte LE header, UID at byte 24.

    API30 lacks logcat --uid. Binary records retain UID across process changes;
    unrelated payloads are discarded in memory without printing or storing them.
    Unknown record versions fail closed instead of guessing an attribution.
    """
    def __init__(self, uid):
        self.uid = int(uid)
        self.pending = bytearray()
        self.selected = bytearray()
        self.selected_records = 0
        self.other_records = 0

    def feed(self, block):
        self.pending.extend(block)
        while len(self.pending) >= 4:
            length, header_size = struct.unpack_from('<HH', self.pending)
            if header_size != 28 or not 1 <= length <= 5120 - 28:
                raise BinaryLogFormatError('Unsupported binary log header')
            record_size = header_size + length
            if len(self.pending) < record_size:
                break
            uid = struct.unpack_from('<I', self.pending, 24)[0]
            if uid == self.uid:
                payload = self.pending[header_size:record_size]
                buffer_id = struct.unpack_from('<I', self.pending, 20)[0]
                # Text log priorities 2..7 map to V..F. Retain all bytes for
                # sentinel checks, including binary/event buffer payloads.
                level = ({2: b'V', 3: b'D', 4: b'I', 5: b'W', 6: b'E', 7: b'F'}.get(payload[0], b'?')
                         if buffer_id not in {2, 5, 6} else b'?')
                self.selected.extend(level + b'/' + payload + b'\n')
                self.selected_records += 1
            else:
                self.other_records += 1
            del self.pending[:record_size]

    def finish(self):
        if self.pending:
            raise BinaryLogFormatError('Truncated binary log record')


def inspect_log(raw):
    variants = []
    for sentinel in SENTINELS:
        variants.extend([sentinel.encode('utf-8'), json.dumps(sentinel, ensure_ascii=True)[1:-1].encode()])
    matches = sum(raw.count(value) for value in set(variants))
    registrar_failures = raw.count(b'Could not instantiate com.google.mlkit.')
    levels = {level: len(re.findall(rb'^' + level.encode() + rb'[/\s]', raw, re.M)) for level in 'VDIWEFA'}
    return {'status': 'FAIL' if matches or registrar_failures else 'PASS', 'syntheticSentinelMatches': matches,
            'mlKitRegistrarFailureCount': registrar_failures,
            'byteCount': len(raw), 'lineCount': len(raw.splitlines()), 'sha256': hashlib.sha256(raw).hexdigest(),
            'levelCounts': levels, 'rawLogsStored': False, 'scope': 'all logcat buffers/levels filtered to app UID since prelaunch clear; other UIDs excluded'}


def capture_once(uid, out):
    stop = out / 'stop-log-watch'
    process = subprocess.Popen(['adb', 'logcat', '-B', '-b', 'all', '*:V'],
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    selector = selectors.DefaultSelector()
    selector.register(process.stdout, selectors.EVENT_READ)
    filtered = UidLogFilter(uid)
    started = time.monotonic()
    oversized = False
    requested = False
    ready = False
    format_error = False
    try:
        while process.poll() is None:
            if stop.exists():
                requested = True
                break
            for key, _ in selector.select(timeout=.25):
                block = key.fileobj.read1(65536)
                filtered.feed(block)
            if len(filtered.selected) > 32 * 1024 * 1024:
                oversized = True
                break
            if (not ready and process.poll() is None and time.monotonic() - started >= 2
                    and filtered.selected_records + filtered.other_records > 0):
                # The shell runner waits for this before launching the app.
                (out / 'log-watch-ready').write_text('ready\n')
                ready = True
    except BinaryLogFormatError:
        format_error = True
    finally:
        selector.close()
        process.terminate()
        try:
            tail, diagnostic = process.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            tail, diagnostic = process.communicate(timeout=5)
        if not format_error:
            try:
                filtered.feed(tail)
                filtered.finish()
            except BinaryLogFormatError:
                format_error = True
    report = inspect_log(bytes(filtered.selected))
    filtered.selected.clear()
    filtered.pending.clear()
    report.update({'continuousCapture': True, 'durationSeconds': round(time.monotonic() - started, 1),
                   'captureComplete': requested and ready and not oversized and not format_error,
                   'captureLimitExceeded': oversized, 'binaryFormatError': format_error,
                   'uidFilter': 'logger_entry_v4 header UID in memory; no PID-only attribution',
                   'selectedRecordCount': filtered.selected_records, 'discardedOtherUidRecordCount': filtered.other_records,
                   'prelaunchReady': ready, **diagnostic_summary(diagnostic, process.returncode)})
    if not report['captureComplete']:
        report['status'] = 'FAIL'
    return report


def snapshot_log(uid):
    filtered = UidLogFilter(uid)
    raw = subprocess.check_output(['adb', 'logcat', '-d', '-B', '-b', 'all', '*:V'])
    filtered.feed(raw)
    filtered.finish()
    report = inspect_log(bytes(filtered.selected))
    report.update({'continuousCapture': False, 'captureComplete': False,
                   'status': 'FAIL', 'reason': 'Snapshot does not prove continuous prelaunch capture'})
    return report


def watch_log(uid, out):
    attempts = []
    for attempt in range(1, 4):
        report = capture_once(uid, out)
        attempts.append({key: report[key] for key in (
            'prelaunchReady', 'durationSeconds', 'diagnosticCategory', 'readerExitCode',
            'diagnosticByteCount', 'diagnosticSha256')})
        if not retry_before_launch(attempt, report['prelaunchReady'], report['diagnosticCategory']):
            break
        # Retry transport startup only while the app has never been launched.
        # Once ready, any log gap fails; there is no silent mid-test reconnect.
        time.sleep(1)
    report['startupAttempts'] = attempts
    return report


def remove_automation_logs(out):
    """Maestro records its own accessibility/debug log; keep hashes, not text."""
    removed = []
    resolved = out.resolve()
    for path in out.rglob('*logcat*.txt'):
        target = path.resolve()
        assert target.is_relative_to(resolved) and target.is_file(), 'Unexpected automation log path'
        raw = target.read_bytes()
        removed.append({'byteCount': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()})
        target.unlink()
    return removed


def scrub_saved_report(out):
    removed = remove_automation_logs(out)
    path = out / 'app-log-privacy.json'
    report = json.loads(path.read_text()) if path.exists() else {
        'status': 'FAIL', 'captureComplete': False, 'reason': 'Log watcher did not produce a report'}
    report['discardedAutomationLogs'] = report.get('discardedAutomationLogs', []) + removed
    path.write_text(json.dumps(report, indent=2) + '\n')
    return report


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('uid', nargs='?')
    parser.add_argument('--watch', action='store_true')
    parser.add_argument('--scrub-only', action='store_true')
    args = parser.parse_args()
    out = Path('.local/parent-ui')
    out.mkdir(parents=True, exist_ok=True)
    if args.scrub_only:
        report = scrub_saved_report(out)
        print(f'Automation log scrub completed; capture status remains {report["status"]}')
        return
    assert args.uid and args.uid.isdecimal(), 'Numeric synthetic app UID required'
    report = watch_log(args.uid, out) if args.watch else snapshot_log(args.uid)
    report['discardedAutomationLogs'] = remove_automation_logs(out)
    (out / 'app-log-privacy.json').write_text(json.dumps(report, indent=2) + '\n')
    print(f'App UID all-level log privacy: {report["status"]}; lines={report["lineCount"]}, synthetic sentinel matches={report["syntheticSentinelMatches"]}')
    assert report['status'] == 'PASS', 'App UID capture incomplete, document content logged, or ML Kit registrar initialization failed'


if __name__ == '__main__':
    main()
