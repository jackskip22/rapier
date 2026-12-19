package app.rapier

import android.app.Application
import android.content.pm.ShortcutManager
import android.webkit.WebView
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper
import org.robolectric.util.ReflectionHelpers

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class PinNoteTest {
    private lateinit var controller: ActivityController<MainActivity>

    @After fun close() { controller.pause().stop().destroy() }

    @Test fun aPinnedNoteOpensThatNoteByItsId() {
        controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume()
        val activity = controller.get()
        val shortcuts = activity.getSystemService(ShortcutManager::class.java)
        shadowOf(shortcuts).setIsRequestPinShortcutSupported(true)
        val view = WebView(activity)
        ReflectionHelpers.setField(activity, "webView", view)
        val bridge = RapierBridge(activity, view, ReflectionHelpers.getField(activity, "documents"),
            ReflectionHelpers.getField(activity, "billing"))
        ReflectionHelpers.setField(activity, "bridge", bridge)
        fun pin(file: String, id: String): Boolean {
            val replies = mutableListOf<JSONObject>()
            bridge.handleHostRequest(JSONObject().put("id", "p").put("operation", "notes.pinShortcut")
                .put("arguments", JSONObject().put("file", file).put("id", id).put("title", "Groceries")).toString(), { replies += JSONObject(it) }, {})
            ShadowLooper.idleMainLooper()
            return replies.single().getJSONObject("result").getBoolean("requested")
        }
        assertFalse(pin("../notes.json", "device:1"))
        assertFalse(pin("Groceries.md", "not an id"))
        assertEquals(true, pin("Groceries.md", "device:7"))
        val pinned = shortcuts.pinnedShortcuts.single()
        assertEquals("Groceries", pinned.shortLabel)
        assertEquals(RapierNotesWidget.ACTION_OPEN, pinned.intent!!.action)
        assertEquals("Groceries.md", pinned.intent!!.getStringExtra("file"))
        assertEquals("device:7", pinned.intent!!.getStringExtra("id"))
    }

    @Test fun theIconListsTheTwoNotesLastOpenedAndADeletedOneLeaves() {
        controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume()
        val activity = controller.get()
        val shortcuts = activity.getSystemService(ShortcutManager::class.java)
        for ((file, id) in listOf("A.md" to "device:1", "B.md" to "device:2", "../x.md" to "device:9", "C.md" to "device:3")) NoteShortcuts.opened(activity, file, id)
        assertEquals(listOf("recent:device:3", "recent:device:2"), shortcuts.dynamicShortcuts.sortedBy { it.rank }.map { it.id })
        assertEquals("device:3", shortcuts.dynamicShortcuts.single { it.rank == 0 }.intent!!.getStringExtra("id"))
        NoteShortcuts.gone(activity, "device:3")
        assertEquals(listOf("recent:device:2"), shortcuts.dynamicShortcuts.map { it.id })
    }
}
