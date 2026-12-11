import ExpoModulesCore
import EventKit
import EventKitUI
import CryptoKit
import UIKit

private final class CalendarFailure: Exception {
  init(_ code: String) { super.init(name: "CalendarFailure", description: code, code: code) }
}

private final class CalendarFormDelegate: NSObject, EKEventEditViewDelegate {
  var finished: (() -> Void)?
  func eventEditViewController(_ controller: EKEventEditViewController, didCompleteWith action: EKEventEditViewAction) {
    // Even .saved does not establish which selected family calendar received the intended payload.
    controller.dismiss(animated: true) { self.finished?() }
  }
}

public final class SchoolFlowCalendarModule: Module {
  private let store = EKEventStore()
  private var formDelegate: CalendarFormDelegate?
  private var formPromise: Promise?
  private let markerPrefix = "schoolflow://calendar/"
  private let syntheticName = "SchoolFlow お試し専用（共有されません）"
  private let day: Double = 86_400_000

  public func definition() -> ModuleDefinition {
    Name("SchoolFlowCalendar")
    AsyncFunction("getPermission") { self.permission() }.runOnQueue(.main)
    AsyncFunction("requestPermission") { (promise: Promise) in
      let completion: (Bool, Error?) -> Void = { _, error in
        DispatchQueue.main.async {
          if error != nil { promise.reject("CALENDAR_PERMISSION_FAILED", "CALENDAR_PERMISSION_FAILED") }
          else { promise.resolve(self.permission()) }
        }
      }
      if #available(iOS 17.0, *) { self.store.requestFullAccessToEvents(completion: completion) }
      else { self.store.requestAccess(to: .event, completion: completion) }
    }.runOnQueue(.main)
    AsyncFunction("listCalendars") { () -> [[String: Any]] in
      try self.requirePermission(); return self.writableCalendars().map(self.calendarDTO)
    }.runOnQueue(.main)
    AsyncFunction("findDuplicates") { (input: [String: Any]) -> [[String: Any]] in
      try self.requirePermission()
      let target = try self.target(input)
      return try self.duplicates(input, calendar: target).map(self.eventDTO)
    }.runOnQueue(.main)
    AsyncFunction("createEvent") { (input: [String: Any]) -> [String: Any] in try self.create(input) }.runOnQueue(.main)
    AsyncFunction("updateEvent") { (input: [String: Any]) -> [String: Any] in try self.mutate(input, delete: false) }.runOnQueue(.main)
    AsyncFunction("deleteEvent") { (input: [String: Any]) -> [String: Any] in try self.mutate(input, delete: true) }.runOnQueue(.main)
    AsyncFunction("verifyEvent") { (input: [String: Any]) -> [String: Any] in
      try self.requirePermission()
      let id = try self.identifier(input, "eventId"), calendarId = try self.identifier(input, "calendarId"), marker = try self.marker(input)
      self.store.refreshSourcesIfNecessary()
      guard let event = self.store.event(withIdentifier: id), event.refresh() else { return ["status": "missing"] }
      guard self.owned(event, calendarId: calendarId, marker: marker) else { return ["status": "conflict"] }
      if let expected = input["expectedPayload"], !self.matches(event, data: try self.payload(expected)) { return ["status": "conflict"] }
      return ["status": "verified", "event": self.eventDTO(event)]
    }.runOnQueue(.main)
    AsyncFunction("openRegistration") { (input: [String: Any], promise: Promise) in
      try self.confirmed(input)
      guard self.formPromise == nil else { throw CalendarFailure("CALENDAR_BUSY") }
      let data = try self.payload(input["payload"])
      guard let presenter = self.appContext?.utilities?.currentViewController() else { throw CalendarFailure("CALENDAR_FORM_UNAVAILABLE") }
      let controller = EKEventEditViewController()
      controller.eventStore = self.store
      let event = EKEvent(eventStore: self.store)
      self.apply(data, to: event)
      controller.event = event
      let delegate = CalendarFormDelegate()
      delegate.finished = { [weak self] in
        self?.formPromise?.resolve(["status": "unknown"])
        self?.formPromise = nil; self?.formDelegate = nil
      }
      controller.editViewDelegate = delegate
      self.formDelegate = delegate; self.formPromise = promise
      presenter.present(controller, animated: true)
    }.runOnQueue(.main)
    AsyncFunction("createSyntheticCalendar") { (input: [String: Any]) -> [String: Any] in
      try self.confirmed(input); try self.requirePermission()
      if let existing = self.writableCalendars().first(where: { $0.title == self.syntheticName && $0.source.sourceType == .local }) {
        return self.calendarDTO(existing)
      }
      guard let source = self.store.sources.first(where: { $0.sourceType == .local }) else { throw CalendarFailure("CALENDAR_LOCAL_TEST_UNAVAILABLE") }
      let calendar = EKCalendar(for: .event, eventStore: self.store)
      calendar.title = self.syntheticName; calendar.source = source
      calendar.cgColor = UIColor(red: 0.125, green: 0.373, blue: 0.329, alpha: 1).cgColor
      try self.store.saveCalendar(calendar, commit: true)
      return self.calendarDTO(calendar)
    }.runOnQueue(.main)
  }

  private func permission() -> [String: String] {
    let authorization = EKEventStore.authorizationStatus(for: .event)
    if #available(iOS 17.0, *) {
      return ["status": authorization == .fullAccess ? "granted" : authorization == .notDetermined ? "undetermined" : "denied"]
    }
    return ["status": authorization == .authorized ? "granted" : authorization == .notDetermined ? "undetermined" : "denied"]
  }
  private func requirePermission() throws {
    if permission()["status"] != "granted" { throw CalendarFailure("CALENDAR_PERMISSION_DENIED") }
  }
  private func confirmed(_ input: [String: Any]) throws {
    guard input["confirmed"] as? Bool == true else { throw CalendarFailure("CALENDAR_CONFIRMATION_REQUIRED") }
  }
  private func identifier(_ input: [String: Any], _ key: String) throws -> String {
    guard let value = input[key] as? String, !value.isEmpty, value.count <= 1024 else { throw CalendarFailure("CALENDAR_INVALID_REQUEST") }
    return value
  }
  private func marker(_ input: [String: Any]) throws -> String {
    guard let value = input["marker"] as? String, UUID(uuidString: value) != nil else { throw CalendarFailure("CALENDAR_INVALID_MARKER") }
    return value.lowercased()
  }
  private func digest(_ parts: [String?]) -> String {
    let canonical = parts.map { value in value.map { "\($0.utf8.count):\($0)" } ?? "-1:" }.joined()
    return SHA256.hash(data: Data(canonical.utf8)).map { String(format: "%02x", $0) }.joined()
  }
  private func sourceType(_ source: EKSource) -> String {
    switch source.sourceType {
    case .local: return "local"
    case .exchange: return "exchange"
    case .calDAV: return "caldav"
    case .mobileMe: return "icloud"
    case .subscribed: return "subscribed"
    case .birthdays: return "birthdays"
    @unknown default: return "unknown"
    }
  }
  private func writableCalendars() -> [EKCalendar] { store.calendars(for: .event).filter { $0.allowsContentModifications && !$0.isSubscribed } }
  private func calendarDTO(_ calendar: EKCalendar) -> [String: Any] {
    // EventKit exposes source identifiers/titles, not a reliable Google owner e-mail address.
    let source = calendar.source!
    return ["id": calendar.calendarIdentifier, "title": calendar.title ?? "", "accountName": source.title ?? "",
      "accountType": sourceType(source), "owner": "", "sourceId": source.sourceIdentifier, "sourceName": source.title ?? "",
      "isLocal": source.sourceType == .local,
      "signature": digest([calendar.calendarIdentifier, calendar.title, source.sourceIdentifier, source.title, sourceType(source), String(calendar.allowsContentModifications)])]
  }
  private func target(_ input: [String: Any]) throws -> EKCalendar {
    let id = try identifier(input, "calendarId")
    guard let calendar = writableCalendars().first(where: { $0.calendarIdentifier == id }) else { throw CalendarFailure("CALENDAR_NOT_WRITABLE") }
    guard calendarDTO(calendar)["signature"] as? String == input["calendarSignature"] as? String else { throw CalendarFailure("CALENDAR_TARGET_CHANGED") }
    return calendar
  }
  private struct Payload {
    let title: String, start: Double, end: Double, allDay: Bool, zone: String
    let location: String?, notes: String?
  }
  private func payload(_ raw: Any?) throws -> Payload {
    guard let value = raw as? [String: Any], let originalTitle = value["title"] as? String,
      let start = value["startMs"] as? Double, let end = value["endMs"] as? Double,
      let allDay = value["allDay"] as? Bool, let zone = value["timeZone"] as? String else { throw CalendarFailure("CALENDAR_INVALID_PAYLOAD") }
    let title = originalTitle.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !title.isEmpty, title.utf16.count <= 120, !title.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }),
      start.isFinite, end.isFinite, start.rounded() == start, end.rounded() == end,
      start >= 946684800000, end < 4133980800000, end > start, end - start <= day * 366 else { throw CalendarFailure("CALENDAR_INVALID_PAYLOAD") }
    guard TimeZone(identifier: zone) != nil else { throw CalendarFailure("CALENDAR_INVALID_TIME_ZONE") }
    guard !allDay || (start.truncatingRemainder(dividingBy: day) == 0 && end.truncatingRemainder(dividingBy: day) == 0 && zone == "UTC") else { throw CalendarFailure("CALENDAR_INVALID_ALL_DAY") }
    let location = value["locationApproved"] as? Bool == true ? (value["location"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) : nil
    let notes = value["notesApproved"] as? Bool == true ? (value["notes"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) : nil
    if let location, location.utf16.count > 200 || location.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }) { throw CalendarFailure("CALENDAR_INVALID_LOCATION") }
    if let notes, notes.utf16.count > 1000 || notes.unicodeScalars.contains(where: { ($0.value < 32 && ![9, 10, 13].contains($0.value)) || $0.value == 127 }) { throw CalendarFailure("CALENDAR_INVALID_NOTES") }
    return Payload(title: title, start: start, end: end, allDay: allDay, zone: zone, location: location?.isEmpty == false ? location : nil, notes: notes?.isEmpty == false ? notes : nil)
  }
  private func apply(_ data: Payload, to event: EKEvent) {
    event.title = data.title; event.isAllDay = data.allDay
    event.timeZone = TimeZone(identifier: data.zone)
    event.startDate = Date(timeIntervalSince1970: data.start / 1000)
    event.endDate = Date(timeIntervalSince1970: data.end / 1000)
    event.location = data.location; event.notes = data.notes
  }
  private func normalized(_ title: String) -> String {
    title.precomposedStringWithCompatibilityMapping.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
  }
  private func boundedEvents(start: Double, calendar: EKCalendar) throws -> [EKEvent] {
    let predicate = store.predicateForEvents(withStart: Date(timeIntervalSince1970: (start - day) / 1000),
      end: Date(timeIntervalSince1970: (start + day + 1) / 1000), calendars: [calendar])
    let events = store.events(matching: predicate)
    if events.count > 202 { throw CalendarFailure("CALENDAR_QUERY_TOO_BROAD") }
    return events
  }
  private func duplicates(_ input: [String: Any], calendar: EKCalendar) throws -> [EKEvent] {
    guard let title = input["title"] as? String, !title.isEmpty, title.utf16.count <= 120,
      let start = input["startMs"] as? Double, start.isFinite, start >= 946684800000, start < 4133980800000 else { throw CalendarFailure("CALENDAR_INVALID_PAYLOAD") }
    return try boundedEvents(start: start, calendar: calendar).filter { normalized($0.title ?? "") == normalized(title) }
  }
  private func owned(_ event: EKEvent, calendarId: String, marker: String) -> Bool {
    event.calendar.calendarIdentifier == calendarId && event.url?.absoluteString == markerPrefix + marker
  }
  private func signature(_ event: EKEvent) -> String {
    // The target event only. Attendee/alarm data are hashed transiently, never returned or logged.
    var parts: [String?] = [event.eventIdentifier, event.calendar.calendarIdentifier, event.title,
      String(event.startDate.timeIntervalSince1970), String(event.endDate.timeIntervalSince1970), String(event.isAllDay),
      event.timeZone?.identifier, event.location, event.notes, event.url?.absoluteString,
      event.lastModifiedDate.map { String($0.timeIntervalSince1970) }, String(event.status.rawValue), String(event.availability.rawValue),
      String(event.hasRecurrenceRules), event.organizer?.url.absoluteString]
    parts += (event.recurrenceRules ?? []).map { $0.description }
    parts += (event.alarms ?? []).map { "\($0.relativeOffset)|\($0.absoluteDate?.timeIntervalSince1970 ?? 0)|\($0.proximity.rawValue)" }.sorted()
    parts += (event.attendees ?? []).map { "\($0.url.absoluteString)|\($0.participantRole.rawValue)|\($0.participantStatus.rawValue)|\($0.participantType.rawValue)" }.sorted()
    return digest(parts)
  }
  private func eventDTO(_ event: EKEvent) -> [String: Any] {
    let own = event.url?.absoluteString.hasPrefix(markerPrefix) == true
    return ["eventId": event.eventIdentifier ?? "", "calendarId": event.calendar.calendarIdentifier,
      "title": event.title ?? "", "startMs": event.startDate.timeIntervalSince1970 * 1000,
      "endMs": event.endDate.timeIntervalSince1970 * 1000, "allDay": event.isAllDay,
      "signature": own ? signature(event) : "", "marker": own ? String(event.url!.absoluteString.dropFirst(markerPrefix.count)) as Any : NSNull(), "appOwned": own]
  }
  private func matches(_ event: EKEvent, data: Payload) -> Bool {
    event.title == data.title && abs(event.startDate.timeIntervalSince1970 * 1000 - data.start) < 1 &&
      abs(event.endDate.timeIntervalSince1970 * 1000 - data.end) < 1 && event.isAllDay == data.allDay &&
      (event.location ?? "") == (data.location ?? "") && (event.notes ?? "") == (data.notes ?? "") && !event.hasRecurrenceRules
  }
  private func create(_ input: [String: Any]) throws -> [String: Any] {
    try confirmed(input); try requirePermission()
    let calendar = try target(input), marker = try marker(input), data = try payload(input["payload"])
    store.refreshSourcesIfNecessary()
    let nearby = try boundedEvents(start: data.start, calendar: calendar)
    let existing = nearby.filter { owned($0, calendarId: calendar.calendarIdentifier, marker: marker) }
    if existing.count > 1 { return ["status": "conflict"] }
    if let existing = existing.first {
      guard existing.refresh() else { return ["status": "unknown"] }
      return matches(existing, data: data) ? ["status": "registered", "event": eventDTO(existing)] : ["status": "conflict"]
    }
    let duplicates = nearby.filter { normalized($0.title ?? "") == normalized(data.title) }
    if !duplicates.isEmpty && input["allowDuplicate"] as? Bool != true { return ["status": "duplicate", "candidates": duplicates.map(eventDTO)] }
    let event = EKEvent(eventStore: store)
    event.calendar = calendar; event.url = URL(string: markerPrefix + marker); apply(data, to: event)
    do {
      try store.save(event, span: .thisEvent, commit: true)
      guard let id = event.eventIdentifier, let saved = store.event(withIdentifier: id),
        owned(saved, calendarId: calendar.calendarIdentifier, marker: marker), matches(saved, data: data) else { return ["status": "unknown"] }
      return ["status": "registered", "event": eventDTO(saved)]
    } catch { return ["status": "unknown"] }
  }
  private func mutate(_ input: [String: Any], delete: Bool) throws -> [String: Any] {
    try confirmed(input); try requirePermission()
    let calendar = try target(input), marker = try marker(input), id = try identifier(input, "eventId")
    store.refreshSourcesIfNecessary()
    guard let event = store.event(withIdentifier: id), owned(event, calendarId: calendar.calendarIdentifier, marker: marker),
      signature(event) == input["expectedSignature"] as? String, !event.hasRecurrenceRules else { return ["status": "conflict"] }
    let data = delete ? nil : try payload(input["payload"])
    // EventKit has no atomic compare-and-swap. Refresh and compare immediately before the single save.
    guard event.refresh(), signature(event) == input["expectedSignature"] as? String else { return ["status": "conflict"] }
    do {
      if delete {
        try store.remove(event, span: .thisEvent, commit: true)
        let remaining = store.event(withIdentifier: id)
        return ["status": remaining == nil || remaining?.refresh() == false ? "deleted" : "unknown"]
      }
      apply(data!, to: event); try store.save(event, span: .thisEvent, commit: true)
      guard let savedId = event.eventIdentifier, let saved = store.event(withIdentifier: savedId),
        owned(saved, calendarId: calendar.calendarIdentifier, marker: marker), matches(saved, data: data!) else { return ["status": "unknown"] }
      return ["status": "updated", "event": eventDTO(saved)]
    } catch { return ["status": "unknown"] }
  }
}
