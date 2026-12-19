package app.rapier

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.util.AtomicFile
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException
import java.nio.file.Files

object RapierReminders {
    const val ACTION_OPEN_REMINDER = "app.rapier.action.OPEN_REMINDER"
    const val EXTRA_FILE = "app.rapier.extra.REMINDER_FILE"
    const val EXTRA_ID = "app.rapier.extra.REMINDER_ID"
    const val ACTION_DONE = "app.rapier.action.REMINDER_DONE"
    const val ACTION_SNOOZE = "app.rapier.action.REMINDER_SNOOZE"
    private const val EXTRA_ROW = "app.rapier.extra.REMINDER_ROW"
    private const val CHANNEL_ID = "rapier_reminders"
    private const val ALARM_REQUEST_CODE = 8621
    private fun state(context: Context) = AtomicFile(File(context.noBackupFilesDir, "reminders.json"))
    private data class State(val rows: List<ReminderRow>, val actions: List<ReminderAction> = emptyList(),
        val cancellations: Set<String> = emptySet())
    @Volatile internal var onActionsChanged: (() -> Unit)? = null
    private fun manager(context: Context) = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    private fun pending(context: Context) = PendingIntent.getBroadcast(context, ALARM_REQUEST_CODE,
        Intent(context, ReminderAlarmReceiver::class.java), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    internal fun decodeRow(json: JSONObject, delivered: Boolean): ReminderRow {
        fun integer(key: String): Long {
            val value = json.get(key)
            require(value is Number && value.toDouble().isFinite() && value.toDouble() == value.toLong().toDouble()) { "Invalid reminder $key" }
            return value.toLong()
        }
        val days = integer("days"); val months = integer("months"); val weekdays = integer("weekdays"); val snooze = integer("snoozeMinutes")
        require(days in 0..Int.MAX_VALUE.toLong() && months in 0..Int.MAX_VALUE.toLong() && weekdays in 0..127 && snooze in 1..Int.MAX_VALUE.toLong())
        return ReminderRow(json.getString("file"), json.getString("id"), json.getString("title"), integer("at"), days.toInt(), months.toInt(),
            integer("done"), if (delivered) integer("delivered") else 0, weekdays.toInt(), snooze.toInt(), integer("snoozedUntil"))
    }
    private fun encodeRow(row: ReminderRow) = JSONObject().put("file", row.file).put("id", row.id).put("title", row.title).put("at", row.at)
        .put("days", row.days).put("months", row.months).put("done", row.done).put("delivered", row.delivered)
        .put("weekdays", row.weekdays).put("snoozeMinutes", row.snoozeMinutes).put("snoozedUntil", row.snoozedUntil)
    private fun encodeAction(action: ReminderAction) = JSONObject().put("token", action.token).put("before", encodeRow(action.before)).put("snoozedUntil", action.snoozedUntil)
    private fun read(context: Context): State {
        val file = state(context)
        val bytes = try { file.readFully() } catch (error: FileNotFoundException) {
            if (Files.notExists(file.baseFile.toPath())) return State(emptyList()) else throw error
        }
        val saved = JSONObject(String(bytes, Charsets.UTF_8)); val value = saved.getJSONArray("rows")
        val rows = (0 until value.length()).map { decodeRow(value.getJSONObject(it), delivered = true) }
        require(rows.map { it.id }.toSet().size == rows.size) { "The saved reminder table names a note twice" }
        val pending = saved.getJSONArray("actions")
        val actions = (0 until pending.length()).map { i -> pending.getJSONObject(i).let {
            ReminderAction(it.getString("token"), decodeRow(it.getJSONObject("before"), true), it.getLong("snoozedUntil"))
        } }
        require(actions.map { it.token }.toSet().size == actions.size) { "The saved action names a token twice" }
        fun identities(key: String): Set<String> {
            val values = saved.optJSONArray(key) ?: return emptySet()
            val ids = (0 until values.length()).map { values.getString(it) }
            require(ids.all(::widgetNoteId) && ids.distinct().size == ids.size) { "Invalid reminder custody" }
            return ids.toSet()
        }
        return State(rows, actions, identities("cancellations"))
    }
    private fun write(context: Context, saved: State) {
        val rows = JSONArray(); saved.rows.forEach { rows.put(encodeRow(it)) }
        val actions = JSONArray(); saved.actions.forEach { actions.put(encodeAction(it)) }
        val bytes = JSONObject().put("rows", rows).put("actions", actions)
            .put("cancellations", JSONArray(saved.cancellations.toList())).toString().toByteArray(Charsets.UTF_8); val file = state(context)
        val output = file.startWrite()
        try { output.write(bytes); file.finishWrite(output) }
        catch (error: Throwable) { file.failWrite(output); throw error }
        check(file.readFully().contentEquals(bytes)) { "The saved reminder table failed readback" }
    }
    @Synchronized internal fun sync(context: Context, rows: List<ReminderRow>): JSONObject {
        val saved = read(context)
        val next = ReminderTable.merge(saved.rows, rows.filterNot { LockedNotes.projectionHidden(context, it.id) }, saved.actions)
        val byId = next.associateBy { it.id }
        val retired = saved.rows.filter { old -> byId[old.id]?.let { !old.sameRule(it) || it.done >= old.delivered && old.delivered > 0 } ?: true }.map { it.id }
        write(context, saved.copy(rows = next, cancellations = saved.cancellations + retired))
        return refresh(context)
    }
    @Synchronized internal fun pendingActions(context: Context): JSONObject {
        val actions = JSONArray(); read(context).actions.take(64).forEach { actions.put(encodeAction(it)) }
        return JSONObject().put("actions", actions)
    }
    @Synchronized internal fun forgetLocked(context: Context, id: String) {
        val saved = read(context)
        write(context, saved.copy(rows = saved.rows.filter { it.id != id }, actions = saved.actions.filter { it.before.id != id },
            cancellations = saved.cancellations + id))
        refresh(context)
    }
    @Synchronized internal fun acknowledgeActions(context: Context, tokens: List<String>): JSONObject {
        require(tokens.size <= 64 && tokens.all { it.matches(Regex("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")) })
        val saved = read(context)
        write(context, saved.copy(actions = saved.actions.filterNot { it.token in tokens }))
        return JSONObject().put("acknowledged", true)
    }
    @Synchronized internal fun action(context: Context, intent: Intent, now: Long = System.currentTimeMillis()): Boolean {
        require(intent.action == ACTION_DONE || intent.action == ACTION_SNOOZE)
        val expected = decodeRow(JSONObject(intent.getStringExtra(EXTRA_ROW) ?: error("Missing reminder action")), true)
        val saved = read(context)
        val row = saved.rows.singleOrNull { it.id == expected.id } ?: return false
        if (!row.sameRule(expected) || row.delivered != expected.delivered || row.done >= row.delivered) return false
        val until = if (intent.action == ACTION_SNOOZE) Math.addExact(maxOf(now, row.delivered), row.snoozeMinutes.toLong() * 60_000) else 0L
        val action = ReminderAction(java.util.UUID.randomUUID().toString(), row, until)
        write(context, saved.copy(rows = saved.rows.map { action.project(it) }, actions = saved.actions + action, cancellations = saved.cancellations + row.id))
        ensureChannel(context).cancel("rapier-reminder:" + row.id, 0)
        runCatching { onActionsChanged?.invoke() }
        refresh(context)
        return true
    }
    @Synchronized fun refresh(context: Context): JSONObject {
        var saved = read(context)
        for (id in saved.cancellations.toList()) {
            ensureChannel(context).cancel("rapier-reminder:" + id, 0)
            saved = saved.copy(cancellations = saved.cancellations - id); write(context, saved)
        }
        val result = ReminderDelivery.refresh(saved.rows, System.currentTimeMillis(), access(context),
            post = { postNotification(context, it) }, persist = { saved = saved.copy(rows = it); write(context, saved) },
            arm = { arm(context, it) }, cancel = { manager(context).cancel(pending(context)) })
        return json(result).put("scheduled", result.scheduled)
    }
    fun status(context: Context): JSONObject = json(access(context))
    private fun json(value: ReminderDeliveryState) = JSONObject()
        .put("notificationsAllowed", value.notificationsAllowed).put("exact", value.exact).put("blocked", value.blocked)
    private fun access(context: Context): ReminderDeliveryState {
        val native = ensureChannel(context)
        val allowed = native.areNotificationsEnabled() &&
            native.getNotificationChannel(CHANNEL_ID)?.importance != NotificationManager.IMPORTANCE_NONE
        val exact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || manager(context).canScheduleExactAlarms()
        return ReminderDeliveryState(allowed, exact)
    }
    private fun arm(context: Context, at: Long): Boolean {
        val alarm = manager(context); val intent = pending(context)
        val exact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarm.canScheduleExactAlarms()
        try {
            if (exact) alarm.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)
            else alarm.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)
        } catch (_: SecurityException) {
            alarm.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)
            return false
        }
        return exact
    }
    private fun ensureChannel(context: Context): NotificationManager {
        val native = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (native.getNotificationChannel(CHANNEL_ID) == null) native.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "Reminders", NotificationManager.IMPORTANCE_HIGH))
        return native
    }
    private fun postNotification(context: Context, row: ReminderRow): Boolean {
        val file = row.file; val id = row.id; val title = row.title
        val native = ensureChannel(context)
        if (!native.areNotificationsEnabled() || native.getNotificationChannel(CHANNEL_ID)?.importance == NotificationManager.IMPORTANCE_NONE) return false
        val open = Intent(context, MainActivity::class.java).setAction(ACTION_OPEN_REMINDER)
            .setData(Uri.Builder().scheme("rapier-reminder").authority("note").appendPath(id).build())
            .putExtra(EXTRA_FILE, file).putExtra(EXTRA_ID, id).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        val content = PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        fun action(kind: String): PendingIntent {
            val intent = Intent(context, ReminderAlarmReceiver::class.java).setAction(kind)
                .setData(Uri.Builder().scheme("rapier-reminder").authority("action").appendPath(id).appendPath(kind)
                    .appendPath("${row.at}-${row.days}-${row.months}-${row.weekdays}-${row.delivered}").build())
                .putExtra(EXTRA_ROW, encodeRow(row).toString())
            return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        }
        val public = Notification.Builder(context, CHANNEL_ID).setSmallIcon(R.drawable.ic_reminder).setContentTitle("Rapier reminder").build()
        val notification = Notification.Builder(context, CHANNEL_ID).setSmallIcon(R.drawable.ic_reminder)
            .setContentTitle(title).setContentIntent(content).setAutoCancel(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(public)
            .addAction(Notification.Action.Builder(null, "Done", action(ACTION_DONE)).build())
            .addAction(Notification.Action.Builder(null, "Snooze", action(ACTION_SNOOZE)).build()).build()
        return try { native.notify("rapier-reminder:" + id, 0, notification); true } catch (_: SecurityException) { false }
    }
}

class ReminderAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) { refreshReminders(this, context, intent) }
}
class ReminderBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action in setOf(Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED, Intent.ACTION_TIME_CHANGED, Intent.ACTION_TIMEZONE_CHANGED,
            AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED)) refreshReminders(this, context)
    }
}
private fun refreshReminders(receiver: BroadcastReceiver, context: Context, intent: Intent? = null) {
    val result = receiver.goAsync(); val app = context.applicationContext
    Thread {
        try {
            if (intent?.action == RapierReminders.ACTION_DONE || intent?.action == RapierReminders.ACTION_SNOOZE) RapierReminders.action(app, intent)
            else RapierReminders.refresh(app)
        }
        catch (error: Throwable) { Log.e("RapierReminders", "Reminders remain stored; native rearm failed (${error.javaClass.simpleName})") }
        finally { result.finish() }
    }.start()
}
