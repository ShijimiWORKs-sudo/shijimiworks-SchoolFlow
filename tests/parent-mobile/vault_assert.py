"""Inspect only this synthetic test app's vault, in memory; emit counts/hashes only."""
import argparse
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import tarfile
import time

PACKAGE = 'jp.shijimiworks.schoolflow.preview'
ROOT = 'schoolflow-parent-v1'
STATE_OBJECT = hashlib.sha256(b'state.schoolflow.parent.private.v1').hexdigest() + '.box'
SENTINELS = ['Parent native calendar', '授業参観', '参加票', 'schemaVersion', 'acknowledgedIssues']


def inspect_archive(raw, foreground=False):
    assert len(raw) <= 128 * 1024 * 1024, 'Unexpected vault inspection size'
    files = {}
    with tarfile.open(fileobj=io.BytesIO(raw), mode='r:') as archive:
        for member in archive:
            assert member.isdir() or member.isfile(), 'Unexpected vault link/special file'
            if member.isdir():
                continue
            name = PurePosixPath(member.name)
            assert not name.is_absolute() and '..' not in name.parts, 'Unsafe vault path'
            assert member.size <= 32 * 1024 * 1024, 'Unexpected individual vault size'
            contents = archive.extractfile(member).read()
            for sentinel in SENTINELS:
                for encoding in ('utf-8', 'utf-16le', 'utf-16be'):
                    assert sentinel.encode(encoding) not in contents, 'Plaintext synthetic sentinel found'
            files[str(name)] = contents
    objects, markers, temporary = {}, {}, {'staging': 0, 'previews': 0}
    for name, contents in files.items():
        path = PurePosixPath(name)
        if not path.parts or path.parts[0] != ROOT:
            continue  # All no_backup files were scanned for sentinels above.
        assert len(path.parts) == 3, 'Unexpected private vault structure'
        directory, filename = path.parts[1:]
        if directory == 'objects':
            assert re.fullmatch(r'[a-f0-9]{64}\.box', filename), 'Incomplete or unexpected vault object'
            assert len(contents) >= 64 and contents[:4] == b'SFV1', 'Unencrypted vault object'
            assert re.fullmatch(rb'[a-f0-9]{32}', contents[4:36]), 'Invalid encrypted object header'
            objects[filename] = hashlib.sha256(contents).hexdigest()
        elif directory == 'documents':
            assert re.fullmatch(r'[a-f0-9-]{36}\.marker', filename) and not contents, 'Invalid source marker'
            source_id = filename.removesuffix('.marker')
            keys = [f'doc.{source_id}.original', f'doc.{source_id}.meta']
            keys += [f'doc.{source_id}.ocr.{page}' for page in range(1, 51)]
            markers[hashlib.sha256(source_id.encode()).hexdigest()] = [
                hashlib.sha256(key.encode()).hexdigest() + '.box' for key in keys]
        elif directory in temporary:
            temporary[directory] += 1
            assert foreground and directory == 'previews' and contents.startswith(b'\x89PNG\r\n\x1a\n'), 'Temporary plaintext survived background cleanup'
        else:
            raise AssertionError('Unexpected private vault directory')
    if foreground:
        assert temporary['previews'] > 0, 'The visible original must create an actual preview before cleanup'
    else:
        assert sum(temporary.values()) == 0, 'Temporary files remain'
    groups = {key: [name for name in names if name in objects] for key, names in markers.items()}
    return {'status': 'PASS', 'objectCount': len(objects), 'documentCount': len(markers),
            'temporaryCounts': temporary, 'objects': objects, 'documentGroups': groups,
            'allNoBackupFileCount': len(files), 'plaintextSentinelMatches': 0,
            'scope': 'synthetic emulator app no_backup only; ciphertext/header and deletion observation, not key extraction or forensic erasure proof'}


def compare_deleted(before, after):
    removed = set(before['documentGroups']) - set(after['documentGroups'])
    assert len(removed) == 1, 'Expected exactly one explicitly deleted original'
    assert set(after['documentGroups']) < set(before['documentGroups']), 'Unexpected source replacement during deletion'
    removed_objects = before['documentGroups'][removed.pop()]
    assert len(removed_objects) >= 3, 'Original, metadata and OCR must exist before deletion'
    assert not set(removed_objects).intersection(after['objects']), 'Deleted original/OCR ciphertext remains'
    assert before['objectCount'] - after['objectCount'] == len(removed_objects), 'Unexpected object count after deletion'
    return len(removed_objects)


def assert_reset(report):
    assert report['documentCount'] == 0, 'Document markers remain after reset'
    assert set(report['objects']).issubset({STATE_OBJECT}), 'Old encrypted objects remain after reset'
    assert report['objectCount'] <= 1, 'Only an optional empty-state object may remain'


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('phase', choices=['foreground', 'background', 'before-delete', 'after-delete', 'reset'])
    args = parser.parse_args()
    assert subprocess.check_output(['adb', 'shell', 'id', '-u'], text=True).strip() == '0', 'Rooted synthetic emulator required'
    report = None
    for attempt in range(20):
        raw = subprocess.check_output(['adb', 'exec-out', 'tar', '-C', f'/data/user/0/{PACKAGE}/no_backup', '-cf', '-', '.'])
        try:
            report = inspect_archive(raw, foreground=args.phase == 'foreground')
            break
        except AssertionError as error:
            # Allow the actual asynchronous background cleanup to finish;
            # never retry away a plaintext sentinel or encryption-format failure.
            if str(error) != 'Temporary plaintext survived background cleanup' or attempt == 19:
                raise
            time.sleep(1)
    assert report is not None
    out = Path('.local/parent-ui')
    out.mkdir(parents=True, exist_ok=True)
    if args.phase == 'after-delete':
        before = json.loads((out / 'vault-before-delete.json').read_text())
        report['removedObjectCount'] = compare_deleted(before, report)
    if args.phase == 'reset':
        assert_reset(report)
    elif args.phase != 'after-delete':
        assert report['documentCount'] > 0 and report['objectCount'] > 0, 'No persisted source/state was inspected'
    (out / f'vault-{args.phase}.json').write_text(json.dumps(report, indent=2) + '\n')
    print(f'Vault {args.phase}: PASS; encrypted objects={report["objectCount"]}, document markers={report["documentCount"]}')


if __name__ == '__main__':
    main()
