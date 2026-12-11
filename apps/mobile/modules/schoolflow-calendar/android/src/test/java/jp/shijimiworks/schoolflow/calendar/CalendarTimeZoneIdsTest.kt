package jp.shijimiworks.schoolflow.calendar

import java.util.TimeZone
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CalendarTimeZoneIdsTest {
  @Test fun requiredCalendarZonesAreSupported() {
    assertTrue(CalendarTimeZoneIds.supports("UTC"))
    assertTrue(CalendarTimeZoneIds.supports("Asia/Tokyo"))
  }

  @Test fun unknownIdsAreRejectedInsteadOfBecomingGmt() {
    val unknown = "SchoolFlow/Not_A_Time_Zone"
    assertEquals("GMT", TimeZone.getTimeZone(unknown).id)
    assertFalse(CalendarTimeZoneIds.supports(unknown))
    assertFalse(CalendarTimeZoneIds.supports("UTC+99:00"))
  }

  @Test fun emptyWhitespaceControlAndOversizedValuesAreRejected() {
    for (id in listOf("", " UTC", "UTC\n", "Asia/Tokyo\u0000", "A".repeat(81))) {
      assertFalse(CalendarTimeZoneIds.supports(id))
    }
  }
}
