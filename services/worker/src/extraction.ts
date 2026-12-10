import { readFile } from 'node:fs/promises';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

export interface OcrBlock { block_key: string; page_number: number; text: string; box?: Array<{ x: number; y: number }> }
export interface OcrPage { page_number: number; text: string; blocks: OcrBlock[] }
export interface Candidate extends Record<string, unknown> {
  candidate_index: number; type: string; title: string; date_mode: string; inference_flags: string[];
  evidence: Array<{ page_number: number; field: string; excerpt: string; block_keys: string[] }>;
}
export interface Extraction { schema_version: string; document: Record<string, unknown>; readability: 'readable' | 'partially_readable' | 'unreadable'; overflow_detected: boolean; candidates: Candidate[] }
export interface ReviewIssue { code: string; field?: string; message: string; severity: 'warning'|'error' }
export interface ReviewedCandidate extends Candidate { raw_model: Candidate; issues: ReviewIssue[]; evidence_verified: boolean }
export interface ExtractionResult { result_kind: 'candidates' | 'no_candidates'; candidates: ReviewedCandidate[]; pages: Array<{ page_number: number; ocr_text: string; ocr_blocks: OcrBlock[] }>; document: Record<string, unknown> }
export class ProcessingError extends Error {
  constructor(public readonly code: string, public readonly retryable = false) { super(code); this.name = 'ProcessingError'; }
}
const DATE_FIELDS = ['due_date', 'start_date', 'end_date', 'required_on', 'prepare_on'];
const TIME_FIELDS = ['start_at', 'end_at'];
const issueMessages: Record<string,string> = {
  YEAR_INFERRED:'年が省略されているため推定しています。原文と年を照合してください。',
  RELATIVE_DATE:'相対表現から日付を推定しています。基準日を確認してください。',
  WEEKDAY_MISMATCH:'原文の日付と曜日が一致しません。日付を訂正するか未定にしてください。',
  INVALID_DATE:'実在しない日付の候補を未定にしました。原文を残しているので訂正してください。',
  DATE_ORDER_INVALID:'開始と終了の順序が不正です。日付を訂正するか未定にしてください。',
  RELATIVE_BASE_MISSING:'相対日付の基準日が不明です。日付を明示するか未定にしてください。',
  DATE_UNKNOWN:'日付を特定できません。日付未定として保存する場合は確認が必要です。',
  END_MISSING:'終了が書かれていません。保存時の確認とカレンダー出力時の指定が必要です。',
  AUDIENCE_UNKNOWN:'対象が不明です。対象を明示するか未定として確認してください。',
  CONDITIONAL:'条件付きの内容です。対象条件を原文で確認してください。',
  AMOUNT_UNIT_UNKNOWN:'金額の対象単位が不明です。1人分か家庭全体か確認してください。',
  REPEATING_UNSUPPORTED:'繰り返しは自動作成しません。原文を確認して必要な項目を手入力してください。',
  EVIDENCE_UNVERIFIED:'根拠の位置または引用の一致を確認できません。原本と照合してください。',
};
function calendarDate(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(`${value}T00:00:00Z`);
  return year >= 1 && date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day;
}
function dateTime(value: unknown): boolean {
  return typeof value === 'string' && calendarDate(value.slice(0,10)) && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value) && Number.isFinite(Date.parse(value));
}
function withoutFormats(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutFormats);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'format').map(([k,v]) => [k, withoutFormats(v)]));
  return value;
}
/** Provider subset; canonical validation below remains authoritative. */
export function providerSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const unsupported = new Set(['$schema', '$id', 'format', 'x-semantic-validation', 'minimum', 'maximum', 'maxLength', 'minLength', 'pattern', 'maxItems', 'uniqueItems']);
  function visit(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(visit);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).filter(([k]) => !unsupported.has(k)).map(([k,v]) => k === 'const' ? ['enum', [v]] : [k, visit(v)]));
  }
  return visit(schema) as Record<string, unknown>;
}
export async function readExtractionSchema(path = process.env.SF_EXTRACTION_SCHEMA ?? 'packages/contracts/design/contracts/extraction.schema.json'): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
}

export function validateExtraction(raw: unknown, ocr: OcrPage[], schema: Record<string, unknown>): ExtractionResult {
  const ajv = new Ajv2020({ allErrors: true, strict: false, unicodeRegExp: true }); addFormats(ajv);
  const structuralSchema = withoutFormats(schema) as Record<string, unknown>; delete structuralSchema.$id;
  const structural = ajv.compile(structuralSchema);
  if (!structural(raw)) throw new ProcessingError('AI_SCHEMA_INVALID');
  const original = structuredClone(raw) as Extraction;
  const result = structuredClone(original);
  if (result.overflow_detected) throw new ProcessingError('TOO_MANY_CANDIDATES');
  if (result.readability === 'unreadable') throw new ProcessingError('OCR_UNREADABLE');
  if (new Set(result.candidates.map(c => c.candidate_index)).size !== result.candidates.length) throw new ProcessingError('AI_SCHEMA_INVALID');
  if (result.document.issue_date !== null && !calendarDate(result.document.issue_date)) result.document.issue_date = null;
  const blocks = new Map(ocr.flatMap(page => page.blocks.map(block => [block.block_key, block] as const)));
  const reviewed: ReviewedCandidate[] = [];
  for (const candidate of result.candidates) {
    const issues: Array<{code:string;field?:string}> = [];
    const raw_model = original.candidates.find(c => c.candidate_index === candidate.candidate_index)!;
    const invalidFields = [...DATE_FIELDS.filter(k => candidate[k] !== null && !calendarDate(candidate[k])), ...TIME_FIELDS.filter(k => candidate[k] !== null && !dateTime(candidate[k]))];
    if (invalidFields.length) {
      for (const field of invalidFields) issues.push({ code: 'INVALID_DATE', field });
      for (const field of [...DATE_FIELDS, ...TIME_FIELDS, 'due_time']) candidate[field] = null;
      candidate.date_mode = 'unknown'; candidate.inference_flags.push('invalid_date', 'date_unknown');
    }
    if (candidate.date_mode === 'unknown') issues.push({ code: 'DATE_UNKNOWN' });
    for (const [start, end] of [['start_date', 'end_date'], ['start_at', 'end_at']]) {
      if (typeof candidate[start] === 'string' && typeof candidate[end] === 'string' && (start === 'start_at' ? Date.parse(String(candidate[end])) <= Date.parse(String(candidate[start])) : String(candidate[end]) < String(candidate[start]))) issues.push({ code: 'DATE_ORDER_INVALID', field: end });
    }
    const expression = String(candidate.date_expression ?? '');
    const weekday = expression.match(/(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日\s*[（(]([日月火水木金土])[）)]/);
    if (weekday) {
      const date = `${weekday[1]}-${weekday[2].padStart(2,'0')}-${weekday[3].padStart(2,'0')}`;
      if (calendarDate(date) && '日月火水木金土'[new Date(`${date}T00:00:00Z`).getUTCDay()] !== weekday[4]) { issues.push({ code: 'WEEKDAY_MISMATCH' }); candidate.inference_flags.push('weekday_mismatch'); }
    }
    if (/明日|明後日|来週|翌日/.test(expression) && result.document.issue_date === null) issues.push({ code: 'RELATIVE_BASE_MISSING' });
    let evidenceVerified = true;
    if (candidate.evidence.reduce((total, e) => total + [...e.excerpt].length, 0) > 500) throw new ProcessingError('AI_SCHEMA_INVALID');
    for (const evidence of candidate.evidence) {
      const refs = evidence.block_keys.map(key => blocks.get(key));
      const match = refs.length > 0 && refs.every(block => block && block.page_number === evidence.page_number) && refs.map(b => b!.text).join('').replace(/\s/g,'').includes(evidence.excerpt.replace(/\s/g,''));
      if (!match || !evidence.excerpt) {
        evidenceVerified = false;
        // Generated quotations are never represented as verified source evidence.
        evidence.excerpt = '';
        issues.push({ code: 'EVIDENCE_UNVERIFIED', field: evidence.field });
      }
    }
    if (!candidate.evidence.length) evidenceVerified = false;
    if (!evidenceVerified) candidate.inference_flags.push('evidence_unverified');
    candidate.inference_flags = [...new Set(candidate.inference_flags)];
    for (const flag of candidate.inference_flags) if (!issues.some(issue=>issue.code===flag.toUpperCase())) issues.push({code:flag.toUpperCase()});
    const reviewIssues:ReviewIssue[] = issues.map(issue=>({...issue,message:issueMessages[issue.code]??'原文を照合して確認してください。',severity:['INVALID_DATE','WEEKDAY_MISMATCH','DATE_ORDER_INVALID','RELATIVE_BASE_MISSING'].includes(issue.code)?'error':'warning'}));
    reviewed.push({ ...candidate, raw_model, issues:reviewIssues, evidence_verified: evidenceVerified });
  }
  const canonical = ajv.compile(schema);
  if (!canonical(result)) throw new ProcessingError('AI_SCHEMA_INVALID');
  return { result_kind: reviewed.length ? 'candidates' : 'no_candidates', candidates: reviewed, document: result.document, pages: ocr.map(p => ({ page_number: p.page_number, ocr_text: p.text, ocr_blocks: p.blocks })) };
}
