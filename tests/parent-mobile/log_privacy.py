"""Scan every level for the synthetic app UID without persisting log contents."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import selectors
import subprocess
import time
from vault_assert import SENTINELS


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


def watch_log(uid, out):
    stop = out / 'stop-log-watch'
    process = subprocess.Popen(['adb', 'logcat', '-b', 'all', '--uid=' + uid, '-v', 'brief', '*:V'],
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    selector = selectors.DefaultSelector()
    selector.register(process.stdout, selectors.EVENT_READ)
    raw = bytearray()
    started = time.monotonic()
    oversized = False
    requested = False
    try:
        while process.poll() is None:
            if stop.exists():
                requested = True
                break
            for key, _ in selector.select(timeout=.25):
                block = key.fileobj.read1(65536)
                raw.extend(block)
            if len(raw) > 32 * 1024 * 1024:
                oversized = True
                break
    finally:
        selector.close()
        process.terminate()
        try:
            tail, diagnostic = process.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            tail, diagnostic = process.communicate(timeout=5)
        raw.extend(tail)
    report = inspect_log(bytes(raw))
    raw.clear()
    report.update({'continuousCapture': True, 'durationSeconds': round(time.monotonic() - started, 1),
                   'captureComplete': requested and not oversized, 'captureLimitExceeded': oversized,
                   'diagnosticByteCount': len(diagnostic), 'diagnosticSha256': hashlib.sha256(diagnostic).hexdigest()})
    if not report['captureComplete']:
        report['status'] = 'FAIL'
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


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('uid')
    parser.add_argument('--watch', action='store_true')
    args = parser.parse_args()
    assert args.uid.isdecimal(), 'Numeric synthetic app UID required'
    out = Path('.local/parent-ui')
    out.mkdir(parents=True, exist_ok=True)
    report = watch_log(args.uid, out) if args.watch else inspect_log(subprocess.check_output(
        ['adb', 'logcat', '-d', '-b', 'all', '--uid=' + args.uid, '-v', 'brief', '*:V']))
    report['discardedAutomationLogs'] = remove_automation_logs(out)
    (out / 'app-log-privacy.json').write_text(json.dumps(report, indent=2) + '\n')
    print(f'App UID all-level log privacy: {report["status"]}; lines={report["lineCount"]}, synthetic sentinel matches={report["syntheticSentinelMatches"]}')
    assert report['status'] == 'PASS', 'App UID capture incomplete, document content logged, or ML Kit registrar initialization failed'


if __name__ == '__main__':
    main()
