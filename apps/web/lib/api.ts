let csrf = "";
const pendingKeys = new Map<string, string>();

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public status: number,
    public requestId?: string,
    public retryAfter?: string,
  ) {
    super(message);
  }
}
export function setCsrf(value?: string) {
  csrf = value ?? "";
}
export function resetClient() {
  csrf = "";
  pendingKeys.clear();
}
export function asList<T>(
  data:
    | T[]
    | { items?: T[]; consents?: T[]; documents?: T[]; candidates?: T[] },
): T[] {
  return Array.isArray(data)
    ? data
    : (data.items ?? data.consents ?? data.documents ?? data.candidates ?? []);
}
export async function api<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    version?: number;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    includeEnvelope?: boolean;
  } = {},
): Promise<T> {
  const method = options.method ?? "GET";
  const unsafe = !["GET", "HEAD"].includes(method);
  if (unsafe && typeof navigator !== "undefined" && !navigator.onLine) {
    throw new ApiError(
      "OFFLINE",
      "オフラインでは保存・確定・外部送信を行いません。編集内容はこの画面に残っています。接続が戻ってから状態を確認して操作してください。",
      0,
    );
  }
  const body =
    options.body === undefined ? undefined : JSON.stringify(options.body);
  const identity = `${method}:${path}:${body ?? ""}:${options.version ?? ""}`;
  const headers: Record<string, string> = { ...options.headers };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (unsafe) {
    headers["X-CSRF-Token"] = csrf;
    if (!pendingKeys.has(identity))
      pendingKeys.set(identity, crypto.randomUUID());
    headers["Idempotency-Key"] = pendingKeys.get(identity)!;
  }
  if (options.version !== undefined)
    headers["If-Match"] = `"${options.version}"`;
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body,
      credentials: "same-origin",
      cache: "no-store",
      signal: options.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new ApiError(
      "NETWORK_ERROR",
      "通信できませんでした。結果を確認してから、同じ操作を再試行してください。",
      0,
    );
  }
  const payload =
    response.status === 204 ? {} : await response.json().catch(() => ({}));
  const responseCsrf =
    response.headers.get("X-CSRF-Token") ??
    payload?.data?.csrf_token ??
    payload?.csrf_token;
  if (responseCsrf) setCsrf(responseCsrf);
  if (!response.ok) {
    if (
      response.status >= 400 &&
      response.status < 500 &&
      response.status !== 409
    )
      pendingKeys.delete(identity);
    throw new ApiError(
      payload.error?.code ?? "REQUEST_FAILED",
      payload.error?.message ??
        "操作を完了できませんでした。時間をおいて再試行してください。",
      response.status,
      payload.error?.request_id,
      response.headers.get("Retry-After") ?? undefined,
    );
  }
  pendingKeys.delete(identity);
  return (options.includeEnvelope ? payload : (payload.data ?? payload)) as T;
}
export async function listPage<T>(path: string) {
  const payload = await api<{
    data: T[];
    page?: { has_more: boolean; next_cursor: string | null };
  }>(path, { includeEnvelope: true });
  return {
    entries: asList(payload.data),
    cursor: payload.page?.has_more ? payload.page.next_cursor : null,
  };
}
export async function upload(
  url: string,
  file: File,
  headers: Record<string, string>,
) {
  const target = new URL(url, window.location.origin);
  if (target.origin !== window.location.origin)
    throw new ApiError(
      "INVALID_UPLOAD_TARGET",
      "アップロード先を確認できません。",
      400,
    );
  const response = await fetch(target, {
    method: "PUT",
    credentials: "same-origin",
    headers: { ...headers, "Content-Type": file.type, "X-CSRF-Token": csrf },
    body: file,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new ApiError(
      body.error?.code ?? "UPLOAD_FAILED",
      body.error?.message ?? "ファイルを受け取れませんでした。",
      response.status,
    );
  }
}
export function errorMessage(error: unknown) {
  if (error instanceof ApiError) {
    const messages: Record<string, string> = {
      PILOT_ADMISSION_REQUIRED:
        "参加資格を確認できません。事前に案内されたアカウントで認証してください。",
      VERSION_CONFLICT:
        "別の画面で更新されています。入力内容を確認し、最新の内容を読み込み直してください。",
      CANDIDATE_GENERATION_CHANGED:
        "再解析により候補が更新されています。最新の候補を確認してください。",
      AI_BUDGET_PAUSED:
        "解析の予算上限に達したため、新しい解析を停止しています。閲覧・手入力・削除は利用できます。",
      DAILY_ATTEMPT_LIMIT:
        "本日の外部処理回数の上限に達しました。明日以降に再試行してください。",
      MONTHLY_LIMIT:
        "検証期間の利用枠に達しました。閲覧・手入力・削除は利用できます。",
      INCOMPLETE_IMPORT_LIMIT:
        "受領前・未解析の資料が2件あります。資料一覧から再開または削除してください。",
      CONCURRENCY_LIMIT:
        "同時に解析できる資料は2件までです。完了後に再試行してください。",
      FIXTURE_ONLY:
        "ローカル検証では同梱の合成資料だけを解析できます。実資料には実接続モードが必要です。",
      RESOURCE_NOT_FOUND: "この情報を表示できません。",
      NOT_FOUND: "この情報を表示できません。",
      FORBIDDEN: "この操作は現在の権限では利用できません。",
      REAUTH_REQUIRED:
        "この操作には10分以内の再認証が必要です。ログアウトしてから同じアカウントで認証し、もう一度操作してください。",
      SESSION_REVOKED: "セッションが終了しました。再度認証してください。",
      AUTH_REQUIRED: "再度認証してください。",
      ACKNOWLEDGEMENT_REQUIRED:
        "日付未定などの確認事項をチェックしてください。",
      PDF_ENCRYPTED: "暗号化されたPDFは取り込めません。",
      PAGE_LIMIT:
        "元PDFは最大50ページ、読み取り対象は1〜5ページです。ページ番号と枚数を確認してください。",
      PDF_PAGE_LIMIT: "元PDFのページ数が上限の50ページを超えています。",
      IMAGE_PIXEL_LIMIT:
        "画像1枚の画素数は25メガピクセルまでです。解像度を下げて取り込んでください。",
      UPLOAD_SIZE_LIMIT:
        "取込の合計は20,000,000バイトまでです。ファイルを分けてください。",
      PAYLOAD_TOO_LARGE: "ファイルが取込容量の上限を超えています。",
      MIME_MISMATCH:
        "宣言された形式とファイルの内容が一致しません。元ファイルを確認してください。",
      UPLOAD_SIZE_MISMATCH:
        "ファイルの受信量が一致しません。取込状況を確認してください。",
      UNSUPPORTED_FORMAT: "JPEG・PNG・PDF形式を選んでください。",
      INVALID_SELECTION:
        "選択したページを確認してください。ファイルに存在しないページは読み取れません。",
      LOCAL_FIXTURE_ONLY:
        "ローカル検証では同梱の合成資料だけを解析できます。任意の資料を解析した結果は返しません。",
      FILE_INVALID: "ファイルが破損しているか、形式が一致しません。",
      OCR_UNREADABLE:
        "文字を読み取れませんでした。画像を確認するか、手入力してください。",
      UNREADABLE:
        "資料の文字を十分に読み取れませんでした。正常な候補0件とは異なります。画像を確認するか、手入力してください。",
      MODEL_REFUSAL:
        "AIがこの資料の解析を受け付けませんでした。手入力できます。",
      MODEL_RESPONSE_INVALID:
        "解析結果の形式を確認できませんでした。候補0件とは異なるエラーです。",
      AI_REFUSAL: "AIがこの資料の解析を受け付けませんでした。手入力できます。",
      AI_JSON_INVALID:
        "AIの応答を正しいJSONとして読み取れませんでした。候補0件とは異なるエラーです。",
      AI_INCOMPLETE:
        "AIの応答が途中で終了しました。候補0件とは異なるエラーです。",
      AI_NETWORK_ERROR:
        "AIサービスとの通信に失敗しました。処理状況を確認してから再試行してください。",
      OCR_NETWORK_ERROR: "文字の読み取りサービスとの通信に失敗しました。",
      OCR_PROVIDER_ERROR: "文字の読み取りサービスで障害が発生しました。",
      OCR_RATE_LIMIT:
        "文字の読み取りサービスが混雑しています。時間をおいて再試行してください。",
      ATTEMPT_TIMEOUT: "解析サービスの応答が時間内に届きませんでした。",
      PROVIDER_TIMEOUT: "解析サービスの応答が時間内に届きませんでした。",
      CONSENT_REVOKED: "AI送信の同意が撤回されたため処理を停止しました。",
    };
    return `${messages[error.code] ?? error.message}${error.retryAfter ? ` 再試行の目安: ${error.retryAfter}秒後。` : ""}${error.requestId ? `（問い合わせID: ${error.requestId}）` : ""}`;
  }
  return "処理を完了できませんでした。接続と入力内容を確認してください。";
}
