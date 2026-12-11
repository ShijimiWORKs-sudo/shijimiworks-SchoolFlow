"""Bounded adb reconnect before any app launch; root remains mandatory."""
import json
from pathlib import Path
import re
import subprocess
import time


def transport_closed(raw):
    return bool(re.search(
        rb'unable to connect for root: closed|error: closed|device offline|'
        rb'device [^\n]*not found|no devices/emulators found|connection reset|transport error',
        raw.lower()))


def ensure_root(run=subprocess.run, sleep=time.sleep, attempts=4):
    history = []
    for attempt in range(1, attempts + 1):
        commands = ([('reconnect', ['adb', 'wait-for-device'])] if attempt > 1 else []) + [
            ('root', ['adb', 'root']),
            ('reconnect', ['adb', 'wait-for-device']),
            ('verify-root', ['adb', 'shell', 'id', '-u'])]
        for stage, command in commands:
            try:
                result = run(command, capture_output=True, timeout=10, check=False)
            except subprocess.TimeoutExpired:
                history.append({'attempt': attempt, 'stage': stage, 'result': 'timeout'})
                return {'status': 'FAIL', 'rootConfirmed': False, 'history': history}
            if result.returncode:
                disconnected = transport_closed(result.stdout + result.stderr)
                history.append({'attempt': attempt, 'stage': stage,
                                'result': 'transport-disconnected' if disconnected else 'command-failed',
                                'exitCode': result.returncode})
                if disconnected and attempt < attempts:
                    sleep(1)
                    break
                return {'status': 'FAIL', 'rootConfirmed': False, 'history': history}
            if stage == 'verify-root':
                is_root = result.stdout.strip() == b'0'
                history.append({'attempt': attempt, 'stage': stage,
                                'result': 'root-confirmed' if is_root else 'root-not-confirmed'})
                return {'status': 'PASS' if is_root else 'FAIL', 'rootConfirmed': is_root, 'history': history}
    return {'status': 'FAIL', 'rootConfirmed': False, 'history': history}


def main():
    report = ensure_root()
    out = Path('.local/parent-ui/adb-root-preflight.json')
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=2) + '\n')
    print(f'Prelaunch adb root: {report["status"]}; root confirmed={report["rootConfirmed"]}')
    assert report['status'] == 'PASS', 'Root transport or required uid=0 verification failed before app launch'


if __name__ == '__main__':
    main()
