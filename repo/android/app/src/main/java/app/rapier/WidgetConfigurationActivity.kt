package app.rapier

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.widget.ScrollView
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher

internal object WidgetChoices {
    private fun prefs(context: Context) = context.getSharedPreferences("widgets", Context.MODE_PRIVATE)
    fun read(context: Context, id: Int): WidgetChoice {
        val p = prefs(context)
        val mode = runCatching { WidgetMode.valueOf(p.getString("mode:$id", null) ?: "NOTES") }.getOrDefault(WidgetMode.NOTES)
        return WidgetChoice(mode, p.getString("note:$id", "") ?: "")
    }
    fun write(context: Context, id: Int, choice: WidgetChoice) {
        check(prefs(context).edit().putString("mode:$id", choice.mode.name).putString("note:$id", choice.noteId).commit())
    }
    fun selected(context: Context): List<String> = prefs(context).all.filterKeys { it.startsWith("note:") }.values
        .filterIsInstance<String>().filter(::widgetNoteId).distinct().take(100)
    fun remove(context: Context, id: Int) { prefs(context).edit().remove("mode:$id").remove("note:$id").apply() }
}

class WidgetConfigurationActivity : Activity() {
    private var widgetId = AppWidgetManager.INVALID_APPWIDGET_ID
    private var choosing: WidgetMode? = null
    private var backRegistered = false
    private val backCallback: Any? = if (Build.VERSION.SDK_INT >= 33) {
        OnBackInvokedCallback { stepBack() }
    } else null
    private val refreshed: () -> Unit = { runOnUiThread { if (!isFinishing && !isDestroyed && choosing != null) draw() } }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setResult(RESULT_CANCELED)
        widgetId = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID) { finish(); return }
        if (!ProGate.widgetMayWork(RapierBilling.granted(this))) {
            startActivity(Intent(this, MainActivity::class.java).setAction(ProGate.ACTION_OPEN_PRO).putExtra(ProGate.EXTRA_FEATURE, ProGate.WIDGET))
            finish(); return
        }
        choosing = state?.getString("choosing")?.let { name ->
            runCatching { WidgetMode.valueOf(name) }.getOrNull()?.takeIf { it == WidgetMode.PINNED || it == WidgetMode.CHECKLIST }
        }
        NotesWidgetState.observe(refreshed)
        NotesWidgetState.start(this); NotesWidgetState.refresh(this)
        draw()
    }

    private fun syncBackState() {
        if (Build.VERSION.SDK_INT < 33) return
        val callback = backCallback as? OnBackInvokedCallback ?: return
        val want = !isFinishing && !isDestroyed && choosing != null
        if (want && !backRegistered) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback)
            backRegistered = true
        } else if (!want && backRegistered) {
            runCatching { onBackInvokedDispatcher.unregisterOnBackInvokedCallback(callback) }
            backRegistered = false
        }
    }

    private fun stepBack(): Boolean {
        if (choosing == null) return false
        choosing = null
        draw()
        return true
    }

    private fun save(choice: WidgetChoice) {
        WidgetChoices.write(this, widgetId, choice)
        NotesWidgetState.render(this)
        setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId)); finish()
    }

    private fun draw() {
        val parts = NativeChoices(this); val rows = parts.stack()
        val mode = choosing
        if (mode == null) {
            rows.addView(parts.words("WIDGET"))
            rows.addView(parts.choice("Notes") { save(WidgetChoice()) })
            rows.addView(parts.choice("Pinned note") { choosing = WidgetMode.PINNED; draw() })
            rows.addView(parts.choice("Checklist") { choosing = WidgetMode.CHECKLIST; draw() })
            rows.addView(parts.choice("Quick capture") { save(WidgetChoice(WidgetMode.CAPTURE)) })
        } else {
            rows.addView(parts.choice("Back") { choosing = null; draw() })
            val snapshot = NotesWidgetState.snapshot(this)
            val candidates = snapshot?.rows.orEmpty().filter { it.tick == null }.distinctBy { it.id }
            if (candidates.isEmpty()) rows.addView(parts.words(if (snapshot == null) "LOADING NOTES" else "ADD A NOTE IN RAPIER"))
            for (note in candidates) rows.addView(parts.choice(note.title.ifBlank { "Untitled" }) { save(WidgetChoice(mode, note.id)) })
        }
        setContentView(ScrollView(this).apply { setBackgroundColor(parts.page); addView(rows) })
        syncBackState()
    }

    @Suppress("DEPRECATION")
    override fun onBackPressed() {
        if (stepBack()) return
        super.onBackPressed()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        choosing?.let { outState.putString("choosing", it.name) }
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        if (Build.VERSION.SDK_INT >= 33 && backRegistered) {
            (backCallback as? OnBackInvokedCallback)?.let {
                runCatching { onBackInvokedDispatcher.unregisterOnBackInvokedCallback(it) }
            }
            backRegistered = false
        }
        NotesWidgetState.unobserve(refreshed)
        super.onDestroy()
    }
}
