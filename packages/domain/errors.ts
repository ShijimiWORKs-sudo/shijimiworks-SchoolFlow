export class AppError extends Error {
  constructor(public code:string, public status=422, public retryable=false) { super(code); }
}
const statuses:Record<string,number> = {AUTH_REQUIRED:401,FORBIDDEN:403,NOT_FOUND:404,VERSION_REQUIRED:428,VERSION_CONFLICT:412,IDEMPOTENCY_CONFLICT:409,CONSENT_REQUIRED:403,BUDGET_STOP:503};
export function asAppError(error:unknown):AppError {
  if(error instanceof AppError) return error;
  const message = error instanceof Error ? error.message : '';
  const code = message.match(/SF_([A-Z_]+)/)?.[1];
  if(code) return new AppError(code, statuses[code] ?? (code.startsWith('LIMIT_') ? 429 : 422));
  return new AppError('INTERNAL_ERROR',500,true);
}
export const messages:Record<string,string> = {
  AUTH_REQUIRED:'ログインし直してください。', FORBIDDEN:'この操作を利用する権限がありません。',
  NOT_FOUND:'対象が見つからないか、閲覧できません。', VERSION_REQUIRED:'最新の情報を取得してください。',
  VERSION_CONFLICT:'情報が更新されました。再読み込みして確認してください。',
  IDEMPOTENCY_CONFLICT:'同じ操作キーの内容が一致しません。', CONSENT_REQUIRED:'解析を始めるには外部送信への同意が必要です。',
  BUDGET_STOP:'解析の予算上限に達しました。閲覧・手入力・削除は利用できます。',
  INVALID_INPUT:'入力内容と確認事項を見直してください。', CSRF_FAILED:'操作元を確認できません。画面を再読み込みしてください。',
  LOCAL_FIXTURE_ONLY:'ローカルモードでは付属の合成資料だけを解析できます。',
  INTERNAL_ERROR:'処理を完了できませんでした。時間をおいて再試行してください。',
  RATE_LIMIT:'操作回数の上限です。しばらくお待ちください。', PROVIDER_UNAVAILABLE:'認証サービスへ接続できません。',
  REAUTH_REQUIRED:'削除を続けるには10分以内のメール再認証が必要です。'
};
