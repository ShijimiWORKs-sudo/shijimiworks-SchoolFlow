import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { detectMime, normalizeImport, type AllowedMime } from '../../services/api/src/ingest.js';
import { FilePrivateStorage, bytesInput } from '../../services/api/src/storage.js';

const fixtures = new URL('../fixtures/', import.meta.url);
const file = async (name: string, mime: AllowedMime) => { const bytes = await readFile(new URL(name,fixtures)); return { file_key: randomUUID(), bytes, declared_mime: mime, declared_bytes: bytes.length }; };
const selected = (file_key: string, source_page_number = 1) => [{ file_key, source_page_number, rotation: 0 as const }];
test('JPEG and PNG decode to metadata-free selected PNG pages', async () => {
  const jpg = await file('synthetic-notice.jpg','image/jpeg'), png = await file('synthetic-notice.png','image/png');
  const result = await normalizeImport([jpg,png],[...selected(jpg.file_key),{...selected(png.file_key)[0],rotation:90}]);
  assert.equal(result.pages.length,2); assert.equal(result.pages[0].page_number,1); assert.equal(result.pages[1].page_number,2);
  assert.equal(result.pages[1].width,1200); assert.equal(result.pages[1].height,900);
  const metadata = await sharp(result.pages[0].bytes).metadata(); assert.equal(metadata.exif,undefined); assert.equal(metadata.format,'png');
});
test('3-page PDF renders only selected source pages, in selected order', async () => {
  const pdf = await file('synthetic-notice.pdf','application/pdf');
  const result = await normalizeImport([pdf],[{...selected(pdf.file_key,2)[0],rotation:90},...selected(pdf.file_key,1)]);
  assert.equal(result.source_page_counts[pdf.file_key],3); assert.deepEqual(result.pages.map(p=>p.source_page_number),[2,1]);
  assert.deepEqual(result.pages.map(p=>p.page_number),[1,2]); assert.equal(result.pages[0].width,1200); assert.equal(result.pages[0].height,900);
  assert.notEqual(result.pages[0].sha256,result.pages[1].sha256);
  await assert.rejects(normalizeImport([pdf],selected(pdf.file_key,4)),/INVALID_SELECTION/);
  const ten=await PDFDocument.create();for(let i=0;i<10;i++)ten.addPage([100+i,100]);const tenBytes=Buffer.from(await ten.save());
  const tenResult=await normalizeImport([{...pdf,bytes:tenBytes,declared_bytes:tenBytes.length}],[2,5,10].map(n=>selected(pdf.file_key,n)[0]));
  assert.equal(tenResult.source_page_counts[pdf.file_key],10);assert.deepEqual(tenResult.pages.map(p=>p.source_page_number),[2,5,10]);assert.deepEqual(tenResult.pages.map(p=>p.page_number),[1,2,3]);
});
test('content signatures and declared bytes reject spoofing, corrupt media, mixed formats and excess selection', async () => {
  const png=await file('synthetic-notice.png','image/png'),pdf=await file('synthetic-notice.pdf','application/pdf');
  assert.throws(()=>detectMime(Buffer.from('not image')),/UNSUPPORTED_FORMAT/);
  await assert.rejects(normalizeImport([{...png,declared_mime:'image/jpeg'}],selected(png.file_key)),/MIME_MISMATCH/);
  await assert.rejects(normalizeImport([{...png,declared_bytes:1}],selected(png.file_key)),/UPLOAD_SIZE_MISMATCH/);
  await assert.rejects(normalizeImport([png,pdf],selected(pdf.file_key)),/MIXED_FORMATS/);
  await assert.rejects(normalizeImport([png],[...selected(png.file_key),...selected(png.file_key)]),/DUPLICATE_SELECTION/);
  await assert.rejects(normalizeImport([pdf],Array.from({length:6},(_,i)=>selected(pdf.file_key,i+1)[0])),/SELECTION_COUNT/);
  const corrupt = Buffer.from('%PDF-broken');
  await assert.rejects(normalizeImport([{...pdf,bytes:corrupt,declared_bytes:corrupt.length}],selected(pdf.file_key)),/CORRUPT_PDF/);
  const damaged = png.bytes.subarray(0,15);
  await assert.rejects(normalizeImport([{...png,bytes:damaged,declared_bytes:damaged.length}],selected(png.file_key)),/CORRUPT_IMAGE/);
});
test('20MB, 25MP, 50-page limits are server-enforced', async () => {
  const png = await file('synthetic-notice.png','image/png');
  const bytes = Buffer.alloc(20_000_001);
  await assert.rejects(normalizeImport([{...png,bytes,declared_bytes:bytes.length}],selected(png.file_key)),/UPLOAD_SIZE_LIMIT/);
  const huge=await sharp({create:{width:5001,height:5000,channels:3,background:'white'}}).png().toBuffer();
  await assert.rejects(normalizeImport([{...png,bytes:huge,declared_bytes:huge.length}],selected(png.file_key)),/IMAGE_PIXEL_LIMIT/);
  const doc=await PDFDocument.create(); for(let i=0;i<51;i++)doc.addPage([10,10]);const pdf=Buffer.from(await doc.save());
  await assert.rejects(normalizeImport([{...png,bytes:pdf,declared_bytes:pdf.length,declared_mime:'application/pdf'}],selected(png.file_key)),/PDF_PAGE_LIMIT/);
});
test('encrypted PDF fails explicitly before rendering or provider access', async () => {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>',
    `<< /Filter /Standard /V 1 /R 2 /Length 40 /P -4 /O <${'00'.repeat(32)}> /U <${'00'.repeat(32)}> >>`,
  ];
  let text='%PDF-1.4\n';const offsets=[0];
  objects.forEach((o,i)=>{offsets.push(Buffer.byteLength(text));text+=`${i+1} 0 obj\n${o}\nendobj\n`;});
  const xref=Buffer.byteLength(text);text+=`xref\n0 5\n0000000000 65535 f \n${offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size 5 /Root 1 0 R /Encrypt 4 0 R /ID [<${'11'.repeat(16)}> <${'11'.repeat(16)}>] >>\nstartxref\n${xref}\n%%EOF`;
  const bytes=Buffer.from(text);const key=randomUUID();
  await assert.rejects(normalizeImport([{file_key:key,bytes,declared_bytes:bytes.length,declared_mime:'application/pdf'}],selected(key)),/ENCRYPTED_PDF/);
});
test('private storage streams enforce exact length and immutable objects; deletion includes unregistered objects', async () => {
  const directory=await mkdtemp(join(tmpdir(),'schoolflow-storage-'));const storage=new FilePrivateStorage(directory),document=randomUUID(),key=`raw/${document}/${randomUUID()}`;
  try {
    await assert.rejects(storage.put(key,bytesInput(Buffer.from('1234')),3),/UPLOAD_SIZE_MISMATCH/);assert.equal(await storage.exists(key),false);
    const value=await storage.put(key,bytesInput(Buffer.from('abc')),3);assert.equal(value.byte_size,3);
    await assert.rejects(storage.put(key,bytesInput(Buffer.from('xyz')),3),/OBJECT_ALREADY_EXISTS/);assert.equal((await storage.get(key)).toString(),'abc');
    await assert.rejects(storage.get('../secret'),/INVALID_OBJECT_KEY/);
    const orphan=`pages/${document}/${randomUUID()}.png`;await storage.put(orphan,bytesInput(Buffer.from('png')),3);
    await storage.removeRawDocument(document);assert.equal(await storage.exists(key),false);assert.equal(await storage.exists(orphan),true);
    await storage.removeDocument(document);assert.equal(await storage.exists(key),false);assert.equal(await storage.exists(orphan),false);
  } finally {await rm(directory,{recursive:true,force:true});}
});
test('stalled upload producer is stopped by the communication deadline',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'schoolflow-stall-'));const storage=new FilePrivateStorage(directory);const key=`raw/${randomUUID()}/${randomUUID()}`;
  const input:AsyncIterable<Uint8Array>={[Symbol.asyncIterator](){return{next:()=>new Promise(()=>{})};}};
  const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),20);
  try{await assert.rejects(storage.put(key,input,3,controller.signal),/UPLOAD_TIMEOUT/);assert.equal(await storage.exists(key),false);}
  finally{clearTimeout(timer);await rm(directory,{recursive:true,force:true});}
});
