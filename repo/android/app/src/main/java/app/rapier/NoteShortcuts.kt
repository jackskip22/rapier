package app.rapier

import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.drawable.Icon
import org.json.JSONArray
import org.json.JSONObject

internal object NoteShortcuts {
    private const val RECENT_KEY = "recent_note_shortcuts"
    private const val RECENT_COUNT = 2

    private fun manager(context: Context) = context.getSystemService(ShortcutManager::class.java)
    private fun label(file: String) = file.removeSuffix(".md").trim().ifEmpty { "Note" }
    private fun shortcut(context: Context, id: String, file: String, noteId: String, rank: Int = 0) =
        ShortcutInfo.Builder(context, id).setShortLabel(label(file).take(24)).setLongLabel(label(file).take(48)).setRank(rank)
            .setIcon(Icon.createWithResource(context, R.mipmap.ic_launcher))
            .setIntent(Intent(context, MainActivity::class.java).setAction(RapierNotesWidget.ACTION_OPEN).putExtra("file", file).putExtra("id", noteId))
            .build()

    fun pin(context: Context, file: String, id: String): Boolean {
        if (!widgetNoteName(file) || !widgetNoteId(id)) return false
        if (LockedNotes.projectionHidden(context, id)) return false
        val manager = manager(context) ?: return false
        if (!manager.isRequestPinShortcutSupported) return false
        return runCatching { manager.requestPinShortcut(shortcut(context, "note:$id", file, id), null) }.getOrDefault(false)
    }

    fun opened(context: Context, file: String, id: String) {
        if (!widgetNoteName(file) || !widgetNoteId(id)) return
        if (LockedNotes.projectionHidden(context, id)) { locked(context, id); return }
        val recent = (listOf(file to id) + read(context).filter { it.second != id }).take(RECENT_COUNT)
        write(context, recent)
        runCatching {
            val manager = manager(context) ?: return
            manager.enableShortcuts(listOf("note:$id"))
            manager.dynamicShortcuts = recent.mapIndexed { rank, (f, n) -> shortcut(context, "recent:$n", f, n, rank) }
        }
    }

    fun gone(context: Context, id: String) {
        if (!widgetNoteId(id)) return
        write(context, read(context).filter { it.second != id })
        runCatching {
            val manager = manager(context) ?: return
            manager.removeDynamicShortcuts(listOf("recent:$id"))
            manager.disableShortcuts(listOf("note:$id"), "Note deleted")
        }
    }

    private fun prefs(context: Context) = context.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE)
    fun locked(context: Context, id: String) {
        if (!widgetNoteId(id)) return
        write(context, read(context).filter { it.second != id }, durable = true)
        val manager = manager(context) ?: return
        val ids = listOf("note:$id", "recent:$id")
        val pins = manager.pinnedShortcuts.filter { it.id in ids }.map {
            ShortcutInfo.Builder(context, it.id).setShortLabel("Locked note").setLongLabel("Locked note")
                .setIntent(Intent(context, MainActivity::class.java).setAction(Intent.ACTION_MAIN)).build()
        }
        if (pins.isNotEmpty()) check(manager.updateShortcuts(pins)) { "The launcher could not hide this note. Try locking again." }
        manager.removeDynamicShortcuts(ids)
        manager.disableShortcuts(ids, "Unlock this note with your phone")
    }
    private fun read(context: Context): List<Pair<String, String>> = runCatching {
        val rows = JSONArray(prefs(context).getString(RECENT_KEY, "[]"))
        List(rows.length()) { rows.getJSONObject(it).let { row -> row.getString("file") to row.getString("id") } }
    }.getOrDefault(emptyList())
    private fun write(context: Context, rows: List<Pair<String, String>>, durable: Boolean = false) {
        val edit = prefs(context).edit().putString(RECENT_KEY, JSONArray(rows.map { JSONObject().put("file", it.first).put("id", it.second) }).toString())
        if (durable) check(edit.commit()) { "The recent note could not be removed" } else edit.apply()
    }
}
