export type ActionValue = {
  type: "event" | "task" | "material" | "payment";
  title: string;
  description: string;
  scope: "household" | "unassigned";
  child_ids: string[];
  assignee_id: string | null;
  status: "open" | "in_progress" | "done" | "cancelled";
  date_mode: "unknown" | "date" | "datetime";
  due_date: string | null;
  due_time: string | null;
  start_date: string | null;
  end_date: string | null;
  start_at: string | null;
  end_at: string | null;
  timezone: "Asia/Tokyo";
  required_on: string | null;
  prepare_on: string | null;
  date_expression: string;
  condition_text: string;
  amount_jpy: number | null;
  amount_basis: "per_child" | "household_total" | "unknown" | "not_applicable";
  payment_method_note: string;
  checklist: { client_entry_key: string; label: string; completed: boolean }[];
  acknowledgements: Record<string, boolean>;
};
export type Evidence = {
  page_number: number;
  source_page_number: number;
  field: string;
  excerpt: string;
  verified: boolean;
};
export type Candidate = {
  id: string;
  version: number;
  generation: number;
  suggested: ActionValue;
  edited: ActionValue | null;
  evidence: Evidence[];
  issues: { code: string; message: string; severity: string }[];
  created_item_ids: string[];
  draft_variants?: { client_item_key: string; value: ActionValue }[];
};
export type Item = {
  id: string;
  version: number;
  value: ActionValue;
  evidence: Evidence[];
  confirmed_at: string;
  source_document_id: string | null;
  original_state: string;
  retention_until?: string;
};
export type DocumentRecord = {
  id: string;
  version: number;
  title: string;
  issuer?: string | null;
  state: string;
  visibility: string;
  original_state: string;
  source_page_count: number | null;
  selected_page_count: number;
  current_job_id: string | null;
  current_generation: number;
  manual_reanalysis_count?: number;
  pages: { page_number: number; source_page_number: number }[];
  created_at: string;
  original_expires_at: string | null;
};
export type Job = {
  id: string;
  version: number;
  status: string;
  effective_status: string;
  stage: string;
  attempt_count: number;
  result_kind: string | null;
  error_code: string | null;
  retryable: boolean;
  next_retry_at: string | null;
};
export type Profile = {
  id: string;
  display_name: string;
  household_id: string | null;
  version: number;
};
export type Household = { id: string; name: string; version: number };
export type Consent = {
  purpose: "ai_processing" | "optional_analytics";
  accepted: boolean;
  version: number;
  notice_version: string;
  provider_config_version: string | null;
  updated_at: string;
};
export type Usage = {
  period_start: string;
  period_end: string;
  document_limit: number;
  page_limit: number;
  documents_used: number;
  pages_used: number;
  documents_reserved: number;
  pages_reserved: number;
  daily_attempts_used: number;
  daily_attempt_limit: number;
  incomplete_import_count: number;
  incomplete_import_limit: number;
  processing_count: number;
  processing_limit: number;
  ai_available: boolean;
  limit_reason: string | null;
  cost_actual_jpy?: number;
  cost_reserved_jpy?: number;
  budget_jpy?: number;
};
export type PublicConfig = {
  mode: "local" | "test" | "live";
  csrf_token?: string;
  notice_version?: string;
  provider_config_version?: string;
  providers?: { name: string; region: string; retention: string }[];
  fixtures?: { name: string; url: string; media_type: string }[];
  local_identity?: string;
  auth_mode?: string;
};
export type ImportReceipt = {
  document: DocumentRecord;
  upload_targets: {
    client_file_key: string;
    upload_url: string;
    headers: Record<string, string>;
    method: "PUT";
  }[];
};
export type Dashboard = {
  today: Item[];
  upcoming: Item[];
  overdue: Item[];
  undated: Item[];
  review_document_count: number;
  synced_at: string;
};
export type DeletionPreview = {
  preview_token: string;
  target_version: number;
  document_count: number;
  item_count: number;
  shared_items_retained: number;
  warning_codes: string[];
};

export const emptyAction = (): ActionValue => ({
  type: "task",
  title: "",
  description: "",
  scope: "household",
  child_ids: [],
  assignee_id: null,
  status: "open",
  date_mode: "date",
  due_date: null,
  due_time: null,
  start_date: null,
  end_date: null,
  start_at: null,
  end_at: null,
  timezone: "Asia/Tokyo",
  required_on: null,
  prepare_on: null,
  date_expression: "",
  condition_text: "",
  amount_jpy: null,
  amount_basis: "not_applicable",
  payment_method_note: "",
  checklist: [],
  acknowledgements: {},
});
export const typeLabels: Record<ActionValue["type"], string> = {
  event: "予定",
  task: "提出・対応",
  material: "持ち物",
  payment: "支払",
};
export const stateLabels: Record<string, string> = {
  uploading: "アップロード中",
  ready: "受領済み",
  queued: "待機中",
  running: "処理中",
  processing: "処理中",
  retry_wait: "再試行待ち",
  review_required: "確認待ち",
  confirmed: "確定済み",
  failed: "処理できませんでした",
  cancelled: "取消済み",
  deleted: "削除済み",
  deleting: "削除受付済み",
  validation: "安全確認中",
  ocr: "文字を読み取り中",
  structure: "行動候補を整理中",
  post_validation: "候補を検証中",
  complete: "確認できます",
  succeeded: "確認できます",
  stale: "処理を停止しました",
  timeout_waiting: "応答を確認中",
};
