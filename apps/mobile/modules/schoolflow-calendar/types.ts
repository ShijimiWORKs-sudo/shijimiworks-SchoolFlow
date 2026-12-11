export type CalendarPermission = {status: "granted" | "denied" | "undetermined"};
/** This identifies an OS calendar, not proof that another family device has synced. */
export type CalendarTarget = {
  id: string; title: string; accountName: string; accountType: string; owner: string;
  sourceId: string; sourceName: string; isLocal: boolean; signature: string;
};
/** For all-day events use UTC midnight and exclusive next-day end, timeZone:'UTC'. */
export type CalendarPayload = {
  title: string; startMs: number; endMs: number; allDay: boolean; timeZone: string;
  location?: string; notes?: string; locationApproved?: boolean; notesApproved?: boolean;
};
export type CalendarEvent = {
  eventId: string; calendarId: string; title: string; startMs: number; endMs: number;
  allDay: boolean; signature: string; marker: string | null; appOwned: boolean;
};
export type CalendarDestination = {calendarId: string; calendarSignature: string};
export type DuplicateQuery = CalendarDestination & {
  title: string; startMs: number; endMs: number; allDay: boolean; marker?: string;
};
export type CreateEventRequest = CalendarDestination & {
  /** Caller persists this random UUID BEFORE invoking the native write. Reuse on retry. */
  marker: string; payload: CalendarPayload; confirmed: true; allowDuplicate?: boolean;
};
export type ManagedEventRequest = CalendarDestination & {
  eventId: string; marker: string; expectedSignature: string; confirmed: true;
};
export type CalendarMutationResult = {
  status: "registered" | "updated" | "deleted" | "duplicate" | "conflict" | "unknown";
  event?: CalendarEvent; candidates?: CalendarEvent[];
};
export type VerificationResult = {status: "verified" | "missing" | "conflict"; event?: CalendarEvent};
export interface SchoolFlowCalendarBridge {
  getPermission(): Promise<CalendarPermission>;
  requestPermission(): Promise<CalendarPermission>;
  listCalendars(): Promise<CalendarTarget[]>;
  findDuplicates(query: DuplicateQuery): Promise<CalendarEvent[]>;
  createEvent(request: CreateEventRequest): Promise<CalendarMutationResult>;
  updateEvent(request: ManagedEventRequest & {payload: CalendarPayload}): Promise<CalendarMutationResult>;
  deleteEvent(request: ManagedEventRequest): Promise<CalendarMutationResult>;
  verifyEvent(request: {calendarId: string; eventId: string; marker: string; expectedPayload?: CalendarPayload}): Promise<VerificationResult>;
  /** Opening/closing the OS form cannot establish that the intended event was saved. */
  openRegistration(request: {payload: CalendarPayload; confirmed: true}): Promise<{status: "unknown"}>;
  /** Explicit synthetic test only; never a substitute for selecting a shared calendar. */
  createSyntheticCalendar(request: {confirmed: true}): Promise<CalendarTarget>;
}
