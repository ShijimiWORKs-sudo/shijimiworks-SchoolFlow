import type {CalendarPayload} from "./types";

export const DAY_MS = 86_400_000;
const MIN_DATE = Date.UTC(2000, 0, 1);
const MAX_DATE = Date.UTC(2101, 0, 1);
/** Copy an allowlist: document text, evidence, child names and source paths cannot hitchhike. */
export function approvedCalendarPayload(value: CalendarPayload): CalendarPayload {
  const title = value.title?.trim();
  if (!title || title.length > 120 || /[\u0000-\u001f\u007f]/.test(title))
    throw new Error("CALENDAR_INVALID_PAYLOAD");
  if (!Number.isSafeInteger(value.startMs) || !Number.isSafeInteger(value.endMs) ||
      value.startMs < MIN_DATE || value.endMs >= MAX_DATE || value.endMs <= value.startMs ||
      value.endMs - value.startMs > DAY_MS * 366 || typeof value.allDay !== "boolean")
    throw new Error("CALENDAR_INVALID_PAYLOAD");
  if (value.allDay && (value.startMs % DAY_MS !== 0 || value.endMs % DAY_MS !== 0 || value.timeZone !== "UTC"))
    throw new Error("CALENDAR_INVALID_ALL_DAY");
  if (!value.timeZone || value.timeZone.length > 80) throw new Error("CALENDAR_INVALID_TIME_ZONE");
  try { new Intl.DateTimeFormat("en", {timeZone: value.timeZone}).format(0); }
  catch { throw new Error("CALENDAR_INVALID_TIME_ZONE"); }
  const result: CalendarPayload = {
    title, startMs: value.startMs, endMs: value.endMs, allDay: value.allDay, timeZone: value.timeZone,
  };
  if (value.locationApproved === true && value.location?.trim()) {
    if (value.location.length > 200 || /[\u0000-\u001f\u007f]/.test(value.location)) throw new Error("CALENDAR_INVALID_LOCATION");
    result.location = value.location.trim(); result.locationApproved = true;
  }
  if (value.notesApproved === true && value.notes?.trim()) {
    if (value.notes.length > 1000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value.notes)) throw new Error("CALENDAR_INVALID_NOTES");
    result.notes = value.notes.trim(); result.notesApproved = true;
  }
  return result;
}

export function normalizeCalendarTitle(title: string): string {
  return title.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}
