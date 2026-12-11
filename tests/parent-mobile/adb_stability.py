"""Observe a stable rooted transport after device setup, before app launch."""
import json
from pathlib import Path
import subprocess
import time
from adb_root import transport_closed


def observe_stability(run=subprocess.run, sleep=time.sleep, clock=time.monotonic,
                      required=20, deadline_seconds=45):
    started = clock()
    observations = []
    consecutive = 0
    for attempt in range(1, 61):
        if clock() - started >= deadline_seconds:
            break
        stable = True
        for stage, command, expected in (
            ('get-state', ['adb', 'get-state'], b'device'),
            ('verify-root', ['adb', 'shell', 'id', '-u'], b'0')):
            remaining = deadline_seconds - (clock() - started)
            if remaining <= 0:
                stable = False
                observations.append({'attempt': attempt, 'stage': stage, 'result': 'deadline'})
                break
            try:
                response = run(command, capture_output=True, timeout=min(5, remaining), check=False)
            except subprocess.TimeoutExpired:
                observations.append({'attempt': attempt, 'stage': stage, 'result': 'timeout'})
                return result(False, consecutive, required, observations, clock() - started)
            if response.returncode or response.stdout.strip() != expected:
                disconnected = response.returncode != 0 and transport_closed(response.stdout + response.stderr)
                observations.append({'attempt': attempt, 'stage': stage,
                                     'result': 'transport-disconnected' if disconnected else 'verification-failed',
                                     'exitCode': response.returncode})
                if not disconnected:
                    return result(False, consecutive, required, observations, clock() - started)
                stable = False
                break
        consecutive = consecutive + 1 if stable else 0
        if stable:
            observations.append({'attempt': attempt, 'result': 'device-and-root-confirmed'})
        if consecutive >= required:
            return result(True, consecutive, required, observations, clock() - started)
        remaining = deadline_seconds - (clock() - started)
        if remaining > 0:
            sleep(min(1, remaining))
    return result(False, consecutive, required, observations, clock() - started)


def result(passed, consecutive, required, observations, elapsed):
    return {'status': 'PASS' if passed else 'FAIL', 'requiredConsecutiveSamples': required,
            'observedConsecutiveSamples': consecutive, 'durationSeconds': round(elapsed, 2),
            'scope': 'After airplane/Wi-Fi/data/font setup and before app launch or log monitoring',
            'observations': observations, 'reconnectedDuringMonitoring': False}


def main():
    report = observe_stability()
    out = Path('.local/parent-ui/adb-stability.json')
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=2) + '\n')
    print(f'Prelaunch ADB stability: {report["status"]}; consecutive samples={report["observedConsecutiveSamples"]}')
    assert report['status'] == 'PASS', 'Stable device/root transport was not established before app launch'


if __name__ == '__main__':
    main()
