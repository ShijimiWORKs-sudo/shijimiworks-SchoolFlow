import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export type AllowedMime = 'image/jpeg' | 'image/png' | 'application/pdf';
export interface UploadInput { file_key: string; bytes: Buffer; declared_mime: AllowedMime; declared_bytes: number }
export interface PageSelection { file_key: string; source_page_number: number; rotation: 0 | 90 | 180 | 270 }
export interface NormalizedPage extends PageSelection { page_number: number; width: number; height: number; sha256: string; mime_type: 'image/png'; bytes: Buffer }
export interface NormalizedImport { pages: NormalizedPage[]; source_page_counts: Record<string, number>; content_sha256: string; selection_sha256: string }
export class IngestError extends Error {
  constructor(public readonly code: string) { super(code); this.name = 'IngestError'; }
}
export function detectMime(bytes: Uint8Array): AllowedMime {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (b.length >= 3 && b[0] === 255 && b[1] === 216 && b[2] === 255) return 'image/jpeg';
  if (b.length >= 5 && b.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  throw new IngestError('UNSUPPORTED_FORMAT');
}
function validate(inputs: UploadInput[], selections: PageSelection[]) {
  if (!inputs.length || inputs.length > 5 || new Set(inputs.map(f => f.file_key)).size !== inputs.length) throw new IngestError('FILE_COUNT');
  if (inputs.reduce((sum, f) => sum + f.bytes.byteLength, 0) > 20_000_000) throw new IngestError('UPLOAD_SIZE_LIMIT');
  let pdfCount = 0;
  for (const f of inputs) {
    if (!/^[a-f0-9-]{36}$/.test(f.file_key) || f.bytes.byteLength < 1 || f.declared_bytes !== f.bytes.byteLength) throw new IngestError('UPLOAD_SIZE_MISMATCH');
    const mime = detectMime(f.bytes);
    if (mime !== f.declared_mime) throw new IngestError('MIME_MISMATCH');
    if (mime === 'application/pdf') pdfCount++;
  }
  if (pdfCount && (pdfCount !== 1 || inputs.length !== 1)) throw new IngestError('MIXED_FORMATS');
  if (!selections.length || selections.length > 5) throw new IngestError('SELECTION_COUNT');
  const keys = new Set<string>();
  for (const selection of selections) {
    if (!inputs.some(f => f.file_key === selection.file_key) || !Number.isInteger(selection.source_page_number) || selection.source_page_number < 1 || selection.source_page_number > 50 || ![0,90,180,270].includes(selection.rotation)) throw new IngestError('INVALID_SELECTION');
    const key = `${selection.file_key}:${selection.source_page_number}`;
    if (keys.has(key)) throw new IngestError('DUPLICATE_SELECTION'); keys.add(key);
  }
}

/** Parse in a separate process. Only bytes and selected page indices cross the boundary; never client paths/URLs. */
export async function normalizeImport(inputs: UploadInput[], selections: PageSelection[], signal?: AbortSignal): Promise<NormalizedImport> {
  validate(inputs, selections);
  const helper = fileURLToPath(new URL('../../worker/src/parse-media.mjs', import.meta.url));
  const payload = JSON.stringify({ inputs: inputs.map(f => ({ ...f, bytes: f.bytes.toString('base64') })), selections });
  const sandboxImage = process.env.SF_PARSER_SANDBOX_IMAGE;
  if (process.env.SF_MODE === 'live' && !sandboxImage) throw new IngestError('LIVE_PARSER_SANDBOX_REQUIRED');
  if (sandboxImage && !/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,200}$/.test(sandboxImage)) throw new IngestError('INVALID_SANDBOX_IMAGE');
  const executable = sandboxImage ? 'docker' : process.execPath;
  const sandboxName = `sf-decoder-${randomUUID()}`;
  const args = sandboxImage ? ['run', '--rm', '--name', sandboxName, '-i', '--network', 'none', '--read-only', '--memory', '512m', '--cpus', '1', '--pids-limit', '64', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', '65532:65532', '--tmpfs', '/tmp:rw,noexec,nosuid,size=16m', sandboxImage] : ['--max-old-space-size=256', helper];
  const child = spawn(executable, args, {
    shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    // Do not expose provider credentials, DB URLs, or application cookies to the decoder.
    env: { NODE_ENV: process.env.NODE_ENV ?? 'development', PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP },
  });
  const result = await new Promise<{ pages: Array<Omit<NormalizedPage, 'bytes'> & { bytes: string }>; source_page_counts: Record<string,number> }>((resolve, reject) => {
    const chunks: Buffer[] = []; let size = 0; let finished = false;
    const finish = (error?: Error, value?: { pages: Array<Omit<NormalizedPage, 'bytes'> & { bytes: string }>; source_page_counts: Record<string,number> }) => {
      if (finished) return; finished = true; clearTimeout(timeout); signal?.removeEventListener('abort', abort);
      child.kill();
      const complete = () => { if (error) reject(error); else resolve(value!); };
      // Killing the CLI alone does not guarantee a container stops. Explicitly kill the named sandbox.
      if (sandboxImage) execFile('docker', ['kill', sandboxName], { windowsHide: true, timeout: 5000 }, complete);
      else complete();
    };
    const abort = () => finish(new IngestError('INGEST_CANCELLED'));
    const timeout = setTimeout(() => finish(new IngestError('INGEST_TIMEOUT')), 45_000);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    child.stdout.on('data', (chunk: Buffer) => { size += chunk.length; if (size > 100_000_000) finish(new IngestError('NORMALIZED_SIZE_LIMIT')); else chunks.push(chunk); });
    child.stderr.resume(); // Never log decoder errors containing document text or paths.
    child.on('error', () => finish(new IngestError('DECODER_UNAVAILABLE')));
    child.stdin.on('error', () => finish(new IngestError('DECODER_FAILED')));
    child.on('close', () => {
      if (finished) return;
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { error?: string; pages: Array<Omit<NormalizedPage, 'bytes'> & { bytes: string }>; source_page_counts: Record<string,number> };
        if (parsed.error) finish(new IngestError(parsed.error)); else finish(undefined, parsed);
      } catch { finish(new IngestError('CORRUPT_MEDIA')); }
    });
    child.stdin.end(payload);
  });
  const hashes = inputs.map(f => createHash('sha256').update(f.bytes).digest('hex'));
  const content_sha256 = createHash('sha256').update(JSON.stringify(hashes)).digest('hex');
  const fingerprint = selections.map(s => ({ sha256: hashes[inputs.findIndex(f => f.file_key === s.file_key)], page: s.source_page_number, rotation: s.rotation }));
  return { ...result, pages: result.pages.map(p => ({ ...p, bytes: Buffer.from(p.bytes, 'base64') })), content_sha256, selection_sha256: createHash('sha256').update(JSON.stringify(fingerprint)).digest('hex') };
}
