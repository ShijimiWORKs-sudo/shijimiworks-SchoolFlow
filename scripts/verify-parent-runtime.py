"""Fail closed unless both signed-APK emulator evidence sets are complete."""
import argparse
import hashlib
import json
from pathlib import Path
import xml.etree.ElementTree as ET

FLOWS = ['offline', 'calendar-create', 'calendar-update', 'calendar-delete', 'quality',
         'background-preview', 'invalid-input', 'valid-picker', 'camera', 'online',
         'large-text', 'delete-original', 'delete-item', 'corrupt-storage', 'reset', 'reset-restart']


def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def inspect(directory, source, test_commit):
    provenance = read(directory / 'provenance.json')
    assert provenance['apkSourceCommit'] == source and provenance['testCommit'] == test_commit
    assert provenance['applicationSourceIdentical'] is True and provenance['probeOnly'] is False
    assert provenance['physicalDeviceTested'] is False and provenance['googleSyncTested'] is False
    durations = {}
    for flow in FLOWS:
        root = ET.parse(directory / (flow + '.xml')).getroot()
        suites = list(root.iter('testsuite'))
        assert suites and sum(int(s.attrib.get('tests', 0)) for s in suites) > 0, flow
        assert not list(root.iter('failure')) and not list(root.iter('error')) and not list(root.iter('skipped')), flow
        for suite in suites:
            assert all(int(suite.attrib.get(key, 0)) == 0 for key in ('failures', 'errors', 'skipped', 'disabled')), flow
        durations[flow] = round(sum(float(s.attrib.get('time', 0)) for s in suites), 3)
    network = read(directory / 'network-observation.json')
    assert network['status'] == 'PASS' and network['onlineValidated'] is True
    for version in ['ipv4', 'ipv6']:
        assert network['traffic'][version] == {'packets': 0, 'bytes': 0}
    logging = read(directory / 'app-log-privacy.json')
    assert logging['status'] == 'PASS' and logging['continuousCapture'] and logging['captureComplete']
    assert logging['lineCount'] > 0 and logging['durationSeconds'] >= 60
    assert logging['syntheticSentinelMatches'] == 0 and logging['mlKitRegistrarFailureCount'] == 0
    assert logging['rawLogsStored'] is False
    for phase, count in [('created', 1), ('updated', 1), ('deleted', 0)]:
        calendar = read(directory / ('calendar-' + phase + '.json'))
        assert calendar['status'] == 'PASS' and calendar['eventCount'] == count
    for phase in ['foreground', 'background', 'before-delete', 'after-delete', 'reset']:
        vault = read(directory / ('vault-' + phase + '.json'))
        assert vault['status'] == 'PASS' and vault['plaintextSentinelMatches'] == 0
        if phase != 'foreground':
            assert sum(vault['temporaryCounts'].values()) == 0 and vault['rawMediaHeaderCount'] == 0
        if phase == 'after-delete':
            assert vault['removedObjectCount'] >= 3
        if phase == 'reset':
            assert vault['documentCount'] == 0 and vault['objectCount'] <= 1
    corruption = read(directory / 'state-corruption.json')
    assert corruption['status'] == 'PASS' and corruption['automaticResetObserved'] is False
    assert corruption['explicitResetRemovedObjectsAndMarkers'] is True
    assert (directory / 'gallery-before.txt').read_bytes() == (directory / 'gallery-after.txt').read_bytes()
    return {'status': 'PASS', 'flowCount': len(FLOWS), 'flowSeconds': durations,
            'network': network, 'logLineCount': logging['lineCount'], 'logCaptureSeconds': logging['durationSeconds'],
            'evidenceSha256': {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(directory.iterdir())
                               if p.is_file() and p.suffix in ('.json', '.xml', '.txt')}}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('artifacts', type=Path)
    parser.add_argument('--run', type=int, required=True)
    parser.add_argument('--regression-run', type=int, required=True)
    parser.add_argument('--verification', type=Path, required=True)
    parser.add_argument('--test-commit', required=True)
    parser.add_argument('--output', type=Path, default=Path('docs/test-logs/parent-beta/release-gate.json'))
    args = parser.parse_args()
    apk = read(args.verification)
    assert apk['status'] == 'PASS'
    platforms = {str(api): inspect(args.artifacts / f'SchoolFlow-parent-api-{api}-{args.run}', apk['source_commit'], args.test_commit)
                 for api in (30, 36)}
    report = {'status': 'PASS', 'real_document_safety_gate': 'PASS', 'application_source_identical': True,
              'source_commit': apk['source_commit'], 'apk_sha256': apk['apk_sha256'],
              'native_run': args.run, 'native_test_commit': args.test_commit, 'regression_run': args.regression_run,
              'platforms': platforms, 'scope': 'Developer synthetic tests on API30/36 x86_64 signed release emulators',
              'physical_device_tested': False, 'family_google_line_sync_tested': False,
              'limitations': ['No real school documents or owner accounts used', 'App UID network counters exclude OS/other UIDs',
                              'Physical backup/transfer and iPhone execution are not verified', 'Safety gate permits controlled parent beta, not store general release']}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'PASS: two platforms, {len(FLOWS)} flows each, complete privacy/storage/calendar evidence')


if __name__ == '__main__':
    main()
