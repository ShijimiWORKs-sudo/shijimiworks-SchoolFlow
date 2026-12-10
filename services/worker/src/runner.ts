import { createHash, randomUUID } from 'node:crypto';
import { normalizeImport, IngestError } from '../../api/src/ingest.js';
import { bytesInput, type PrivateStorage } from '../../api/src/storage.js';
import { createAnalysisAdapter, type AnalysisAdapter, type ProviderUsage } from './adapters.js';
import { ProcessingError, readExtractionSchema, validateExtraction, type OcrPage } from './extraction.js';
import type { WorkerRepository, StoredPage } from './repository.js';

export interface WorkerDependencies {
  repository: WorkerRepository; storage: PrivateStorage;
  adapter?: () => Promise<AnalysisAdapter>;
  schema?: Record<string, unknown>;
  attemptTimeoutMs?: number;
}
function safeError(error: unknown): { code: string; retryable: boolean } {
  if (error instanceof ProcessingError) return { code: error.code, retryable: error.retryable };
  if (error instanceof IngestError) return { code: error.code, retryable: false };
  const match = String((error as Error)?.message).match(/^SF_([A-Z0-9_]+)$/);
  if (match) return { code: match[1], retryable: false };
  return { code: 'WORKER_INTERNAL', retryable: false };
}
export async function runExtraction(jobId: string, deps: WorkerDependencies): Promise<'processed'|'ignored'|'failed'> {
  const { repository: repo, storage } = deps;
  let lease = await repo.claim(jobId); if (!lease) return 'ignored';
  const controller = new AbortController();
  const deadline = Math.min(deps.attemptTimeoutMs ?? 120_000, Math.max(1, Date.parse(lease.attempt_deadline_at) - Date.now()));
  const timer = setTimeout(() => controller.abort(), deadline);
  const signal = controller.signal;
  let adapter: AnalysisAdapter | undefined; let attempt: number|undefined; let settled = false;
  const newlyStored: string[] = [];
  const live = async () => { signal.throwIfAborted(); await repo.validate(lease!); signal.throwIfAborted(); };
  const beforeSend = async () => {
    await live();
    if (attempt === undefined) attempt = (await repo.start(lease!)).attempt_count;
    await repo.validateSend(lease!);
    signal.throwIfAborted();
  };
  const external = async <T>(operation: () => Promise<T>): Promise<T> => {
    signal.throwIfAborted();
    let abandoned = false; let onAbort: (()=>void)|undefined;
    const pending = operation();
    const reconcileLate = () => {
      if (abandoned && adapter && attempt) void repo.settle(lease!, attempt, adapter.usage()).catch(() => undefined);
    };
    void pending.then(reconcileLate,reconcileLate);
    try {
      return await Promise.race([pending,new Promise<never>((_resolve,reject) => {
        onAbort = () => { abandoned = true; reject(new ProcessingError('ATTEMPT_TIMEOUT',true)); };
        signal.addEventListener('abort',onAbort,{once:true});
      })]);
    } finally { if (onAbort) signal.removeEventListener('abort',onAbort); }
  };
  try {
    adapter = await (deps.adapter ?? createAnalysisAdapter)();
    const schema = deps.schema ?? await readExtractionSchema();
    await live();
    adapter.assertSources?.(lease.document.selected_pages.map(selection => ({ original_sha256: lease!.document.upload_manifest.find(file => file.file_key === selection.file_key)?.actual_sha256 ?? '', source_page_number: selection.source_page_number })));
    if (!lease.pages.length) {
      const inputs = [];
      for (const file of lease.document.upload_manifest) {
        if (!file.object_key) throw new ProcessingError('ORIGINAL_MISSING');
        const bytes = await storage.get(file.object_key, signal);
        if (createHash('sha256').update(bytes).digest('hex') !== file.actual_sha256) throw new ProcessingError('SOURCE_HASH_MISMATCH');
        inputs.push({ file_key: file.file_key, bytes, declared_mime: file.mime_type, declared_bytes: file.expected_bytes });
      }
      const normalized = await normalizeImport(inputs, lease.document.selected_pages, signal);
      const pages: StoredPage[] = [];
      for (const page of normalized.pages) {
        await live();
        const object_key = `pages/${lease.document_id}/${randomUUID()}.png`;
        await storage.put(object_key, bytesInput(page.bytes), page.bytes.length, signal); newlyStored.push(object_key);
        pages.push({ object_key, page_number: page.page_number, source_page_number: page.source_page_number, source_page_count:normalized.source_page_counts[page.file_key], rotation: page.rotation, width_px: page.width, height_px: page.height, media_type: 'image/png', sha256: page.sha256 });
      }
      lease = await repo.normalized(lease, pages, normalized.content_sha256, normalized.selection_sha256);
      // Objects are now tracked by a fenced DB command and its deletion journal.
      newlyStored.length = 0;
    }
    if (!lease.document.raw_purged_at) {
      for (const file of lease.document.upload_manifest) if (file.object_key) await storage.remove(file.object_key,signal);
      await storage.removeRawDocument(lease.document_id,signal);
      await repo.rawPurged(lease);
    }
    await live();
    const ocr: OcrPage[] = [];
    for (const page of lease.pages) {
      await live();
      const bytes = await storage.get(page.object_key, signal);
      const selection = lease.document.selected_pages[page.page_number - 1];
      const file = lease.document.upload_manifest.find(f => f.file_key === selection?.file_key);
      await live();
      const currentAdapter = adapter;
      ocr.push(await external(() => currentAdapter.ocr({ page_number: page.page_number, bytes, fixture_source: file?.actual_sha256 ? { original_sha256: file.actual_sha256, source_page_number: page.source_page_number } : undefined }, signal, beforeSend)));
    }
    await live();
    if (!ocr.some(page => page.text.trim())) throw new ProcessingError('OCR_UNREADABLE');
    const currentAdapter = adapter;
    const raw = await external(() => currentAdapter.extract(ocr, schema, signal, beforeSend));
    // Usage is settled even when the result is stale, deleted, cancelled or invalid.
    if (attempt === undefined) throw new ProcessingError('EXTERNAL_NOT_STARTED');
    await repo.settle(lease, attempt, adapter.usage()); settled = true;
    const result = validateExtraction(raw, ocr, schema);
    await live(); await repo.finish(lease, result);
    return 'processed';
  } catch (error) {
    for (const key of newlyStored) await storage.remove(key).catch(() => undefined);
    if (attempt && !settled) {
      const usage: ProviderUsage = adapter?.usage() ?? { actual_micros: null, vision_pages: 0, input_tokens: 0, output_tokens: 0, price_version: 'unknown', basis: 'unknown' };
      if (signal.aborted) { usage.actual_micros = null; usage.basis = 'unknown'; }
      await repo.settle(lease, attempt, usage).catch(() => undefined);
    }
    const failure = signal.aborted ? { code: 'ATTEMPT_TIMEOUT', retryable: true } : safeError(error);
    // One format retry within the same generation, still subject to the DB's three-attempt/daily/cost limits.
    if (attempt === 1 && ['AI_JSON_INVALID','AI_SCHEMA_INVALID'].includes(failure.code)) failure.retryable = true;
    await repo.fail(lease, failure.code, failure.retryable);
    return 'failed';
  } finally { clearTimeout(timer); }
}
