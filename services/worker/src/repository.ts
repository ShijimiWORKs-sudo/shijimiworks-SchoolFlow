import pg from 'pg';
import type { PageSelection } from '../../api/src/ingest.js';
import type { ExtractionResult } from './extraction.js';
import type { ProviderUsage } from './adapters.js';

export interface ManifestFile { file_key: string; expected_bytes: number; mime_type: 'image/png'|'image/jpeg'|'application/pdf'; object_key?: string; actual_sha256?: string; received_bytes?: number }
export interface StoredPage { page_number: number; source_page_number: number; source_page_count?: number; object_key: string; media_type: string; width_px: number; height_px: number; rotation: number; sha256?: string }
export interface JobLease {
  id: string; document_id: string; generation: number; lease_token: string; attempt_count: number; attempt_deadline_at: string;
  document: { id: string; upload_manifest: ManifestFile[]; selected_pages: PageSelection[]; raw_purged_at: string|null };
  pages: StoredPage[];
}
export interface OutboxEvent { id: string; topic: string; aggregate_id: string; lease_token: string; payload: { job_id?: string; generation?: number; budget_id?: string; level?: string }; next_attempt_at: string }
export interface DeletionTask { id: string; target_id?: string; target_epoch?: number; scope?: string; targets: { object_keys: string[]; document_ids?: string[]; item_ids?: string[]; auth_user_id?: string } }
export interface WorkerRepository {
  claim(jobId: string): Promise<JobLease|null>;
  validate(lease: JobLease): Promise<JobLease>;
  validateSend(lease: JobLease): Promise<JobLease>;
  normalized(lease: JobLease, pages: StoredPage[], contentSha: string, selectionSha: string): Promise<JobLease>;
  rawPurged(lease: JobLease): Promise<void>;
  start(lease: JobLease): Promise<{ attempt_count: number }>;
  settle(lease: JobLease, attempt: number, usage: ProviderUsage): Promise<void>;
  finish(lease: JobLease, result: ExtractionResult): Promise<void>;
  fail(lease: JobLease, code: string, retryable: boolean): Promise<void>;
  claimOutbox(): Promise<OutboxEvent[]>;
  ackOutbox(event: OutboxEvent, delivered: boolean): Promise<void>;
  maintenance(): Promise<unknown>;
  deletions(): Promise<DeletionTask[]>;
  purge(task: DeletionTask): Promise<void>;
  deleteLocalAuthUser(id: string): Promise<void>;
}

/** The worker login has EXECUTE only on these commands. No arbitrary SQL or business-table DML. */
export class PgWorkerRepository implements WorkerRepository {
  readonly pool: pg.Pool;
  constructor(url: string) { if (!url) throw new Error('SF_WORKER_DATABASE_URL_REQUIRED'); this.pool = new pg.Pool({ connectionString: url, max: 3, statement_timeout: 10_000, application_name: 'schoolflow-worker' }); }
  private async command<T>(sql: string, args: unknown[] = []): Promise<T> { const result = await this.pool.query<{ result: T }>(sql, args); return result.rows[0].result; }
  claim(id: string) { return this.command<JobLease|null>('select sf_private.claim_attempt($1::uuid) as result', [id]); }
  validate(lease: JobLease) { return this.command<JobLease>('select sf_private.validate_attempt($1::uuid,$2::uuid) as result', [lease.id, lease.lease_token]); }
  validateSend(lease: JobLease) { return this.command<JobLease>('select sf_private.validate_external_send($1::uuid,$2::uuid) as result', [lease.id, lease.lease_token]); }
  normalized(lease: JobLease, pages: StoredPage[], content: string, selection: string) { return this.command<JobLease>('select sf_private.store_normalized_pages($1::uuid,$2::uuid,$3::jsonb,$4::text,$5::text) as result', [lease.id, lease.lease_token, JSON.stringify(pages), content, selection]); }
  async rawPurged(lease: JobLease) { await this.command('select sf_private.mark_raw_purged($1::uuid,$2::uuid) as result', [lease.id, lease.lease_token]); }
  start(lease: JobLease) { return this.command<{ attempt_count: number }>('select sf_private.start_external_attempt($1::uuid,$2::uuid) as result', [lease.id, lease.lease_token]); }
  async settle(lease: JobLease, attempt: number, usage: ProviderUsage) { await this.command('select sf_private.settle_cost($1::uuid,$2::int,$3::bigint,$4::jsonb) as result', [lease.id, attempt, usage.actual_micros, JSON.stringify({ ...usage, ocr_pages: usage.vision_pages, native_currency: 'USD' })]); }
  async finish(lease: JobLease, result: ExtractionResult) { await this.command('select sf_private.finish_attempt($1::uuid,$2::uuid,$3::jsonb) as result', [lease.id, lease.lease_token, JSON.stringify(result)]); }
  async fail(lease: JobLease, code: string, retryable: boolean) { await this.command('select sf_private.fail_attempt($1::uuid,$2::uuid,$3::text,$4::bool) as result', [lease.id, lease.lease_token, code, retryable]); }
  claimOutbox() { return this.command<OutboxEvent[]>('select sf_private.claim_outbox() as result'); }
  async ackOutbox(event: OutboxEvent, delivered: boolean) { await this.command('select sf_private.ack_outbox($1::uuid,$2::uuid,$3::bool) as result', [event.id,event.lease_token,delivered]); }
  maintenance() { return this.command('select sf_private.maintenance() as result'); }
  deletions() { return this.command<DeletionTask[]>('select sf_private.list_deletions() as result'); }
  async purge(task: DeletionTask) { await this.command('select sf_private.purge_targets($1::uuid) as result', [task.id]); }
  async deleteLocalAuthUser(id: string) { await this.command('select auth.local_delete_fixture_user($1::uuid) as result', [id]); }
}
