// Runs only as a short-lived child process, without application credentials.
import sharp from 'sharp';
import { createHash } from 'node:crypto';
sharp.cache(false);
sharp.concurrency(1);
const MAX_PIXELS = 25_000_000;
const fail = code => { throw Object.assign(new Error(code), { safeCode: code }); };
let input = '';
for await (const part of process.stdin) { input += part.toString(); if (input.length > 28_000_000) fail('UPLOAD_SIZE_LIMIT'); }
try {
  const { inputs, selections } = JSON.parse(input);
  const source_page_counts = {};
  const decoded = new Map();
  for (const file of inputs) {
    const bytes = Buffer.from(file.bytes, 'base64');
    if (file.declared_mime === 'application/pdf') {
      // PDF.js reads only supplied data. It does not execute document JavaScript or fetch external URLs.
      const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
      let document, loadingTask;
      try {
        loadingTask = pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: false, disableFontFace: true, useWorkerFetch: false, maxImageSize: MAX_PIXELS, stopAtErrors: true, verbosity: 0 });
        document = await loadingTask.promise;
      } catch (error) { fail(error.name === 'PasswordException' ? 'ENCRYPTED_PDF' : 'CORRUPT_PDF'); }
      if (document.numPages > 50) fail('PDF_PAGE_LIMIT');
      source_page_counts[file.file_key] = document.numPages;
      decoded.set(file.file_key, { document, loadingTask });
    } else {
      let metadata;
      try { metadata = await sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: 'warning', sequentialRead: true }).metadata(); }
      catch (error) { fail(/pixel limit/i.test(error.message) ? 'IMAGE_PIXEL_LIMIT' : 'CORRUPT_IMAGE'); }
      if (!metadata.width || !metadata.height || metadata.width * metadata.height > MAX_PIXELS) fail('IMAGE_PIXEL_LIMIT');
      if (metadata.pages && metadata.pages > 1) fail('ANIMATED_IMAGE_UNSUPPORTED');
      source_page_counts[file.file_key] = 1; decoded.set(file.file_key, { bytes });
    }
  }
  const pages = []; let totalBytes = 0;
  for (const [index, selection] of selections.entries()) {
    if (selection.source_page_number > source_page_counts[selection.file_key]) fail('INVALID_SELECTION');
    const source = decoded.get(selection.file_key);
    let png;
    if (source.document) {
      const page = await source.document.getPage(selection.source_page_number);
      const viewport = page.getViewport({ scale: 2, rotation: ((page.rotate || 0) + selection.rotation) % 360 });
      const width = Math.ceil(viewport.width), height = Math.ceil(viewport.height);
      if (width * height > MAX_PIXELS || width < 1 || height < 1) fail('IMAGE_PIXEL_LIMIT');
      const { createCanvas } = await import('@napi-rs/canvas');
      const canvas = createCanvas(width, height);
      await page.render({ canvasContext: canvas.getContext('2d'), canvas, viewport, background: '#ffffff' }).promise;
      png = canvas.toBuffer('image/png'); page.cleanup();
    } else {
      png = await sharp(source.bytes, { limitInputPixels: MAX_PIXELS, failOn: 'warning', sequentialRead: true }).autoOrient().rotate(selection.rotation).png().toBuffer();
    }
    totalBytes += png.length;
    if (totalBytes > 70_000_000 || png.length > 20_000_000) fail('NORMALIZED_SIZE_LIMIT');
    const meta = await sharp(png).metadata();
    pages.push({ ...selection, page_number: index + 1, width: meta.width, height: meta.height, sha256: createHash('sha256').update(png).digest('hex'), mime_type: 'image/png', bytes: png.toString('base64') });
  }
  for (const source of decoded.values()) if (source.loadingTask) await source.loadingTask.destroy();
  process.stdout.write(JSON.stringify({ pages, source_page_counts }));
} catch (error) {
  process.stdout.write(JSON.stringify({ error: error.safeCode || 'CORRUPT_MEDIA' })); process.exitCode = 1;
}
