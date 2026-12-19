package app.rapier

import java.time.Instant
import java.time.ZoneId

internal data class ReminderRow(val file: String, val id: String, val title: String, val at: Long,
    val days: Int, val months: Int, val done: Long, val delivered: Long = 0,
    val weekdays: Int = 0, val snoozeMinutes: Int = 10, val snoozedUntil: Long = 0) {
    init {
        require(file.endsWith(".md", ignoreCase = true) && file.isNotBlank() && file.none { it == '/' || it == '\\' || it == '\u0000' })
        require(widgetNoteId(id)) { "Invalid reminder id" }
        require(title.length <= 512 && at in 1..ReminderTable.MAX_DATE && done in 0..ReminderTable.MAX_DATE && delivered in 0..ReminderTable.MAX_DATE)
        require(days >= 0 && months >= 0 && (days == 0 || months == 0))
        require(weekdays in 0..127 && (weekdays == 0 || days == 0 && months == 0))
        require(snoozeMinutes > 0 && snoozedUntil in 0..ReminderTable.MAX_DATE)
    }
    fun sameRule(other: ReminderRow) = id == other.id && at == other.at && days == other.days && months == other.months && weekdays == other.weekdays
}

internal data class ReminderAction(val token: String, val before: ReminderRow, val snoozedUntil: Long) {
    init {
        require(token.matches(Regex("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")))
        require(before.delivered > before.done && snoozedUntil in 0..ReminderTable.MAX_DATE &&
            (snoozedUntil == 0L || snoozedUntil > before.delivered))
    }
    fun project(row: ReminderRow): ReminderRow = if (row.sameRule(before) && row.done == before.done && row.snoozedUntil == before.snoozedUntil)
        row.copy(done = before.delivered, snoozedUntil = snoozedUntil) else row
}
internal object ReminderTable {
    const val MAX_DATE = 8_640_000_000_000_000L
    fun merge(before: List<ReminderRow>, incoming: List<ReminderRow>, actions: List<ReminderAction> = emptyList()): List<ReminderRow> {
        require(incoming.map { it.id }.toSet().size == incoming.size) { "The reminder table names a note twice" }
        val old = before.associateBy { it.id }
        return incoming.map { row ->
            val previous = old[row.id]?.takeIf { row.sameRule(it) }
            val received = row.copy(delivered = previous?.delivered ?: 0)
            val current = if (previous != null && previous.done > row.done)
                received.copy(done = previous.done, snoozedUntil = previous.snoozedUntil) else received
            actions.fold(current) { projected, action -> action.project(projected) }
        }
    }
    fun occurrence(row: ReminderRow, n: Long, zone: ZoneId): Long {
        if (n == 0L && row.weekdays == 0) return row.at
        return try {
            val anchor = Instant.ofEpochMilli(row.at).atZone(zone).toLocalDateTime()
            val dayOffset = if (row.weekdays == 0) Math.multiplyExact(n, row.days.toLong()) else {
                val offsets = (0..6).filter { row.weekdays and (1 shl ((anchor.dayOfWeek.value + it) % 7)) != 0 }
                Math.addExact(Math.multiplyExact(n / offsets.size, 7), offsets[(n % offsets.size).toInt()].toLong())
            }
            val value = anchor.plusDays(dayOffset)
                .plusMonths(Math.multiplyExact(n, row.months.toLong())).atZone(zone).toInstant().toEpochMilli()
            if (value > MAX_DATE) MAX_DATE + 1 else value
        } catch (_: ArithmeticException) { MAX_DATE + 1 }
          catch (_: java.time.DateTimeException) { MAX_DATE + 1 }
    }
    private fun firstAfter(row: ReminderRow, instant: Long, zone: ZoneId): Long {
        if (occurrence(row, 0, zone) > instant) return 0
        var high = 1L
        while (occurrence(row, high, zone) <= instant) high = Math.multiplyExact(high, 2)
        var low = 0L
        while (high - low > 1) {
            val mid = low + (high - low) / 2
            if (occurrence(row, mid, zone) <= instant) low = mid else high = mid
        }
        return high
    }
    fun next(row: ReminderRow, now: Long, zone: ZoneId = ZoneId.systemDefault()): Long? {
        require(now in 0..MAX_DATE)
        val handled = maxOf(row.done, row.delivered)
        if (row.snoozedUntil > handled) return row.snoozedUntil
        if (row.days == 0 && row.months == 0 && row.weekdays == 0) return row.at.takeIf { it > handled }
        val first = occurrence(row, 0, zone)
        if (first > now && first > handled) return first.takeIf { it <= MAX_DATE }
        val afterNow = firstAfter(row, now, zone)
        if (afterNow > 0) {
            val due = occurrence(row, afterNow - 1, zone)
            if (due > handled) return due
        }
        return occurrence(row, firstAfter(row, maxOf(now, handled), zone), zone).takeIf { it <= MAX_DATE }
    }
    fun due(rows: List<ReminderRow>, now: Long, zone: ZoneId = ZoneId.systemDefault()): List<Pair<ReminderRow, Long>> =
        rows.mapNotNull { row -> next(row, now, zone)?.takeIf { it <= now }?.let { row to it } }
            .sortedWith(compareBy({ it.second }, { it.first.file }))
}
