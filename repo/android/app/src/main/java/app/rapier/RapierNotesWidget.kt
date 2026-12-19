package app.rapier

import android.app.ActivityOptions
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.app.job.JobWorkItem
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.FileObserver
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.RemoteViews
import android.widget.RemoteViewsService
import android.widget.Toast
import org.json.JSONObject

class RapierNotesWidget : AppWidgetProvider() {
    private fun mayWork(context: Context): Boolean = ProGate.widgetMayWork(RapierBilling.granted(context))
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        if (!mayWork(context)) { NotesWidgetState.render(context); return }
        NotesWidgetState.start(context); NotesWidgetState.render(context); NotesWidgetState.refresh(context)
    }
    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) {
        NotesWidgetState.render(context)
    }
    override fun onEnabled(context: Context) { if (mayWork(context)) { NotesWidgetState.start(context); NotesWidgetState.refresh(context) } }
    override fun onDisabled(context: Context) { NotesWidgetState.stop(context) }
    override fun onDeleted(context: Context, ids: IntArray) { ids.forEach { WidgetChoices.remove(context, it) } }
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action in setOf(Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED, Intent.ACTION_LOCALE_CHANGED)) {
            if (!mayWork(context)) { NotesWidgetState.render(context); return }
            NotesWidgetState.start(context); NotesWidgetState.render(context); NotesWidgetState.refresh(context); return
        }
        if (intent.action != ACTION_ITEM && intent.action != ACTION_REFRESH) { super.onReceive(context, intent); return }
        if (!mayWork(context)) { NotesWidgetState.render(context); return }
        if (!NotesWidgetState.hasWidgets(context)) return
        if (intent.action == ACTION_REFRESH) { NotesWidgetState.refresh(context); return }
        try {
            val file = intent.getStringExtra("file") ?: error("Missing note")
            val id = intent.getStringExtra("id") ?: error("Missing note identity")
            require(widgetNoteName(file) && widgetNoteId(id))
            check(!LockedNotes.projectionHidden(context, id)) { "Locked notes stay on this phone" }
            when (intent.getStringExtra("kind")) {
                "open" -> {
                    val target = NotesWidgetState.openIntent(context, file, id)
                    val pending = PendingIntent.getActivity(context, 0, target,
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE, NotesWidgetState.activityOptions())
                    val options = ActivityOptions.makeBasic()
                    if (Build.VERSION.SDK_INT >= 34) options.setPendingIntentBackgroundActivityStartMode(NotesWidgetState.activityStartMode())
                    pending.send(context, 0, null, null, null, null, options.toBundle())
                }
                "tick" -> {
                    val action = WidgetTick(file, id, intent.getIntExtra("check", -1),
                        intent.getStringExtra("digest") ?: "", intent.getStringExtra("after") ?: "")
                    NotesWidgetState.enqueue(context, Intent().putExtra("kind", "tick").putExtra("action", action.json().toString()))
                }
            }
        } catch (_: Exception) {
            Toast.makeText(context, "This item is no longer available. Refresh the widget.", Toast.LENGTH_SHORT).show()
            NotesWidgetState.refresh(context)
        }
    }
    companion object {
        const val ACTION_ITEM = "app.rapier.widget.ITEM"
        const val ACTION_REFRESH = "app.rapier.widget.REFRESH"
        const val ACTION_OPEN = "app.rapier.widget.OPEN"
    }
}

internal fun WidgetTick.json(): JSONObject = JSONObject().put("file", file).put("id", id).put("check", check).put("digest", digest).put("after", after)
internal fun widgetTick(value: JSONObject): WidgetTick {
    val n = value.get("check")
    require(n is Number && n.toDouble() == n.toInt().toDouble())
    return WidgetTick(value.getString("file"), value.getString("id"), n.toInt(), value.getString("digest"), value.getString("after"))
}
internal fun widgetSnapshot(value: JSONObject): WidgetSnapshot {
    require(value.getInt("schema") == 1)
    val notes = value.getJSONArray("notes"); require(notes.length() <= 100)
    val rows = ArrayList<WidgetRow>()
    for (i in 0 until notes.length()) {
        val note = notes.getJSONObject(i)
        val file = note.getString("file"); val id = note.getString("id")
        require(widgetNoteName(file) && widgetNoteId(id))
        val title = note.getString("title"); val body = note.getString("body")
        require(title.length <= 512 && body.length <= 360)
        val row = WidgetRow(file, id, title, body, note.optString("colour"), note.optBoolean("pinned"))
        rows.add(row)
        val checks = note.getJSONArray("checks"); require(checks.length() <= 24)
        for (j in 0 until checks.length()) {
            val check = checks.getJSONObject(j); val action = widgetTick(check.getJSONObject("action")); val text = check.getString("text")
            require(action.file == file && action.id == id && text.length <= 120)
            rows.add(row.copy(title = text, body = "", tick = action))
        }
        if (note.optInt("remaining") > 0) rows.add(row.copy(title = "More items in Rapier", body = "", pinned = false))
    }
    return WidgetSnapshot(rows.toList(), value.optInt("remaining").coerceAtLeast(0))
}

internal object NotesWidgetState {
    private val main = Handler(Looper.getMainLooper())
    private var gate: WidgetProjectionGate<WidgetSnapshot>? = null
    private var directoryObserver: FileObserver? = null
    private var parentObserver: FileObserver? = null
    private var refreshQueued = false
    private var workRunning = false
    private var status = ""
    private val observers = mutableSetOf<() -> Unit>()
    fun observe(callback: () -> Unit) { observers.add(callback) }
    fun unobserve(callback: () -> Unit) { observers.remove(callback) }
    private var debounce: Runnable? = null
    private const val JOB = -0x524157
    @Synchronized private fun state(context: Context): WidgetProjectionGate<WidgetSnapshot> {
        return gate ?: WidgetProjectionGate<WidgetSnapshot>().also { gate = it }
    }
    fun hasWidgets(context: Context): Boolean = ids(context).isNotEmpty()
    private fun ids(context: Context): IntArray = AppWidgetManager.getInstance(context).getAppWidgetIds(ComponentName(context, RapierNotesWidget::class.java))
    fun token(context: Context): Long = state(context).token()
    fun snapshot(context: Context): WidgetSnapshot? = state(context).read()?.let { snapshot ->
        snapshot.copy(rows = snapshot.rows.filterNot { LockedNotes.projectionHidden(context, it.id) })
    }
    fun publish(context: Context, token: Long, snapshot: WidgetSnapshot): Boolean {
        val visible = snapshot.copy(rows = snapshot.rows.filterNot { LockedNotes.projectionHidden(context, it.id) })
        val accepted = state(context).publish(token, visible)
        if (accepted) {
            debounce?.let(main::removeCallbacks); debounce = null
            status = if (snapshot.remaining > 0) "${snapshot.remaining} MORE NOTES" else ""; render(context); observers.toList().forEach { it() }
        }
        return accepted
    }
    fun error(context: Context, message: String) { state(context).invalidate(); status = message.take(240); render(context) }
    fun refreshCompleted() { refreshQueued = false }
    fun workStarted() { workRunning = true }
    fun workCompleted() { workRunning = false }
    fun refresh(context: Context) {
        if (workRunning || refreshQueued || !hasWidgets(context)) return
        refreshQueued = enqueue(context, Intent().putExtra("kind", "refresh"))
    }
    fun enqueue(context: Context, intent: Intent): Boolean {
        val job = JobInfo.Builder(JOB, ComponentName(context, RapierWidgetJob::class.java))
            .setOverrideDeadline(0).build()
        val queued = runCatching { context.getSystemService(JobScheduler::class.java).enqueue(job, JobWorkItem(intent)) == JobScheduler.RESULT_SUCCESS }.getOrDefault(false)
        status = if (queued) if (intent.getStringExtra("kind") == "tick") "Saving tick…" else "Updating…" else "Could not schedule this change. Tap refresh to try again."
        render(context); return queued
    }
    fun start(context: Context, refresh: Boolean = true) {
        val app = context.applicationContext
        if (!hasWidgets(app) || parentObserver != null) return
        state(app)
        @Suppress("DEPRECATION")
        val observer = object : FileObserver(app.filesDir.path, CREATE or MOVED_TO or DELETE or MOVED_FROM) {
            override fun onEvent(event: Int, path: String?) { if (path == "notes") main.post { watchDirectory(app); changed(app) } }
        }
        parentObserver = observer; observer.startWatching(); watchDirectory(app)
        if (refresh) { render(app); refresh(app) }
    }
    fun entitlementChanged(context: Context) {
        val app = context.applicationContext
        if (ProGate.widgetMayWork(RapierBilling.granted(app))) start(app) else stop(app)
        render(app)
    }
    private fun proIntent(context: Context, id: Int): Intent = Intent(context, MainActivity::class.java).apply {
        action = ProGate.ACTION_OPEN_PRO
        data = Uri.parse("rapier-widget://pro/$id")
        putExtra(ProGate.EXTRA_FEATURE, ProGate.WIDGET)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    private fun renderProFace(context: Context, manager: AppWidgetManager, id: Int) {
        val views = RemoteViews(context.packageName, R.layout.rapier_notes_widget)
        val pro = PendingIntent.getActivity(context, id, proIntent(context, id), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE, activityOptions())
        views.setViewVisibility(R.id.widget_header, View.GONE)
        views.setViewVisibility(R.id.widget_list, View.GONE)
        views.setViewVisibility(R.id.widget_status, View.GONE)
        views.setViewVisibility(R.id.widget_refresh, View.GONE)
        views.setViewVisibility(R.id.widget_empty, View.VISIBLE)
        views.setTextViewText(R.id.widget_empty, context.getString(R.string.widget_pro))
        views.setContentDescription(R.id.widget_home, context.getString(R.string.widget_pro))
        for (target in intArrayOf(R.id.widget_home, R.id.widget_add, R.id.widget_empty)) views.setOnClickPendingIntent(target, pro)
        manager.updateAppWidget(id, views)
    }
    private fun watchDirectory(context: Context) {
        directoryObserver?.stopWatching(); directoryObserver = null
        val root = notesDirectory(context); if (!root.isDirectory) return
        @Suppress("DEPRECATION")
        val observer = object : FileObserver(root.path, CLOSE_WRITE or MOVED_TO or MOVED_FROM or DELETE or CREATE or DELETE_SELF or MOVE_SELF) {
            override fun onEvent(event: Int, path: String?) {
                if (widgetRelevantFile(path) || event and (DELETE_SELF or MOVE_SELF) != 0) main.post { changed(context) }
            }
        }
        directoryObserver = observer; observer.startWatching()
    }
    private fun changed(context: Context) {
        state(context).invalidate(); render(context)
        debounce?.let(main::removeCallbacks)
        val pending = Runnable { debounce = null; refresh(context) }; debounce = pending
        main.postDelayed(pending, 180)
    }
    fun stop(context: Context) {
        parentObserver?.stopWatching(); directoryObserver?.stopWatching(); parentObserver = null; directoryObserver = null
        debounce?.let(main::removeCallbacks); debounce = null
        context.getSystemService(JobScheduler::class.java).cancel(JOB)
        refreshQueued = false; workRunning = false; state(context).invalidate()
    }
    @androidx.annotation.RequiresApi(34)
    fun activityStartMode(): Int = if (Build.VERSION.SDK_INT >= 36) {
        ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOW_ALWAYS
    } else {
        @Suppress("DEPRECATION")
        ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED
    }
    fun activityOptions(): Bundle? = if (Build.VERSION.SDK_INT >= 35) ActivityOptions.makeBasic().apply {
        setPendingIntentCreatorBackgroundActivityStartMode(activityStartMode())
    }.toBundle() else null
    fun openIntent(context: Context, file: String = "", id: String = ""): Intent = Intent(context, MainActivity::class.java).apply {
        action = RapierNotesWidget.ACTION_OPEN
        data = Uri.Builder().scheme("rapier-widget").authority("open").appendPath(if (id.isEmpty()) file else id).build()
        putExtra("file", file); if (id.isNotEmpty()) putExtra("id", id)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    fun render(context: Context) {
        val manager = AppWidgetManager.getInstance(context)
        val face = ProGate.widgetFace(RapierBilling.granted(context))
        for (id in ids(context)) {
            if (face == ProGate.WidgetFace.PRO) { renderProFace(context, manager, id); continue }
            val views = views(context, id, manager.getAppWidgetOptions(id), snapshot(context), WidgetChoices.read(context, id))
            manager.updateAppWidget(id, views)
            @Suppress("DEPRECATION")
            manager.notifyAppWidgetViewDataChanged(id, R.id.widget_list)
        }
    }

    internal fun views(context: Context, id: Int, options: Bundle, snapshot: WidgetSnapshot?, choice: WidgetChoice): RemoteViews {
        val small = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 180) < 110
        val narrow = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 180) < if (context.resources.configuration.fontScale >= 1.5f) 340 else 220
        val rows = choice.rows(snapshot, small)
        val views = RemoteViews(context.packageName, R.layout.rapier_notes_widget)
        val capture = choice.mode == WidgetMode.CAPTURE
        val adapter = Intent(context, RapierWidgetRows::class.java).apply {
            data = Uri.parse("rapier-widget://rows/$id"); putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
        }
        @Suppress("DEPRECATION")
        views.setRemoteAdapter(R.id.widget_list, adapter)
        val template = Intent(context, RapierNotesWidget::class.java).apply {
            action = RapierNotesWidget.ACTION_ITEM; data = Uri.parse("rapier-widget://actions/$id"); addFlags(Intent.FLAG_RECEIVER_FOREGROUND)
        }
        val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
        views.setPendingIntentTemplate(R.id.widget_list, PendingIntent.getBroadcast(context, id, template, PendingIntent.FLAG_UPDATE_CURRENT or mutable))
        val open = PendingIntent.getActivity(context, id, openIntent(context), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE, activityOptions())
        val add = PendingIntent.getActivity(context, id, openIntent(context, "note"), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE, activityOptions())
        views.setOnClickPendingIntent(R.id.widget_home, open)
        views.setOnClickPendingIntent(R.id.widget_add, add)
        views.setOnClickPendingIntent(R.id.widget_capture, add)
        views.setOnClickPendingIntent(R.id.widget_empty, if (snapshot != null && choice.mode == WidgetMode.NOTES && rows.isEmpty()) add else open)
        val refresh = Intent(context, RapierNotesWidget::class.java).setAction(RapierNotesWidget.ACTION_REFRESH).setData(Uri.parse("rapier-widget://refresh/$id"))
        views.setOnClickPendingIntent(R.id.widget_refresh, PendingIntent.getBroadcast(context, id, refresh, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
        views.setTextViewText(R.id.widget_home, when (choice.mode) {
            WidgetMode.PINNED -> "PINNED NOTE"
            WidgetMode.CHECKLIST -> "CHECKLIST"
            else -> "NOTES"
        })
        views.setTextViewText(R.id.widget_capture, if (small || narrow) "NOTE +" else "NEW NOTE +")
        views.setViewVisibility(R.id.widget_header, if (small || capture) View.GONE else View.VISIBLE)
        views.setViewVisibility(R.id.widget_content, if (capture) View.GONE else View.VISIBLE)
        views.setViewVisibility(R.id.widget_capture, if (capture) View.VISIBLE else View.GONE)
        views.setViewVisibility(R.id.widget_list, if (rows.isEmpty()) View.GONE else View.VISIBLE)
        views.setViewVisibility(R.id.widget_empty, if (rows.isEmpty()) View.VISIBLE else View.GONE)
        views.setTextViewText(R.id.widget_empty, when {
            snapshot == null -> status.ifBlank { "LOADING NOTES" }
            choice.mode == WidgetMode.CHECKLIST -> "NO OPEN ITEMS"
            choice.mode == WidgetMode.PINNED -> "NOTE UNAVAILABLE"
            else -> "NEW NOTE +"
        })
        if (snapshot != null && choice.mode == WidgetMode.NOTES && rows.isEmpty()) views.setOnClickPendingIntent(R.id.widget_empty, add)
        views.setInt(R.id.widget_empty, "setMaxLines", if (small) 2 else 8)
        views.setTextViewText(R.id.widget_status, status.uppercase())
        views.setViewVisibility(R.id.widget_status, if (small || capture || status.isEmpty() || snapshot == null) View.GONE else View.VISIBLE)
        views.setViewVisibility(R.id.widget_refresh, if (narrow) View.GONE else View.VISIBLE)
        return views
    }

}

class RapierWidgetRows : RemoteViewsService() {
    override fun onGetViewFactory(intent: Intent): RemoteViewsFactory = object : RemoteViewsFactory {
        private val widgetId = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        private var rows = emptyList<WidgetRow>()
        private var token = -1L
        override fun onCreate() { onDataSetChanged() }
        override fun onDataSetChanged() {
            token = NotesWidgetState.token(applicationContext)
            val options = AppWidgetManager.getInstance(applicationContext).getAppWidgetOptions(widgetId)
            rows = if (ProGate.widgetMayWork(RapierBilling.granted(applicationContext)))
                WidgetChoices.read(applicationContext, widgetId).rows(NotesWidgetState.snapshot(applicationContext),
                    options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 180) < 110) else emptyList()
        }
        override fun getCount(): Int = if (valid()) rows.size else 0
        private fun valid(): Boolean = token == NotesWidgetState.token(applicationContext)
        override fun getViewAt(position: Int): RemoteViews {
            val row = if (valid()) rows.getOrNull(position) else null
            if (row == null) return RemoteViews(packageName, R.layout.rapier_widget_note)
            val height = AppWidgetManager.getInstance(applicationContext).getAppWidgetOptions(widgetId)
                .getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 180)
            val next = rows.getOrNull(position + 1)
            return widgetRowViews(applicationContext, row, height < 110, height,
                next == null || next.file != row.file || next.id != row.id)
        }

        override fun getLoadingView(): RemoteViews? = null
        override fun getViewTypeCount(): Int = 2
        override fun getItemId(position: Int): Long = position.toLong()
        override fun hasStableIds(): Boolean = false
        override fun onDestroy() { rows = emptyList() }
    }
}

internal fun widgetRowViews(context: Context, row: WidgetRow, compact: Boolean = false, height: Int = 360, cardEnd: Boolean = true): RemoteViews {
    val dark = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    val colour = if (row.colour.isEmpty()) context.getColor(R.color.widget_row) else WidgetColours.background(row.colour, dark)
    val gap = if (cardEnd) (8 * context.resources.displayMetrics.density).toInt() else 0
    val short = height < 240 && context.resources.configuration.fontScale >= 1.5f
    val open = Intent().putExtra("kind", "open").putExtra("file", row.file).putExtra("id", row.id)
    return (if (row.tick == null) RemoteViews(context.packageName, R.layout.rapier_widget_note).apply {
        setInt(R.id.widget_note, "setBackgroundColor", colour)
        setTextViewText(R.id.widget_title, row.title)
        setContentDescription(R.id.widget_note, row.title + (if (row.body.isEmpty()) "" else ". " + row.body))
        setTextViewText(R.id.widget_body, row.body)
        setViewVisibility(R.id.widget_body, if (compact || row.body.isEmpty()) View.GONE else View.VISIBLE)
        setInt(R.id.widget_title, "setMaxLines", if (compact || short) 1 else 2)
        setInt(R.id.widget_body, "setMaxLines", if (short) 1 else 5)
        setOnClickFillInIntent(R.id.widget_note, open)
    } else RemoteViews(context.packageName, R.layout.rapier_widget_check).apply {
        setInt(R.id.widget_check_row, "setBackgroundColor", colour)
        setTextViewText(R.id.widget_check_text, row.title)
        setInt(R.id.widget_check_text, "setMaxLines", if (compact) 1 else if (short) 2 else 4)
        setContentDescription(R.id.widget_box, "Tick ${row.title}")
        setOnClickFillInIntent(R.id.widget_check_text, open)
        setOnClickFillInIntent(R.id.widget_box, Intent().putExtra("kind", "tick").putExtra("file", row.file).putExtra("id", row.id)
            .putExtra("check", row.tick.check).putExtra("digest", row.tick.digest).putExtra("after", row.tick.after))
    }).apply { setViewPadding(R.id.widget_gap, 0, 0, 0, gap) }
}
