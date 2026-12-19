package app.rapier

internal data class ReminderDeliveryState(val notificationsAllowed: Boolean, val exact: Boolean,
    val blocked: Boolean = !notificationsAllowed, val scheduled: Boolean = false)

internal object ReminderDelivery {
    fun refresh(saved: List<ReminderRow>, now: Long, access: ReminderDeliveryState,
        post: (ReminderRow) -> Boolean, persist: (List<ReminderRow>) -> Unit,
        arm: (Long) -> Boolean, cancel: () -> Unit): ReminderDeliveryState {
        if (!access.notificationsAllowed) {
            cancel()
            return access.copy(blocked = true, scheduled = false)
        }
        var rows = saved
        var blocked = false
        for ((row, at) in ReminderTable.due(rows, now)) {
            if (!post(row.copy(delivered = at))) { blocked = true; continue }
            rows = rows.map { if (it.id == row.id) it.copy(delivered = at) else it }
            persist(rows)
        }
        val next = rows.mapNotNull { ReminderTable.next(it, now) }.minOrNull()
        if (blocked || next == null) {
            cancel()
            return access.copy(blocked = blocked, scheduled = false)
        }
        return access.copy(exact = arm(next), blocked = false, scheduled = true)
    }
}
