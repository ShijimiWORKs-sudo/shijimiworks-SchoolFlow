package jp.shijimiworks.schoolflow.calendar

import android.Manifest
import android.content.ContentProviderOperation
import android.content.ContentUris
import android.content.ContentValues
import android.content.Intent
import android.content.OperationApplicationException
import android.content.pm.PackageManager
import android.provider.CalendarContract
import android.provider.CalendarContract.Calendars
import android.provider.CalendarContract.Events
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.security.MessageDigest
import java.text.Normalizer
import java.time.ZoneId
import java.util.Locale

private class CalendarFailure(code: String) : CodedException(code, code, null)
private const val DAY = 86_400_000L
private const val SYNTHETIC_ACCOUNT = "SchoolFlow Synthetic (device only)"
private const val SYNTHETIC_NAME = "SchoolFlow お試し専用（共有されません）"
private const val MARKER_PREFIX = "schoolflow://calendar/"
private const val FORM_REQUEST = 61423

class SchoolFlowCalendarModule : Module() {
  private val guard = Any()
  private var formPromise: Promise? = null
  private val context get() = appContext.reactContext ?: throw CalendarFailure("CALENDAR_UNAVAILABLE")
  private val resolver get() = context.contentResolver
  private val packageName get() = context.packageName

  override fun definition() = ModuleDefinition {
    Name("SchoolFlowCalendar")
    AsyncFunction("getPermission") { permission() }
    AsyncFunction("requestPermission") { promise: Promise ->
      val permissions = appContext.permissions ?: throw CalendarFailure("CALENDAR_UNAVAILABLE")
      permissions.askForPermissions({ promise.resolve(permission()) }, Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("listCalendars") { synchronized(guard) { requirePermission(); calendars() } }
    AsyncFunction("findDuplicates") { input: Map<String, Any?> -> synchronized(guard) {
      requirePermission(); target(input); duplicates(input)
    } }
    AsyncFunction("createEvent") { input: Map<String, Any?> -> synchronized(guard) { create(input) } }
    AsyncFunction("updateEvent") { input: Map<String, Any?> -> synchronized(guard) { mutate(input, false) } }
    AsyncFunction("deleteEvent") { input: Map<String, Any?> -> synchronized(guard) { mutate(input, true) } }
    AsyncFunction("verifyEvent") { input: Map<String, Any?> -> synchronized(guard) {
      requirePermission()
      val id = identifier(input, "eventId"); val calendarId = identifier(input, "calendarId")
      val marker = marker(input)
      val row = eventRow(id)
      val expected = input["expectedPayload"]?.let { payload(it) }
      when {
        row == null -> mapOf("status" to "missing")
        !owned(row, marker, calendarId) -> mapOf("status" to "conflict")
        expected != null && !matches(row, expected) -> mapOf("status" to "conflict")
        else -> mapOf("status" to "verified", "event" to dto(row))
      }
    } }
    AsyncFunction("openRegistration") { input: Map<String, Any?>, promise: Promise ->
      confirmed(input)
      if (formPromise != null) throw CalendarFailure("CALENDAR_BUSY")
      val data = payload(input["payload"])
      val activity = appContext.currentActivity ?: throw CalendarFailure("CALENDAR_UNAVAILABLE")
      val intent = Intent(Intent.ACTION_INSERT).setData(Events.CONTENT_URI)
        .putExtra(Events.TITLE, data.title)
        .putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, data.start)
        .putExtra(CalendarContract.EXTRA_EVENT_END_TIME, data.end)
        .putExtra(CalendarContract.EXTRA_EVENT_ALL_DAY, data.allDay)
      data.location?.let { intent.putExtra(Events.EVENT_LOCATION, it) }
      data.notes?.let { intent.putExtra(Events.DESCRIPTION, it) }
      if (intent.resolveActivity(context.packageManager) == null) throw CalendarFailure("CALENDAR_FORM_UNAVAILABLE")
      formPromise = promise
      try { activity.startActivityForResult(intent, FORM_REQUEST) }
      catch (_: Exception) { formPromise = null; throw CalendarFailure("CALENDAR_FORM_UNAVAILABLE") }
    }.runOnQueue(Queues.MAIN)
    OnActivityResult { _, (requestCode, _, _) ->
      if (requestCode == FORM_REQUEST) {
        // Android calendar apps do not consistently return a saved event URI or cancellation result.
        formPromise?.resolve(mapOf("status" to "unknown")); formPromise = null
      }
    }
    AsyncFunction("createSyntheticCalendar") { input: Map<String, Any?> -> synchronized(guard) {
      confirmed(input); requirePermission()
      calendars().firstOrNull { it["accountName"] == SYNTHETIC_ACCOUNT && it["isLocal"] == true }
        ?: run {
          val uri = Calendars.CONTENT_URI.buildUpon()
            .appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER, "true")
            .appendQueryParameter(Calendars.ACCOUNT_NAME, SYNTHETIC_ACCOUNT)
            .appendQueryParameter(Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL).build()
          val values = ContentValues().apply {
            put(Calendars.ACCOUNT_NAME, SYNTHETIC_ACCOUNT); put(Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL)
            put(Calendars.NAME, "schoolflow_synthetic"); put(Calendars.CALENDAR_DISPLAY_NAME, SYNTHETIC_NAME)
            put(Calendars.CALENDAR_COLOR, 0x205F54); put(Calendars.CALENDAR_ACCESS_LEVEL, Calendars.CAL_ACCESS_OWNER)
            put(Calendars.OWNER_ACCOUNT, SYNTHETIC_ACCOUNT); put(Calendars.VISIBLE, 1)
            put(Calendars.SYNC_EVENTS, 0); put(Calendars.CALENDAR_TIME_ZONE, "Asia/Tokyo")
          }
          val id = resolver.insert(uri, values)?.lastPathSegment ?: throw CalendarFailure("CALENDAR_UNAVAILABLE")
          calendars().firstOrNull { it["id"] == id } ?: throw CalendarFailure("CALENDAR_UNAVAILABLE")
        }
    } }
  }

  private fun permission(): Map<String, String> = mapOf("status" to if (
    context.checkSelfPermission(Manifest.permission.READ_CALENDAR) == PackageManager.PERMISSION_GRANTED &&
    context.checkSelfPermission(Manifest.permission.WRITE_CALENDAR) == PackageManager.PERMISSION_GRANTED
  ) "granted" else "denied")
  private fun requirePermission() { if (permission()["status"] != "granted") throw CalendarFailure("CALENDAR_PERMISSION_DENIED") }
  private fun confirmed(input: Map<String, Any?>) { if (input["confirmed"] != true) throw CalendarFailure("CALENDAR_CONFIRMATION_REQUIRED") }
  private fun identifier(input: Map<String, Any?>, key: String): String {
    val value = input[key] as? String ?: throw CalendarFailure("CALENDAR_INVALID_REQUEST")
    if (!Regex("^[0-9]{1,19}$").matches(value)) throw CalendarFailure("CALENDAR_INVALID_REQUEST")
    return value
  }
  private fun marker(input: Map<String, Any?>): String {
    val value = input["marker"] as? String ?: throw CalendarFailure("CALENDAR_INVALID_MARKER")
    if (!Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$").matches(value)) throw CalendarFailure("CALENDAR_INVALID_MARKER")
    return value.lowercase(Locale.ROOT)
  }
  private fun string(row: Map<String, String?>, key: String) = row[key] ?: ""
  private fun digest(parts: List<String?>): String {
    val canonical = parts.joinToString("") { if (it == null) "-1:" else "${it.toByteArray(Charsets.UTF_8).size}:$it" }
    return MessageDigest.getInstance("SHA-256").digest(canonical.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
  }
  private fun rows(uri: android.net.Uri, columns: Array<String>, selection: String?, args: Array<String>?, limit: Int = 202): List<Map<String, String?>> {
    val result = mutableListOf<Map<String, String?>>()
    val cursor = resolver.query(uri, columns, selection, args, null) ?: throw CalendarFailure("CALENDAR_UNAVAILABLE")
    cursor.use { while (it.moveToNext()) {
      if (result.size >= limit) throw CalendarFailure("CALENDAR_QUERY_TOO_BROAD")
      result.add(columns.mapIndexed { i, column -> column to if (it.isNull(i)) null else it.getString(i) }.toMap())
    } }
    return result
  }
  private val calendarColumns = arrayOf(Calendars._ID, Calendars.CALENDAR_DISPLAY_NAME, Calendars.ACCOUNT_NAME,
    Calendars.ACCOUNT_TYPE, Calendars.OWNER_ACCOUNT, Calendars.CALENDAR_ACCESS_LEVEL, Calendars.VISIBLE)
  private fun calendars(): List<Map<String, Any>> = rows(Calendars.CONTENT_URI, calendarColumns,
    "${Calendars.CALENDAR_ACCESS_LEVEL} >= ?", arrayOf(Calendars.CAL_ACCESS_CONTRIBUTOR.toString())).map { row ->
    val account = string(row, Calendars.ACCOUNT_NAME); val type = string(row, Calendars.ACCOUNT_TYPE)
    mapOf("id" to string(row, Calendars._ID), "title" to string(row, Calendars.CALENDAR_DISPLAY_NAME),
      "accountName" to account, "accountType" to type, "owner" to string(row, Calendars.OWNER_ACCOUNT),
      "sourceId" to "$type:$account", "sourceName" to account,
      "isLocal" to (type == CalendarContract.ACCOUNT_TYPE_LOCAL),
      "signature" to digest(calendarColumns.filter { it != Calendars.VISIBLE }.map { row[it] }))
  }
  private fun target(input: Map<String, Any?>): Map<String, Any> {
    val id = identifier(input, "calendarId")
    val target = calendars().firstOrNull { it["id"] == id } ?: throw CalendarFailure("CALENDAR_NOT_WRITABLE")
    if (target["signature"] != input["calendarSignature"]) throw CalendarFailure("CALENDAR_TARGET_CHANGED")
    return target
  }
  private data class Payload(val title: String, val start: Long, val end: Long, val allDay: Boolean, val zone: String, val location: String?, val notes: String?)
  private fun payload(raw: Any?): Payload {
    val value = raw as? Map<*, *> ?: throw CalendarFailure("CALENDAR_INVALID_PAYLOAD")
    val title = (value["title"] as? String)?.trim() ?: ""
    val startValue = value["startMs"] as? Number ?: throw CalendarFailure("CALENDAR_INVALID_PAYLOAD")
    val endValue = value["endMs"] as? Number ?: throw CalendarFailure("CALENDAR_INVALID_PAYLOAD")
    val start = startValue.toLong(); val end = endValue.toLong()
    val allDay = value["allDay"] as? Boolean ?: throw CalendarFailure("CALENDAR_INVALID_PAYLOAD")
    val zone = value["timeZone"] as? String ?: throw CalendarFailure("CALENDAR_INVALID_PAYLOAD")
    if (title.isEmpty() || title.length > 120 || title.any { it.code < 32 || it.code == 127 } ||
      startValue.toDouble() != start.toDouble() || endValue.toDouble() != end.toDouble() ||
      start < 946684800000L || end >= 4133980800000L || end <= start || end - start > 366 * DAY)
      throw CalendarFailure("CALENDAR_INVALID_PAYLOAD")
    try { ZoneId.of(zone) } catch (_: Exception) { throw CalendarFailure("CALENDAR_INVALID_TIME_ZONE") }
    if (allDay && (start % DAY != 0L || end % DAY != 0L || zone != "UTC")) throw CalendarFailure("CALENDAR_INVALID_ALL_DAY")
    val location = if (value["locationApproved"] == true) (value["location"] as? String)?.trim()?.takeIf { it.isNotEmpty() } else null
    val notes = if (value["notesApproved"] == true) (value["notes"] as? String)?.trim()?.takeIf { it.isNotEmpty() } else null
    if (location != null && (location.length > 200 || location.any { it.code < 32 || it.code == 127 })) throw CalendarFailure("CALENDAR_INVALID_LOCATION")
    if (notes != null && (notes.length > 1000 || notes.any { it.code < 32 && it != '\n' && it != '\r' && it != '\t' || it.code == 127 })) throw CalendarFailure("CALENDAR_INVALID_NOTES")
    return Payload(title, start, end, allDay, zone, location, notes)
  }
  private val eventColumns = arrayOf(Events._ID, Events.CALENDAR_ID, Events.TITLE, Events.DTSTART, Events.DTEND,
    Events.ALL_DAY, Events.EVENT_TIMEZONE, Events.EVENT_END_TIMEZONE, Events.EVENT_LOCATION, Events.DESCRIPTION,
    Events.CUSTOM_APP_URI, Events.CUSTOM_APP_PACKAGE, Events.RRULE, Events.RDATE, Events.EXRULE, Events.EXDATE,
    Events.DURATION, Events.STATUS, Events.AVAILABILITY, Events.ACCESS_LEVEL, Events.HAS_ALARM, Events.HAS_ATTENDEE_DATA)
  private fun eventRow(id: String): Map<String, String?>? = rows(Events.CONTENT_URI, eventColumns,
    "${Events._ID}=? AND ${Events.DELETED}=0", arrayOf(id), 1).firstOrNull()
  private fun owned(row: Map<String, String?>, marker: String, calendarId: String) =
    row[Events.CUSTOM_APP_PACKAGE] == packageName && row[Events.CUSTOM_APP_URI] == MARKER_PREFIX + marker && row[Events.CALENDAR_ID] == calendarId
  private fun children(row: Map<String, String?>): List<Pair<android.net.Uri, List<Map<String, String?>>>> {
    val id = string(row, Events._ID)
    return listOf(
      CalendarContract.Reminders.CONTENT_URI to rows(CalendarContract.Reminders.CONTENT_URI,
        arrayOf(CalendarContract.Reminders._ID, CalendarContract.Reminders.EVENT_ID, CalendarContract.Reminders.MINUTES, CalendarContract.Reminders.METHOD),
        "${CalendarContract.Reminders.EVENT_ID}=?", arrayOf(id)),
      CalendarContract.Attendees.CONTENT_URI to rows(CalendarContract.Attendees.CONTENT_URI,
        arrayOf(CalendarContract.Attendees._ID, CalendarContract.Attendees.EVENT_ID, CalendarContract.Attendees.ATTENDEE_EMAIL,
          CalendarContract.Attendees.ATTENDEE_NAME, CalendarContract.Attendees.ATTENDEE_TYPE, CalendarContract.Attendees.ATTENDEE_STATUS, CalendarContract.Attendees.ATTENDEE_RELATIONSHIP),
        "${CalendarContract.Attendees.EVENT_ID}=?", arrayOf(id)))
  }
  private fun signature(row: Map<String, String?>, related: List<Pair<android.net.Uri, List<Map<String, String?>>>> = children(row)) =
    digest(eventColumns.map { row[it] } + related.flatMap { (_, records) -> records.sortedBy { it["_id"] }.flatMap { record -> record.toSortedMap().flatMap { listOf(it.key, it.value) } } })
  private fun dto(row: Map<String, String?>): Map<String, Any?> {
    val own = row[Events.CUSTOM_APP_PACKAGE] == packageName && row[Events.CUSTOM_APP_URI]?.startsWith(MARKER_PREFIX) == true
    return mapOf("eventId" to string(row, Events._ID), "calendarId" to string(row, Events.CALENDAR_ID),
      "title" to string(row, Events.TITLE), "startMs" to (row[Events.DTSTART]?.toLongOrNull() ?: 0L),
      "endMs" to (row[Events.DTEND]?.toLongOrNull() ?: 0L), "allDay" to (row[Events.ALL_DAY] == "1"),
      "signature" to if (own) signature(row) else "", "marker" to if (own) row[Events.CUSTOM_APP_URI]?.removePrefix(MARKER_PREFIX) else null,
      "appOwned" to own)
  }
  private fun normalized(title: String) = Normalizer.normalize(title, Normalizer.Form.NFKC).trim().lowercase(Locale.ROOT).replace(Regex("\\s+"), " ")
  private fun duplicates(input: Map<String, Any?>): List<Map<String, Any?>> {
    val calendarId = identifier(input, "calendarId")
    val title = input["title"] as? String ?: throw CalendarFailure("CALENDAR_INVALID_PAYLOAD")
    val start = (input["startMs"] as? Number)?.toLong() ?: throw CalendarFailure("CALENDAR_INVALID_PAYLOAD")
    val end = (input["endMs"] as? Number)?.toLong() ?: throw CalendarFailure("CALENDAR_INVALID_PAYLOAD")
    if (title.isBlank() || title.length > 120 || start < 946684800000L || end >= 4133980800000L || end <= start) throw CalendarFailure("CALENDAR_INVALID_PAYLOAD")
    // Instances includes occurrences of an existing repeating event without fetching its series.
    // Minimal columns only, one selected calendar, +/- one day around the proposed start.
    val columns = arrayOf(CalendarContract.Instances.EVENT_ID, CalendarContract.Instances.CALENDAR_ID,
      CalendarContract.Instances.TITLE, CalendarContract.Instances.BEGIN, CalendarContract.Instances.END, CalendarContract.Instances.ALL_DAY)
    val builder = CalendarContract.Instances.CONTENT_URI.buildUpon()
    ContentUris.appendId(builder, start - DAY); ContentUris.appendId(builder, start + DAY + 1)
    return rows(builder.build(), columns, "${CalendarContract.Instances.CALENDAR_ID}=?", arrayOf(calendarId)).filter {
      normalized(string(it, CalendarContract.Instances.TITLE)) == normalized(title)
    }.mapNotNull { occurrence ->
      eventRow(string(occurrence, CalendarContract.Instances.EVENT_ID))?.let { event ->
        dto(event) + mapOf("startMs" to (occurrence[CalendarContract.Instances.BEGIN]?.toLongOrNull() ?: 0L),
          "endMs" to (occurrence[CalendarContract.Instances.END]?.toLongOrNull() ?: 0L))
      }
    }
  }
  private fun values(data: Payload): ContentValues = ContentValues().apply {
    put(Events.TITLE, data.title); put(Events.DTSTART, data.start); put(Events.DTEND, data.end)
    put(Events.ALL_DAY, if (data.allDay) 1 else 0); put(Events.EVENT_TIMEZONE, data.zone)
    put(Events.EVENT_END_TIMEZONE, data.zone)
    if (data.location == null) putNull(Events.EVENT_LOCATION) else put(Events.EVENT_LOCATION, data.location)
    if (data.notes == null) putNull(Events.DESCRIPTION) else put(Events.DESCRIPTION, data.notes)
  }
  private fun matches(row: Map<String, String?>, data: Payload) =
    row[Events.TITLE] == data.title && row[Events.DTSTART]?.toLongOrNull() == data.start &&
    row[Events.DTEND]?.toLongOrNull() == data.end && (row[Events.ALL_DAY] == "1") == data.allDay &&
    string(row, Events.EVENT_LOCATION) == (data.location ?: "") && string(row, Events.DESCRIPTION) == (data.notes ?: "") &&
    string(row, Events.RRULE).isEmpty() && string(row, Events.RDATE).isEmpty()
  private fun create(input: Map<String, Any?>): Map<String, Any?> {
    confirmed(input); requirePermission(); target(input)
    val calendarId = identifier(input, "calendarId"); val marker = marker(input); val data = payload(input["payload"])
    val existing = rows(Events.CONTENT_URI, eventColumns,
      "${Events.CALENDAR_ID}=? AND ${Events.CUSTOM_APP_PACKAGE}=? AND ${Events.CUSTOM_APP_URI}=? AND ${Events.DELETED}=0",
      arrayOf(calendarId, packageName, MARKER_PREFIX + marker), 2)
    if (existing.size > 1) return mapOf("status" to "conflict")
    if (existing.isNotEmpty()) return if (matches(existing.first(), data)) mapOf("status" to "registered", "event" to dto(existing.first())) else mapOf("status" to "conflict")
    val candidates = duplicates(input + mapOf("title" to data.title, "startMs" to data.start, "endMs" to data.end))
    if (candidates.isNotEmpty() && input["allowDuplicate"] != true) return mapOf("status" to "duplicate", "candidates" to candidates)
    // Do not set sync-adapter-only fields or append document-derived data to description.
    val record = values(data).apply {
      put(Events.CALENDAR_ID, calendarId.toLong()); put(Events.CUSTOM_APP_PACKAGE, packageName)
      put(Events.CUSTOM_APP_URI, MARKER_PREFIX + marker)
    }
    return try {
      val uri = resolver.insert(Events.CONTENT_URI, record) ?: return mapOf("status" to "unknown")
      val row = uri.lastPathSegment?.let { eventRow(it) }
      if (row != null && owned(row, marker, calendarId) && matches(row, data)) mapOf("status" to "registered", "event" to dto(row)) else mapOf("status" to "unknown")
    } catch (_: Exception) { mapOf("status" to "unknown") }
  }
  private fun assertion(uri: android.net.Uri, row: Map<String, String?>): ContentProviderOperation {
    val expected = ContentValues().apply { row.forEach { (key, value) -> if (value == null) putNull(key) else put(key, value) } }
    return ContentProviderOperation.newAssertQuery(uri).withSelection("_id=?", arrayOf(row["_id"]!!)).withValues(expected).withExpectedCount(1).build()
  }
  private fun mutate(input: Map<String, Any?>, delete: Boolean): Map<String, Any?> {
    confirmed(input); requirePermission(); target(input)
    val calendarId = identifier(input, "calendarId"); val id = identifier(input, "eventId"); val marker = marker(input)
    val row = eventRow(id) ?: return mapOf("status" to "conflict")
    if (!owned(row, marker, calendarId)) return mapOf("status" to "conflict")
    val related = children(row)
    if (signature(row, related) != input["expectedSignature"] || !string(row, Events.RRULE).isEmpty() || !string(row, Events.RDATE).isEmpty()) return mapOf("status" to "conflict")
    val data = if (delete) null else payload(input["payload"])
    val operations = arrayListOf(assertion(Events.CONTENT_URI, row))
    // Atomically reject newly inserted/edited attendee or reminder rows before modifying the event.
    related.forEach { (uri, records) ->
      operations.add(ContentProviderOperation.newAssertQuery(uri).withSelection("event_id=?", arrayOf(id)).withExpectedCount(records.size).build())
      records.forEach { operations.add(assertion(uri, it)) }
    }
    val selection = "${Events._ID}=? AND ${Events.CALENDAR_ID}=? AND ${Events.CUSTOM_APP_PACKAGE}=? AND ${Events.CUSTOM_APP_URI}=? AND ${Events.DELETED}=0"
    val args = arrayOf(id, calendarId, packageName, MARKER_PREFIX + marker)
    operations.add((if (delete) ContentProviderOperation.newDelete(Events.CONTENT_URI) else ContentProviderOperation.newUpdate(Events.CONTENT_URI).withValues(values(data!!)))
      .withSelection(selection, args).withExpectedCount(1).build())
    return try {
      resolver.applyBatch(CalendarContract.AUTHORITY, operations)
      val after = eventRow(id)
      if (delete) mapOf("status" to if (after == null) "deleted" else "unknown")
      else if (after != null && owned(after, marker, calendarId) && matches(after, data!!)) mapOf("status" to "updated", "event" to dto(after))
      else mapOf("status" to "unknown")
    } catch (_: OperationApplicationException) { mapOf("status" to "conflict") }
      catch (_: Exception) { mapOf("status" to "unknown") }
  }
}
