import {requireNativeModule} from "expo-modules-core";
import {approvedCalendarPayload} from "./payload";
import type {SchoolFlowCalendarBridge} from "./types";
export * from "./types";
export {approvedCalendarPayload, normalizeCalendarTitle} from "./payload";

const native = requireNativeModule<SchoolFlowCalendarBridge>("SchoolFlowCalendar");
/** Native code repeats validation, confirmation, ownership and permission checks. */
const calendar: SchoolFlowCalendarBridge = {
  getPermission: () => native.getPermission(),
  requestPermission: () => native.requestPermission(),
  listCalendars: () => native.listCalendars(),
  findDuplicates: (request) => native.findDuplicates(request),
  createEvent: (request) => native.createEvent({...request, payload: approvedCalendarPayload(request.payload)}),
  updateEvent: (request) => native.updateEvent({...request, payload: approvedCalendarPayload(request.payload)}),
  deleteEvent: (request) => native.deleteEvent(request),
  verifyEvent: (request) => native.verifyEvent({...request, ...(request.expectedPayload ? {expectedPayload: approvedCalendarPayload(request.expectedPayload)} : {})}),
  openRegistration: (request) => native.openRegistration({...request, payload: approvedCalendarPayload(request.payload)}),
  createSyntheticCalendar: (request) => native.createSyntheticCalendar(request),
};
export default calendar;
