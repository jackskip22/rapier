package app.rapier

import android.app.Application
import android.content.ComponentName
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.view.WindowManager
import android.webkit.WebView
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import org.robolectric.util.ReflectionHelpers
import java.io.File
import java.time.Duration

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
@LooperMode(LooperMode.Mode.PAUSED)
class LockedNoteLifecycleTest {
    @Test fun refusedActivityLaunchReleasesTheContainerAndWipesItsSession() {
        val app = RuntimeEnvironment.getApplication()
        val file = File(java.nio.file.Files.createTempDirectory("locked-launch").toFile(), "one.locked")
        val key = ByteArray(32) { 7 }; val held = LockedNoteFiles(file, key)
        held.install(mapOf("Note.md" to "Exact words".toByteArray()))
        val context = object : android.content.ContextWrapper(app) {
            override fun startActivity(intent: Intent) { throw IllegalStateException("Activity launch refused") }
        }
        assertThrows(IllegalStateException::class.java) { LockedNotes.openEditor(context, held) }
        assertThrows(IllegalStateException::class.java) { held.prepare() }
        LockedNoteFiles(file, key).use { next -> assertTrue(next.prepare()); LockedNotes.revokePending(); assertNotNull(next.stat("Note.md")) }
    }
    @Test fun lockingRemovesReminderTextAndBothKindsOfPinnedShortcut() {
        val app = RuntimeEnvironment.getApplication()
        val id = "phone:1"
        val file = "Private diary.md"
        val manager = app.getSystemService(android.content.pm.ShortcutManager::class.java)
        shadowOf(manager).setIsRequestPinShortcutSupported(true)
        NoteShortcuts.opened(app, file, id)
        assertTrue(NoteShortcuts.pin(app, file, id))
        assertTrue(manager.requestPinShortcut(manager.dynamicShortcuts.single(), null))
        val reminder = ReminderRow(file, id, "Private reminder words", System.currentTimeMillis() + 3_600_000, 0, 0, 0)
        RapierReminders.sync(app, listOf(reminder))
        LockedNotes.hideProjection(app, "test-note", id)
        NoteShortcuts.locked(app, id)
        RapierReminders.forgetLocked(app, id)
        assertTrue(manager.dynamicShortcuts.isEmpty())
        assertEquals(2, manager.pinnedShortcuts.size)
        for (pin in manager.pinnedShortcuts) {
            assertFalse(pin.shortLabel.toString().contains("Private"))
            assertFalse(pin.intent!!.hasExtra("file"))
            assertThrows(IllegalArgumentException::class.java) { manager.createShortcutResultIntent(pin) }
        }
        assertFalse(File(app.noBackupFilesDir, "reminders.json").readText().contains("Private"))
        assertFalse(app.getSharedPreferences(RapierState.STORE, 0).getString("recent_note_shortcuts", "")!!.contains(file))
        NoteShortcuts.opened(app, file, id)
        assertFalse(NoteShortcuts.pin(app, file, id))
        RapierReminders.sync(app, listOf(reminder))
        assertTrue(manager.dynamicShortcuts.isEmpty())
        assertFalse(File(app.noBackupFilesDir, "reminders.json").readText().contains("Private"))
    }
    @Test fun restoringAnActivityWithoutItsInMemoryAuthenticationNeverOpensPrivateBytes() {
        val controller = Robolectric.buildActivity(LockedNoteEditorActivity::class.java, Intent().putExtra(LockedNotes.TOKEN, "expired")).create()
        val activity = controller.get()
        assertTrue(activity.isFinishing)
        assertNull(shadowOf(activity).nextStartedActivity)
        controller.destroy()
    }
    @Test fun privateEditorRefusesExportAndRevokesItsByteReadsOnPause() {
        val app = RuntimeEnvironment.getApplication()
        val file = File(LockedNotes.directory(app).apply { mkdirs() }, "lifecycle.locked")
        val store = LockedNoteFiles(file, ByteArray(32) { it.toByte() })
        store.install(mapOf("Private.md" to "private words".toByteArray()))
        val controller = Robolectric.buildActivity(LockedNoteEditorActivity::class.java,
            Intent().putExtra(LockedNotes.TOKEN, LockedNotes.offer(store))).create().start().resume().visible()
        val activity = controller.get()
        assertTrue(file.toPath().startsWith(app.noBackupFilesDir.toPath()))
        assertTrue(activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
        val view = WebView(activity)
        ReflectionHelpers.callInstanceMethod<Unit>(activity, "configureWebView", ReflectionHelpers.ClassParameter.from(WebView::class.java, view))
        assertFalse(view.settings.domStorageEnabled)
        assertTrue(view.settings.blockNetworkLoads)
        assertFalse(activity.openExternalUri("https://example.org/private"))
        ReflectionHelpers.setField(activity, "webView", view)
        val bridge = RapierBridge(activity, view, ReflectionHelpers.getField(activity, "documents"), ReflectionHelpers.getField(activity, "billing"))
        ReflectionHelpers.setField(activity, "bridge", bridge)
        for (operation in listOf("transfer.begin", "file.readCurrent", "document.print", "sync.open", "notes.backup.begin", "notes.pinShortcut", "notes.opened", "reminders.begin", "shares.list", "tts.speak")) {
            var reply = ""
            bridge.handleHostRequest(JSONObject().put("id", operation).put("operation", operation).put("arguments", JSONObject()).toString(), { reply = it }, {})
            assertFalse(operation, JSONObject(reply).getBoolean("ok"))
        }
        controller.pause()
        assertThrows(Exception::class.java) { store.beginRead("after-pause", "Private.md") }
        val answer = checkNotNull(shadowOf(view).lastEvaluatedJavascriptCallback)
        shadowOf(android.os.Looper.getMainLooper()).idleFor(Duration.ofSeconds(3))
        answer.onReceiveValue(null)
        awaitLockedClose(activity)
        assertTrue(activity.isFinishing)
        controller.stop().destroy()
    }

    @Test fun slowCheckpointKeepsTheDraft() {
        val open = openNote(BODY, null)
        try {
            open.pause()
            assertThrows(Exception::class.java) { open.store.beginRead("paused", "Note.md") }
            shadowOf(android.os.Looper.getMainLooper()).idleFor(Duration.ofMillis(3_100))
            open.answer(encoded(TAIL_KEY to TAIL))
            awaitLockedClose(open.activity)
            val saved = readNote(open.file, open.key)
            assertEquals(BODY, saved.first)
            assertEquals("late checkpoint draft", TAIL, saved.second[TAIL_KEY])
            open.release()
            assertEquals(1, open.view.destroyCount)
        } finally { open.release() }
    }

    @Test fun refusedCheckpointKeepsThePriorDraft() {
        for (payload in listOf<String?>(null, org.json.JSONObject.quote("{"), encoded("Note.md" to "no"))) {
            val open = openNote(BODY, KEEP_TEXT)
            try {
                open.pause()
                open.answer(payload)
                awaitLockedClose(open.activity)
                val saved = readNote(open.file, open.key)
                assertEquals(BODY, saved.first)
                assertEquals("refused checkpoint draft", KEEP_TEXT, saved.second[KEPT_KEY])
                assertNull(saved.second[TAIL_KEY])
            } finally { open.release() }
        }
    }

    @Test fun processDeathMidCloseKeepsTheDraft() {
        val open = openNote(BODY, KEEP_TEXT)
        try {
            open.pause()
            shadowOf(android.os.Looper.getMainLooper()).idleFor(Duration.ofMillis(3_100))
            open.answer(encoded(TAIL_KEY to TAIL))
            open.release()
            val saved = readNote(open.file, open.key)
            assertEquals(BODY, saved.first)
            assertEquals("checkpoint admitted before process death", TAIL, saved.second[TAIL_KEY])
            open.answer(encoded())
            val afterStale = readNote(open.file, open.key)
            assertEquals(TAIL, afterStale.second[TAIL_KEY])
            assertEquals(1, open.view.destroyCount)
        } finally { open.release() }
    }

    @Test fun doubleCloseKeepsTheFirstCheckpoint() {
        val open = openNote(BODY, KEEP_TEXT)
        try {
            open.pause()
            ReflectionHelpers.callInstanceMethod<Unit>(open.activity, "closeLockedEditor")
            open.answer(encoded(TAIL_KEY to TAIL))
            open.answer(encoded())
            awaitLockedClose(open.activity)
            val saved = readNote(open.file, open.key)
            assertEquals(BODY, saved.first)
            assertEquals("first checkpoint draft", TAIL, saved.second[TAIL_KEY])
            open.release()
            assertEquals(1, open.view.scriptCount)
            assertEquals(1, open.view.destroyCount)
        } finally { open.release() }
    }

    private class CloseWebView(context: android.content.Context) : WebView(context) {
        var scriptCount = 0
        var destroyCount = 0
        var callback: android.webkit.ValueCallback<String>? = null
        override fun evaluateJavascript(script: String, resultCallback: android.webkit.ValueCallback<String>?) {
            if ("rapierLockedCheckpoint" in script) {
                scriptCount += 1
                callback = resultCallback
            } else super.evaluateJavascript(script, resultCallback)
        }
        override fun destroy() {
            destroyCount += 1
            super.destroy()
        }
    }

    private class OpenNote(
        val file: File,
        val key: ByteArray,
        val store: LockedNoteFiles,
        val controller: org.robolectric.android.controller.ActivityController<LockedNoteEditorActivity>,
        val activity: LockedNoteEditorActivity,
        val view: CloseWebView,
    ) {
        fun pause() = controller.pause()
        fun answer(payload: String?) = checkNotNull(view.callback).onReceiveValue(payload)
        fun release() { if (!activity.isDestroyed) controller.destroy() }
    }

    private fun openNote(body: String, draft: String?): OpenNote {
        val app = RuntimeEnvironment.getApplication()
        val file = File(LockedNotes.directory(app).apply { mkdirs() }, "close-${java.util.UUID.randomUUID()}.locked")
        val key = ByteArray(32) { 11 }
        LockedNoteFiles(file, key).use { created ->
            created.install(mapOf("Note.md" to body.toByteArray(Charsets.UTF_8)))
            if (draft != null) created.pageDraft(KEPT_KEY, draft.toByteArray(Charsets.UTF_8))
        }
        val store = LockedNoteFiles(file, key).also { check(it.prepare()) }
        val controller = Robolectric.buildActivity(
            LockedNoteEditorActivity::class.java,
            Intent().putExtra(LockedNotes.TOKEN, LockedNotes.offer(store)),
        ).create().start().resume().visible()
        val activity = controller.get()
        val view = CloseWebView(activity)
        ReflectionHelpers.callInstanceMethod<Unit>(activity, "configureWebView", ReflectionHelpers.ClassParameter.from(WebView::class.java, view))
        ReflectionHelpers.setField(activity, "webView", view)
        val bridge = RapierBridge(activity, view, ReflectionHelpers.getField(activity, "documents"), ReflectionHelpers.getField(activity, "billing"))
        ReflectionHelpers.setField(activity, "bridge", bridge)
        return OpenNote(file, key, store, controller, activity, view)
    }

    private fun encoded(vararg rows: Pair<String, String>): String {
        val objectText = org.json.JSONObject().apply { rows.forEach { (key, value) -> put(key, value) } }.toString()
        return org.json.JSONObject.quote(objectText)
    }

    private fun awaitLockedClose(activity: android.app.Activity) {
        val deadline = System.nanoTime() + 5_000_000_000L
        while (!activity.isFinishing && System.nanoTime() < deadline) {
            shadowOf(android.os.Looper.getMainLooper()).idleFor(Duration.ofMillis(20))
            if (!activity.isFinishing) Thread.sleep(5)
        }
        shadowOf(android.os.Looper.getMainLooper()).idle()
    }

    private fun readNote(file: File, key: ByteArray): Pair<String, Map<String, String>> {
        val deadline = System.nanoTime() + 5_000_000_000L
        var last: Throwable? = null
        while (System.nanoTime() < deadline) {
            val next = LockedNoteFiles(file, key)
            try {
                check(next.prepare())
                return next.use { store ->
                    val stat = store.beginRead("reopen", "Note.md") ?: error("note body missing")
                    String(store.readChunk("reopen", 0, stat.size.toInt()), Charsets.UTF_8) to store.drafts()
                }
            } catch (error: IllegalStateException) {
                last = error
                runCatching { next.close() }
                if (error.message?.contains("already open") != true) throw error
                Thread.sleep(2)
            }
        }
        throw last ?: IllegalStateException("locked note stayed stranded")
    }

    private companion object {
        const val BODY = "Exact words"
        const val KEEP_TEXT = "prior draft α\r\n"
        const val TAIL = "late tail α\r\n"
        const val KEPT_KEY = ".rapier-private-draft-kept"
        const val TAIL_KEY = ".rapier-private-draft-tail"
    }

    @Test fun hardwareKeyboardNavigationChangeKeepsLockedNoteEditorOpen() {
        val app = RuntimeEnvironment.getApplication()
        val info = app.packageManager.getActivityInfo(ComponentName(app, LockedNoteEditorActivity::class.java), 0)
        assertTrue(info.configChanges and ActivityInfo.CONFIG_KEYBOARD != 0)
        assertTrue(info.configChanges and ActivityInfo.CONFIG_KEYBOARD_HIDDEN != 0)
        assertTrue("Manifest must handle navigation changes on LockedNoteEditorActivity", info.configChanges and ActivityInfo.CONFIG_NAVIGATION != 0)

        val open = openNote(BODY, KEEP_TEXT)
        try {
            val next = Configuration(open.activity.resources.configuration).apply {
                navigation = if (navigation == Configuration.NAVIGATION_DPAD) Configuration.NAVIGATION_NONAV else Configuration.NAVIGATION_DPAD
            }
            open.controller.configurationChange(next)
            shadowOf(android.os.Looper.getMainLooper()).idle()
            assertSame("Connecting a hardware keyboard must not recreate LockedNoteEditorActivity", open.activity, open.controller.get())
            assertFalse(open.activity.isFinishing)
            assertFalse(open.activity.isDestroyed)
        } finally { open.release() }
    }

    @Test fun backAtLockedNoteRootCheckpointsAndClosesLockedEditor() {
        val open = openNote(BODY, KEEP_TEXT)
        try {
            ReflectionHelpers.setField(open.activity, "pageReadyForNotes", true)
            ReflectionHelpers.callInstanceMethod<Unit>(open.activity, "updateBackCallback")
            assertTrue("Rapier's Back callback is registered for a locked note", ReflectionHelpers.getField<Boolean>(open.activity, "pageBackRegistered"))
            val callback: android.window.OnBackInvokedCallback = checkNotNull(ReflectionHelpers.getField(open.activity, "pageBackCallback"))
            callback.onBackInvoked()
            shadowOf(android.os.Looper.getMainLooper()).idle()
            checkNotNull(shadowOf(open.view).lastEvaluatedJavascriptCallback).onReceiveValue("false")
            shadowOf(android.os.Looper.getMainLooper()).idle()
            open.answer(encoded(TAIL_KEY to TAIL))
            awaitLockedClose(open.activity)
            assertTrue(open.activity.isFinishing)
            val saved = readNote(open.file, open.key)
            assertEquals(BODY, saved.first)
            assertEquals(TAIL, saved.second[TAIL_KEY])
        } finally { open.release() }
    }
}
