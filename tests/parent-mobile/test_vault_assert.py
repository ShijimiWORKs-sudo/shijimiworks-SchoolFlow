import hashlib
import io
import tarfile
import unittest
from vault_assert import ROOT, STATE_OBJECT, assert_reset, compare_deleted, inspect_archive


def archive(files):
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode='w') as result:
        for name, data in files.items():
            item = tarfile.TarInfo(name)
            item.size = len(data)
            result.addfile(item, io.BytesIO(data))
    return stream.getvalue()


class VaultInspectionTests(unittest.TestCase):
    def setUp(self):
        self.source_id = '00000000-0000-4000-8000-000000000001'
        self.box = b'SFV1' + b'a' * 32 + b'b' * 12 + b'c' * 32
        self.files = {f'{ROOT}/documents/{self.source_id}.marker': b''}
        for suffix in ('original', 'meta', 'ocr.1'):
            name = hashlib.sha256(f'doc.{self.source_id}.{suffix}'.encode()).hexdigest() + '.box'
            self.files[f'{ROOT}/objects/{name}'] = self.box

    def test_encrypted_snapshot_contains_only_counts_and_hashes(self):
        report = inspect_archive(archive(self.files))
        self.assertEqual(report['objectCount'], 3)
        self.assertNotIn(self.source_id, str(report))

    def test_plaintext_sentinels_in_any_no_backup_file_fail(self):
        for text in ('Parent native calendar', '授業参観'):
            with self.subTest(text=text), self.assertRaisesRegex(AssertionError, 'Plaintext'):
                inspect_archive(archive({**self.files, 'unexpected-cache': text.encode('utf-16le')}))

    def test_background_rejects_preview_and_unencrypted_object(self):
        with self.assertRaisesRegex(AssertionError, 'Raw image'):
            inspect_archive(archive({**self.files, f'{ROOT}/previews/test.png': b'\x89PNG\r\n\x1a\n123'}))
        self.assertEqual(inspect_archive(archive({**self.files, f'{ROOT}/previews/test.png': b'\x89PNG\r\n\x1a\n123'}), True)['temporaryCounts']['previews'], 1)
        bad = dict(self.files)
        bad[next(key for key in bad if '/objects/' in key)] = b'not encrypted'
        with self.assertRaisesRegex(AssertionError, 'Unencrypted'):
            inspect_archive(archive(bad))

    def test_other_app_private_caches_are_scanned_without_copying_content(self):
        for name, contents in [('cache/fresco.bin', b'\x89PNG\r\n\x1a\n123'),
                               ('files/source', b'%PDF-1.7 synthetic'),
                               ('cache/photo', b'\xff\xd8\xff\xe0123')]:
            with self.subTest(name=name), self.assertRaisesRegex(AssertionError, 'Raw image'):
                inspect_archive(archive({name: contents}))
        with self.assertRaisesRegex(AssertionError, 'Plaintext'):
            inspect_archive(archive({'shared_prefs/value.xml': b'<value>Parent native calendar</value>'}))
        prefix = {'no_backup/' + name: contents for name, contents in self.files.items()}
        self.assertEqual(inspect_archive(archive(prefix))['privateAreaFileCounts']['no_backup'], 4)

    def test_deletion_and_reset_reject_leftovers(self):
        before = inspect_archive(archive(self.files))
        empty = inspect_archive(archive({}))
        self.assertEqual(compare_deleted(before, empty), 3)
        assert_reset(empty)
        with self.assertRaises(AssertionError):
            compare_deleted(before, before)
        with self.assertRaises(AssertionError):
            assert_reset(before)
        assert_reset(inspect_archive(archive({f'{ROOT}/objects/{STATE_OBJECT}': self.box})))


if __name__ == '__main__':
    unittest.main()
