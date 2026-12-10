import type { ActionValue } from "./types";

export function dateLabel(value: string | null | undefined) {
  if (!value) return "日付未定";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  const [, year, month, day] = match;
  const weekday = new Intl.DateTimeFormat("ja-JP", {
    weekday: "short",
    timeZone: "UTC",
  }).format(new Date(`${value}T12:00:00Z`));
  return `${year}年${Number(month)}月${Number(day)}日（${weekday}）`;
}
export function timeLabel(value: string | null | undefined) {
  if (!value) return "未設定";
  return new Intl.DateTimeFormat("ja-JP", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Tokyo",
  }).format(new Date(value));
}
export function actionDate(value: ActionValue) {
  if (value.date_mode === "unknown") return "日付未定";
  if (value.type === "event") {
    if (value.date_mode === "datetime")
      return `${timeLabel(value.start_at)}${value.end_at ? ` 〜 ${timeLabel(value.end_at)}` : "（終了未設定）"}`;
    return `${dateLabel(value.start_date)}${value.end_date && value.end_date !== value.start_date ? ` 〜 ${dateLabel(value.end_date)}` : ""} · 時刻未設定`;
  }
  return `${dateLabel(value.due_date)}${value.due_time ? ` ${value.due_time}` : " · 時刻未設定"}`;
}
export function toLocalInput(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Date(date.getTime() + 9 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 16);
}
export function fromLocalInput(value: string) {
  return value ? new Date(`${value}:00+09:00`).toISOString() : null;
}
export function tokyoDate(value: string | null | undefined) {
  return value
    ? new Intl.DateTimeFormat("sv-SE", {
        timeZone: "Asia/Tokyo",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date(value))
    : null;
}
