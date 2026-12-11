"""Explicitly corrupt only the synthetic emulator's encrypted state object."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import time
from vault_assert import PACKAGE, ROOT, STATE_OBJECT


def damaged_header(raw):
    assert len(raw) >= 64 and raw.startswith(b'SFV1'), 'Expected encrypted synthetic state missing'
    return b'BAD!' + raw[4:]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('phase', choices=['inject', 'unchanged', 'wait-reset'])
    args = parser.parse_args()
    assert subprocess.check_output(['adb', 'shell', 'getprop', 'ro.kernel.qemu'], text=True).strip() == '1', 'Emulator required'
    assert subprocess.check_output(['adb', 'shell', 'id', '-u'], text=True).strip() == '0', 'Synthetic emulator root required'
    private_root = f'/data/user/0/{PACKAGE}/no_backup/{ROOT}'
    filename = private_root + '/objects/' + STATE_OBJECT
    out = Path('.local/parent-ui/state-corruption.json')
    if args.phase == 'inject':
        subprocess.check_call(['adb', 'shell', 'am', 'force-stop', PACKAGE], stdout=subprocess.DEVNULL)
        raw = subprocess.check_output(['adb', 'exec-out', 'cat', filename])
        changed = damaged_header(raw)
        # The entire destination is a fixed reviewed app-private path, with no
        # user interpolation. The ciphertext goes through stdin, never argv/logs.
        subprocess.run(['adb', 'shell', f'cat > {filename}'], input=changed, check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        assert subprocess.check_output(['adb', 'exec-out', 'cat', filename]) == changed
        out.write_text(json.dumps({'status': 'INJECTED_SYNTHETIC_ONLY', 'originalSha256': hashlib.sha256(raw).hexdigest(),
                                  'corruptSha256': hashlib.sha256(changed).hexdigest(), 'byteCount': len(raw),
                                  'rawContentStored': False, 'physicalDeviceTested': False}, indent=2) + '\n')
    elif args.phase == 'unchanged':
        report = json.loads(out.read_text())
        raw = subprocess.check_output(['adb', 'exec-out', 'cat', filename])
        assert hashlib.sha256(raw).hexdigest() == report['corruptSha256'], 'Corrupt state was changed or automatically reset'
        report.update({'status': 'FAIL_CLOSED_PRESERVED', 'automaticResetObserved': False})
        out.write_text(json.dumps(report, indent=2) + '\n')
    else:
        # Reset may finish asynchronously after the confirmation tap. Do not
        # force-stop until both encrypted objects and document markers are gone.
        for attempt in range(30):
            files = subprocess.check_output(['adb', 'shell', 'find', private_root + '/objects', private_root + '/documents', '-type', 'f'])
            if not files.strip():
                report = json.loads(out.read_text())
                report.update({'status': 'PASS', 'explicitResetRemovedObjectsAndMarkers': True})
                out.write_text(json.dumps(report, indent=2) + '\n')
                break
            assert attempt < 29, 'Explicit reset did not remove corrupted state'
            time.sleep(1)
    print(f'Synthetic encrypted-state {args.phase}: PASS')


if __name__ == '__main__':
    main()
