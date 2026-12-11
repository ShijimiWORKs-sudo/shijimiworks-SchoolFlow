package jp.shijimiworks.schoolflow.calendar

import java.util.TimeZone

/** Device-known IDs only. TimeZone's String lookup silently falls back to GMT. */
internal object CalendarTimeZoneIds {
  // getAvailableIDs is available from Android API 1; no desugaring is required.
  private val availableIds = TimeZone.getAvailableIDs().toSet()

  fun supports(id: String): Boolean = id.isNotEmpty() && id.length <= 80 && id in availableIds
}
