"""Only synthetic local parser fixtures; creates no real school document."""
from pathlib import Path
from pypdf import PdfReader, PdfWriter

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
print('Prepared 3 synthetic invalid-input fixtures; encrypted fixture validated.')
