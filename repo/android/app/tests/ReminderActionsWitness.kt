package app.rapier

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException
import java.io.FileOutputStream
import java.nio.file.Files
import java.time.ZoneId
import java.time.ZonedDateTime
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

object LockedNotes {
    fun projectionHidden(context: Context, id: String) = false
}

class Context(val root: File) {
    val filesDir = File(root, "files").apply { mkdirs() }
    val noBackupFilesDir = File(root, "no-backup").apply { mkdirs() }
    val applicationContext get() = this
    val alarm = AlarmManager()
    val notifications = NotificationManager()
    fun getSystemService(name: String): Any = if (name == ALARM_SERVICE) alarm else notifications
    companion object { const val ALARM_SERVICE = "alarm"; const val NOTIFICATION_SERVICE = "notification" }
}
class AtomicFile(val baseFile: File) {
    fun readFully() = baseFile.readBytes()
    fun startWrite(): FileOutputStream {
        if (failWrites) throw java.io.IOException("interrupted storage")
        return FileOutputStream(File(baseFile.path + ".new"))
    }
    fun finishWrite(output: FileOutputStream) { output.close(); Files.move(File(baseFile.path + ".new").toPath(), baseFile.toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING) }
    fun failWrite(output: FileOutputStream) { output.close(); File(baseFile.path + ".new").delete() }
    companion object { var failWrites = false }
}
class Uri(private val text: String) {
    override fun toString() = text
    class Builder {
        private var text = ""
        fun scheme(value: String) = apply { text = value + "://" }
        fun authority(value: String) = apply { text += value }
        fun appendPath(value: String) = apply { text += "/" + value }
        fun build() = Uri(text)
    }
}
class Intent(context: Context? = null, target: Class<*>? = null) {
    var action: String? = null
    var data: Uri? = null
    val extras = mutableMapOf<String, Any>()
    fun setAction(value: String) = apply { action = value }
    fun setData(value: Uri) = apply { data = value }
    fun putExtra(key: String, value: String) = apply { extras[key] = value }
    fun putExtra(key: String, value: Long) = apply { extras[key] = value }
    fun getStringExtra(key: String) = extras[key] as? String
    fun getLongExtra(key: String, otherwise: Long) = extras[key] as? Long ?: otherwise
    fun addFlags(flags: Int) = this
    companion object {
        const val FLAG_ACTIVITY_NEW_TASK = 1; const val FLAG_ACTIVITY_CLEAR_TOP = 2
        const val ACTION_BOOT_COMPLETED = "boot"; const val ACTION_TIME_CHANGED = "time"; const val ACTION_TIMEZONE_CHANGED = "zone"; const val ACTION_MY_PACKAGE_REPLACED = "replaced"
    }
}
open class BroadcastReceiver {
    val finished = CompletableFuture<Unit>()
    open fun onReceive(context: Context, intent: Intent) {}
    fun goAsync() = PendingResult(finished)
    class PendingResult(private val result: CompletableFuture<Unit>) { fun finish() { result.complete(Unit) } }
}
class PendingIntent(val intent: Intent, val flags: Int) {
    companion object {
        const val FLAG_UPDATE_CURRENT = 1; const val FLAG_IMMUTABLE = 2
        fun getBroadcast(context: Context, code: Int, intent: Intent, flags: Int) = PendingIntent(intent, flags)
        fun getActivity(context: Context, code: Int, intent: Intent, flags: Int) = PendingIntent(intent, flags)
    }
}
class AlarmManager {
    var next: Long? = null
    fun canScheduleExactAlarms() = true
    fun setExactAndAllowWhileIdle(kind: Int, at: Long, intent: PendingIntent) { next = at }
    fun setAndAllowWhileIdle(kind: Int, at: Long, intent: PendingIntent) { next = at }
    fun cancel(intent: PendingIntent) { next = null }
    companion object { const val RTC_WAKEUP = 0; const val ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED = "alarm-grant" }
}
class NotificationChannel(val id: String, label: String, val importance: Int)
class NotificationManager {
    val channels = mutableMapOf<String, NotificationChannel>()
    val posted = mutableMapOf<String, Notification>()
    fun getNotificationChannel(id: String) = channels[id]
    fun createNotificationChannel(channel: NotificationChannel) { channels[channel.id] = channel }
    fun notify(tag: String, id: Int, notification: Notification) { posted[tag] = notification }
    fun cancel(tag: String, id: Int) { posted.remove(tag) }
    fun areNotificationsEnabled() = true
    companion object { const val IMPORTANCE_HIGH = 4; const val IMPORTANCE_NONE = 0 }
}
class Notification(val actions: List<PendingIntent>) {
    companion object { const val VISIBILITY_PRIVATE = 0 }
    class Action(val pending: PendingIntent) {
        class Builder(icon: Any?, label: String, private val pending: PendingIntent) {
            fun build() = Action(pending)
        }
    }
    class Builder(context: Context, channel: String) {
        private val actions = mutableListOf<PendingIntent>()
        fun setSmallIcon(icon: Int) = this
        fun setContentTitle(value: String) = this
        fun setContentIntent(value: PendingIntent) = this
        fun setAutoCancel(value: Boolean) = this
        fun setVisibility(value: Int) = this
        fun setPublicVersion(value: Notification) = this
        fun addAction(action: Action) = apply { actions.add(action.pending) }
        fun build() = Notification(actions.toList())
    }
}
object Build { object VERSION { const val SDK_INT = 37 }; object VERSION_CODES { const val S = 31 } }
object R { object drawable { const val ic_reminder = 1 } }
class MainActivity
object Log { fun e(tag: String, message: String) {} }

/* PRODUCTION_REMINDERS */

fun main(args: Array<String>) {
    var checks = 0
    val fixtures = JSONArray()
    fun expect(value: Boolean, message: String) { check(value) { message }; checks++ }
    val root = Files.createTempDirectory("reminder-custody-").toFile()
    fun row(at: Long, days: Int = 0, weekdays: Int = 0) = RapierReminders.decodeRow(JSONObject()
        .put("file", "Note.md").put("id", "phone:1").put("title", "Words")
        .put("at", at).put("days", days).put("months", 0).put("weekdays", weekdays)
        .put("done", 0).put("snoozeMinutes", 17).put("snoozedUntil", 0), false)
    try {
        val mode = args.firstOrNull() ?: ""
        if (mode != "calendar") {
            val context = Context(root)
            val at = System.currentTimeMillis() - 60_000
            val original = row(at)
            RapierReminders.sync(context, listOf(original))
            val notification = context.notifications.posted.values.single()
            val index = if (mode == "snooze") 1 else 0
            expect(notification.actions.size > index, if (index == 0) "Done must carry a durable reminder action" else "Snooze must carry the note's chosen interval")
            val done = notification.actions[0]
            expect(done.flags and PendingIntent.FLAG_IMMUTABLE != 0, "A notification must not grant mutable action arguments")
            AtomicFile.failWrites = true
            var failed = false
            try { RapierReminders.action(context, done.intent) } catch (_: java.io.IOException) { failed = true }
            finally { AtomicFile.failWrites = false }
            expect(failed && context.notifications.posted.size == 1 && RapierReminders.pendingActions(context).getJSONArray("actions").length() == 0,
                "A failed action write must keep the notification and its unhandled occurrence")
            val receiver = ReminderAlarmReceiver()
            receiver.onReceive(context, done.intent); receiver.finished.get(3, TimeUnit.SECONDS)
            val restarted = Context(root)
            val pending = RapierReminders.pendingActions(restarted).getJSONArray("actions")
            expect(pending.length() == 1 && pending.getJSONObject(0).getJSONObject("before").getLong("delivered") == at,
                "Done must retain its exact occurrence after the receiver and process disappear")
            fixtures.put(pending.getJSONObject(0))
            RapierReminders.sync(restarted, listOf(original.copy(file = "Renamed.md")))
            expect(restarted.notifications.posted.isEmpty() && restarted.alarm.next == null,
                "A stale page upload or rename must not resurrect Done before its note write")
            expect(!RapierReminders.action(restarted, done.intent) && RapierReminders.pendingActions(restarted).getJSONArray("actions").length() == 1,
                "A redelivered Done tap must not create a second receipt")
            val replacement = row(at + 1)
            RapierReminders.sync(restarted, listOf(replacement))
            expect(!RapierReminders.action(restarted, done.intent) && restarted.notifications.posted.size == 1,
                "An old notification must not consume a replacement schedule")
            RapierReminders.acknowledgeActions(restarted, listOf(pending.getJSONObject(0).getString("token")))
            expect(RapierReminders.pendingActions(Context(root)).getJSONArray("actions").length() == 0,
                "Only a note-owner acknowledgement may retire a durable action")

            val snoozeContext = Context(File(root, "snooze"))
            RapierReminders.sync(snoozeContext, listOf(original))
            val snooze = snoozeContext.notifications.posted.values.single().actions[1]
            val pressed = System.currentTimeMillis(); val until = pressed + 17 * 60_000
            expect(RapierReminders.action(snoozeContext, snooze.intent, pressed) && snoozeContext.alarm.next == until,
                "Snooze must rearm from the person's chosen interval")
            val snoozeRestart = Context(File(root, "snooze"))
            RapierReminders.sync(snoozeRestart, listOf(original))
            val receipt = RapierReminders.pendingActions(snoozeRestart).getJSONArray("actions").getJSONObject(0)
            fixtures.put(receipt)
            expect(snoozeRestart.alarm.next == until && receipt.getLong("snoozedUntil") == until,
                "A cold process and stale page must preserve the pending snooze")
            expect(!RapierReminders.action(snoozeRestart, snooze.intent, pressed + 60_000) && snoozeRestart.alarm.next == until,
                "A repeated old Snooze tap must not postpone the new occurrence again")
            RapierReminders.sync(snoozeRestart, listOf(original.copy(done = at, snoozedUntil = until)))
            RapierReminders.acknowledgeActions(snoozeRestart, listOf(receipt.getString("token")))
            RapierReminders.sync(snoozeRestart, listOf(original))
            expect(snoozeRestart.alarm.next == until && RapierReminders.pendingActions(Context(File(root, "snooze"))).getJSONArray("actions").length() == 0,
                "Taking a snooze into the note must keep its scheduled time through a late stale upload")
        }
        if (mode == "calendar" || mode == "") {
            val zone = ZoneId.of("America/New_York")
            fun time(value: String) = ZonedDateTime.parse(value + "[America/New_York]").toInstant().toEpochMilli()
            val saturday = row(time("2026-01-31T09:15:00-05:00"), weekdays = 62)
            expect(ReminderTable.next(saturday, time("2026-01-30T09:00:00-05:00"), zone) == time("2026-02-02T09:15:00-05:00"), "Weekday recurrence must skip the weekend across a month boundary")
            val customDays = row(time("2026-01-31T09:15:00-05:00"), days = 3)
            expect(ReminderTable.occurrence(customDays, 1, zone) == time("2026-02-03T09:15:00-05:00"), "Custom days must cross months as local calendar dates")
            val customWeeks = row(time("2026-03-01T09:15:00-05:00"), days = 14)
            expect(ReminderTable.occurrence(customWeeks, 1, zone) == time("2026-03-15T09:15:00-04:00"), "Custom weeks must preserve the clock time across daylight saving")
            val weekdays = row(time("2026-03-06T09:15:00-05:00"), weekdays = 62)
            expect(ReminderTable.occurrence(weekdays, 1, zone) == time("2026-03-09T09:15:00-04:00"), "Weekdays must skip the DST weekend without shifting the chosen clock time")
            val gap = row(time("2026-03-07T02:30:00-05:00"), days = 1)
            expect(ReminderTable.occurrence(gap, 1, zone) == time("2026-03-08T03:30:00-04:00") && ReminderTable.occurrence(gap, 2, zone) == time("2026-03-09T02:30:00-04:00"),
                "A missing DST hour may move its occurrence, never the original anchor")
            val fall = row(time("2026-10-25T09:15:00-04:00"), days = 14)
            expect(ReminderTable.occurrence(fall, 1, zone) == time("2026-11-08T09:15:00-05:00"), "Custom weeks must preserve the anchor across the autumn clock change")
        }
        println(JSONObject().put("reminderChecks", checks).put("actions", fixtures))
    } finally { root.deleteRecursively() }
}
