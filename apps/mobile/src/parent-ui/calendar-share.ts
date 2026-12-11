import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import type { CalendarPayload } from '../parent';
import {calendarIcs} from './calendar-ics';
const directory = () => new Directory(Paths.cache, 'schoolflow-parent-calendar-share');
export function clearCalendarShare() { const dir = directory(); if (dir.exists) dir.delete(); }
export async function shareCalendarFile(payload: CalendarPayload, id: string) { if (!await Sharing.isAvailableAsync()) throw new Error('SHARE_UNAVAILABLE'); clearCalendarShare(); const dir = directory(); dir.create({ intermediates: true, idempotent: true }); const file = new File(dir, 'SchoolFlow-calendar.ics'); file.create(); try { file.write(calendarIcs(payload, id)); await Sharing.shareAsync(file.uri, { mimeType: 'text/calendar', UTI: 'public.calendar-event', dialogTitle: 'カレンダーで開く（保存結果を確認してください）' }); } finally { clearCalendarShare(); } }
