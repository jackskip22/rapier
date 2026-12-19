package app.rapier

import java.time.ZoneId
import java.time.ZonedDateTime

fun main() {
    var checks = 0
    fun expect(value: Boolean, message: String) { check(value) { message }; checks++ }
    val now = 1790902800000L
    val row = ReminderRow("Note.md", "phone:1", "Words", now - 1000, 0, 0, 0, snoozeMinutes = 17)
    val zone = ZoneId.of("America/New_York")
    val anchor = ZonedDateTime.parse("2026-01-31T09:15:00-05:00[America/New_York]").toInstant().toEpochMilli()
    val custom = row.copy(at = anchor, months = 2)
    expect(ReminderTable.occurrence(custom, 1, zone) == ZonedDateTime.parse("2026-03-31T09:15:00-04:00[America/New_York]").toInstant().toEpochMilli(), "Custom months preserve month-end and local time")
    var alarm: Long? = 12; var saved = listOf(custom)
    val access = ReminderDeliveryState(true, true)
    ReminderDelivery.refresh(emptyList(), now, access, { true }, { saved = it }, { alarm = it; true }, { alarm = null })
    expect(alarm == null, "Removing all reminders cancels the native clock alarm")
    val pending = row.copy(done = now, snoozedUntil = now + 17 * 60000)
    ReminderDelivery.refresh(listOf(pending), now, access, { false }, { saved = it }, { alarm = it; true }, { alarm = null })
    expect(alarm == now + 17 * 60000, "Snooze remains scheduled without a page or an occurrence horizon")
    val spring = ZonedDateTime.parse("2026-03-01T09:15:00-05:00[America/New_York]").toInstant().toEpochMilli()
    val weeks = row.copy(at = spring, days = 14)
    expect(ReminderTable.occurrence(weeks, 1, zone) == ZonedDateTime.parse("2026-03-15T09:15:00-04:00[America/New_York]").toInstant().toEpochMilli(), "Custom weeks keep their local clock across DST")
    val days = row.copy(at = anchor, days = 3)
    expect(ReminderTable.occurrence(days, 1, zone) == ZonedDateTime.parse("2026-02-03T09:15:00-05:00[America/New_York]").toInstant().toEpochMilli(), "Custom days cross month boundaries")
    val years = row.copy(at = anchor, months = 24)
    expect(ReminderTable.occurrence(years, 1, zone) == ZonedDateTime.parse("2028-01-31T09:15:00-05:00[America/New_York]").toInstant().toEpochMilli(), "Custom years carry the same native month projection")
    val late = row.copy(delivered = 0)
    var persisted = false
    ReminderDelivery.refresh(listOf(late), now, ReminderDeliveryState(false, true), { error("permission refused") }, { persisted = true }, { error("permission refused") }, {})
    expect(!persisted && ReminderTable.next(late, now) == late.at, "Notification denial keeps the due occurrence unconsumed")
    println("PASS X12 native $checks checks: custom days/weeks/months/years calendar projection; snooze and cancel schedules; notification denial keeps the occurrence")
}
