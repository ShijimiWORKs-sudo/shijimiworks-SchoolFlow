import {
  suggestedAction,
  validDate,
  type Action,
} from "../../../packages/domain/actions";

export const actionLabels: Record<string, string> = {
  event: "予定",
  task: "提出・対応",
  material: "持ち物",
  payment: "支払",
};
export function dateLabel(value?: string | null) {
  if (!value) return "日付未定";
  if (!validDate(value)) return value;
  return new Intl.DateTimeFormat("ja-JP", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
    timeZone: "UTC",
  }).format(new Date(`${value}T12:00:00Z`));
}
export function timeLabel(value?: string | null) {
  if (!value) return "未設定";
  const time = new Date(value);
  if (!Number.isFinite(time.valueOf())) return value;
  return new Intl.DateTimeFormat("ja-JP", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Tokyo",
  }).format(time);
}
export function actionDate(value: Action) {
  if (value.date_mode === "unknown") return "日付未定";
  if (value.type === "event") {
    if (value.date_mode === "datetime")
      return `${timeLabel(value.start_at)}${value.end_at ? ` 〜 ${timeLabel(value.end_at)}` : "（終了未定）"}`;
    return `${dateLabel(value.start_date)}${value.end_date && value.end_date !== value.start_date ? ` 〜 ${dateLabel(value.end_date)}` : ""}・時刻未設定`;
  }
  return `${dateLabel(value.due_date)}${value.due_time ? ` ${value.due_time}` : "・時刻未設定"}`;
}
export function emptyAction(type = "task"): Action {
  return {
    ...suggestedAction({ type, date_mode: "unknown" }),
    scope: "household",
    amount_basis: type === "payment" ? "unknown" : "not_applicable",
  };
}
export function localDateTime(value?: string | null) {
  if (!value) return "";
  if (!/Z$|[+-]\d{2}:\d{2}$/.test(value)) return value;
  const date = new Date(value);
  return Number.isFinite(date.valueOf())
    ? new Date(date.valueOf() + 9 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 16)
        .replace("T", " ")
    : value;
}
export function normalizeAction(value: Action): Action {
  const result: Action = {
    ...value,
    title: String(value.title ?? "").trim(),
    acknowledgements: { ...value.acknowledgements },
  };
  for (const field of ["start_at", "end_at"]) {
    const text = result[field];
    if (
      typeof text === "string" &&
      /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/.test(text)
    )
      result[field] = `${text.replace(" ", "T")}:00+09:00`;
  }
  if (result.type === "material")
    result.due_date = result.prepare_on ?? result.required_on;
  return result;
}
const errorMessages: Record<string, string> = {
  INVALID_INPUT:
    "入力と確認チェックを見直してください。タイトル・日付・対象の確認が必要です。",
  INVALID_DATE:
    "日付または時刻を確認してください。存在する日付と前後関係を入力してください。",
  TITLE_REQUIRED: "タイトルを入力してください。",
  VERSION_CONFLICT:
    "保存内容が更新されました。一度戻って最新の内容を開いてください。",
  NOT_FOUND: "対象のデモデータが見つかりません。最新の一覧へ戻ってください。",
  STORAGE_UNAVAILABLE:
    "端末に保存できませんでした。空き容量を確認してください。まだ保存済みとは扱っていません。",
  CORRUPT_STORAGE:
    "保存データを読み込めません。元データを保持しています。設定から明示的に初期化できます。",
  END_CONFIRMATION_REQUIRED:
    "ICSへ渡す終了日時、または終日の日付範囲を確認してください。",
  IDEMPOTENCY_CONFLICT:
    "操作の内容が変わりました。最新の画面からもう一度お試しください。",
  P1_FEATURE: "このモバイル確認版では利用できない入力です。",
};
export function demoError(error: unknown) {
  if (error instanceof Error && /[ぁ-んァ-ヶ一-龠]/.test(error.message))
    return error.message;
  const code =
    error && typeof error === "object" && "code" in error
      ? String(error.code)
      : "";
  return (
    errorMessages[code] ??
    "操作を完了できませんでした。保存内容を確認してからもう一度お試しください。"
  );
}
