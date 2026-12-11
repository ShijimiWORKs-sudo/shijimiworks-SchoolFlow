import unittest
from corrupt_state import damaged_header


class CorruptFixtureTests(unittest.TestCase):
    def test_only_expected_encrypted_header_is_changed(self):
        raw = b'SFV1' + b'a' * 100
        self.assertEqual(damaged_header(raw), b'BAD!' + raw[4:])
        with self.assertRaises(AssertionError):
            damaged_header(b'not an encrypted state')


if __name__ == '__main__':
    unittest.main()
