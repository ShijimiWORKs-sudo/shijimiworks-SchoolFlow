"""Only synthetic local parser fixtures; creates no real school document."""
from pathlib import Path
from pypdf import PdfReader, PdfWriter
import shutil
import struct
import zlib

out = Path('.local/parent-test-inputs')
out.mkdir(parents=True, exist_ok=True)
(out / 'SchoolFlow-invalid-corrupt.pdf').write_bytes(b'%PDF-1.7\nSchoolFlow synthetic corrupt document\n%%EOF')
with (out / 'SchoolFlow-invalid-large.pdf').open('wb') as stream:
    stream.write(b'%PDF-1.7\n')
    stream.write(b'0' * (21 * 1024 * 1024))
writer = PdfWriter()
writer.add_blank_page(width=300, height=300)
writer.add_metadata({'/Title': 'SchoolFlow synthetic encrypted test'})
writer.encrypt('synthetic-password-only', algorithm='RC4-128')
filename = out / 'SchoolFlow-invalid-encrypted.pdf'
with filename.open('wb') as stream:
    writer.write(stream)
reader = PdfReader(filename)
assert reader.is_encrypted
assert reader.decrypt('synthetic-password-only')
assert len(reader.pages) == 1
assert (out / 'SchoolFlow-invalid-large.pdf').stat().st_size > 20 * 1024 * 1024
pages = PdfWriter()
for _ in range(51):
    pages.add_blank_page(width=300, height=300)
with (out / 'SchoolFlow-invalid-pages.pdf').open('wb') as stream:
    pages.write(stream)
assert len(PdfReader(out / 'SchoolFlow-invalid-pages.pdf').pages) == 51
huge = PdfWriter()
huge.add_blank_page(width=100000, height=100000)
with (out / 'SchoolFlow-invalid-mediabox.pdf').open('wb') as stream:
    huge.write(stream)
assert float(PdfReader(out / 'SchoolFlow-invalid-mediabox.pdf').pages[0].mediabox.width) == 100000


def chunk(kind, payload):
    return struct.pack('>I', len(payload)) + kind + payload + struct.pack('>I', zlib.crc32(kind + payload) & 0xffffffff)


# A valid grayscale PNG with 36 million pixels, compressed well below 20 MiB.
# This exercises decoded-pixel limits independently of the file-size limit.
compressor = zlib.compressobj()
row = b'\x00' + b'\xff' * 6000
compressed = b''.join(compressor.compress(row) for _ in range(6000)) + compressor.flush()
png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 6000, 6000, 8, 0, 0, 0, 0))
png += chunk(b'IDAT', compressed) + chunk(b'IEND', b'')
(out / 'SchoolFlow-invalid-pixels.png').write_bytes(png)
assert len(png) < 20 * 1024 * 1024 and len(zlib.decompress(compressed)) == 6001 * 6000
for extension in ('jpg', 'pdf'):
    shutil.copyfile(Path('apps/mobile/assets/parent-test') / f'parent-notice.{extension}',
                    out / f'SchoolFlow-local-notice.{extension}')
print('Prepared 6 synthetic bounds/parser fixtures and 2 valid local-picker fixtures; structures validated.')
