package app.rapier

import android.app.Application
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.Looper
import android.webkit.WebView
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.util.ReflectionHelpers
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class WatercolorNativeTest {
    private class Host(action: String = Intent.ACTION_MAIN) : AutoCloseable {
        val controller = Robolectric.buildActivity(MainActivity::class.java, Intent(action)).create()
        val activity = controller.get()
        private val view = WebView(activity)
        val documents: RapierDocuments = ReflectionHelpers.getField(activity, "documents")
        val bridge = RapierBridge(activity, view, documents, ReflectionHelpers.getField(activity, "billing"))
        private var next = 0

        init {
            assertEquals("watercolor", BuildConfig.NATIVE_APP)
            ReflectionHelpers.setField(activity, "webView", view)
            ReflectionHelpers.setField(activity, "bridge", bridge)
        }

        fun request(operation: String, args: JSONObject = JSONObject()): JSONObject {
            val reply = AtomicReference<String?>(null)
            bridge.handleHostRequest(JSONObject().put("id", "watercolor-${++next}")
                .put("operation", operation).put("arguments", args).toString(),
                { reply.set(it) }, { throw AssertionError("A control request answered with a frame") })
            await { reply.get() != null }
            return JSONObject(reply.get()!!)
        }

        fun frame(operation: String, generation: String, meta: JSONObject, bytes: ByteArray? = null): JSONObject {
            val reply = AtomicReference<Any?>(null)
            val frame = JSONObject().put("v", NativeTransport.VERSION).put("op", operation)
                .put("requestId", "watercolor-frame-${++next}").put("generation", generation).put("meta", meta)
            if (bytes != null) frame.put("bytes", NativeTransport.textForm(bytes))
            bridge.handleHostFrame(null, frame.toString()) { reply.set(it) }
            await { reply.get() != null }
            val answer = reply.get()!!
            return if (answer is String) JSONObject(answer) else {
                val parsed = requireNotNull(openNativeFrame(answer as ByteArray, null, NativeDocumentFrames.CHUNK))
                JSONObject().put("meta", parsed.meta).put("bytes", NativeTransport.textForm(parsed.bytes.copyOfRange(parsed.from, parsed.to)))
            }
        }

        fun state(): JSONObject = request("platform.state").also { assertTrue(it.toString(), it.getBoolean("ok")) }.getJSONObject("result")

        override fun close() { controller.destroy(); shadowOf(Looper.getMainLooper()).idle() }

        private fun await(done: () -> Boolean) {
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            while (!done() && System.nanoTime() < deadline) {
                shadowOf(Looper.getMainLooper()).idle()
                Thread.sleep(1)
            }
            assertTrue("The native request did not settle", done())
        }
    }

    @Test fun excludedFeaturesCannotCreateOwnersOrActThroughEitherNativeDoor() {
        Host().use { host ->
            val state = host.state()
            val capabilities = state.getJSONObject("capabilities")
            for (name in listOf("notesStore", "notesBackup", "notesRole", "notesCapture", "notesPin", "notesAttachmentOpen",
                    "shareInbox", "sync", "syncTransport", "operations", "resources", "resourceRemove", "voiceCapture",
                    "voiceDialog", "nativeMedia", "mediaPlaying", "reminders", "support", "launcherIcon", "originalFolder", "storage")) {
                assertFalse(name, capabilities.getBoolean(name))
            }
            assertEquals(0, state.getJSONArray("partPacks").length())
            assertEquals(0, state.getJSONObject("resources").getJSONArray("packs").length())
            assertEquals(0, state.getJSONObject("notesBackupSettings").getJSONObject("values").length())
            assertNull(host.bridge.operations)
            assertNull(AgentFunctions.operations)
            val generation = state.getString("notesStoreGeneration")
            for (operation in listOf("notes.store.prepare", "notes.store.locked.list", "notes.store.seal.begin", "notes.backup.pending",
                    "notes.requestRole", "sync.open", "sync.status", "operations.listed", "resources.ensure", "shares.list",
                    "voice.begin", "media.prepare", "reminders.permission", "support.purchase", "launcherIcon.set", "folder.choose")) {
                val answer = host.request(operation)
                assertFalse(operation, answer.getBoolean("ok"))
                assertEquals(operation, "unsupported operation", answer.getString("error"))
            }
            for (operation in listOf("notes.store.write.chunk", "notes.backup.read.chunk", "sync.upload.chunk", "shares.read.chunk", "unknown.chunk")) {
                val answer = host.frame(operation, generation, JSONObject(), byteArrayOf(1))
                assertFalse(operation, answer.getJSONObject("meta").getBoolean("ok"))
                assertEquals(operation, "unsupported operation", answer.getJSONObject("meta").getString("error"))
            }
            val pack = host.request("parts.ensure", JSONObject().put("id", "jxlcomplete"))
            assertFalse(pack.getBoolean("ok"))
            assertFalse(host.request("parts.ensure", JSONObject().put("id", "drawing")).getBoolean("ok"))
            assertFalse(File(host.activity.filesDir, "notes").exists())
            assertFalse(File(host.activity.noBackupFilesDir, "sync-staging").exists())
            assertFalse(File(host.activity.noBackupFilesDir, "android-restore").exists())
        }
    }

    @Test fun freeNativeExportIsRefusedBeforeAFileTransferStarts() {
        Host().use { host ->
            val answer = host.request("transfer.begin")
            assertFalse(answer.getBoolean("ok"))
            assertEquals("Watercolor Pro is required", answer.getString("error"))
            assertFalse(host.documents.storageBusy())
        }
    }

    @Test fun paintingRecoveryUsesTheSharedByteOwnerWithoutNotes() {
        Host().use { host ->
            val generation = host.state().getString("notesStoreGeneration")
            val bytes = "kept painting bytes".toByteArray()
            val digest = MessageDigest.getInstance("SHA-256").digest(bytes).toHex()
            assertTrue(host.request("recovery.store.prepare").getBoolean("ok"))
            assertTrue(host.request("recovery.store.write.begin", JSONObject().put("id", "paint-write")
                .put("name", "drawing-fixture.body").put("size", bytes.size).put("digest", digest)).getBoolean("ok"))
            assertTrue(host.frame("recovery.store.write.chunk", generation, JSONObject().put("id", "paint-write").put("offset", 0), bytes)
                .getJSONObject("meta").getBoolean("ok"))
            assertTrue(host.request("recovery.store.write.commit", JSONObject().put("id", "paint-write")).getBoolean("ok"))
            assertTrue(host.request("recovery.store.read.begin", JSONObject().put("id", "paint-read").put("name", "drawing-fixture.body")).getBoolean("ok"))
            val answer = host.frame("recovery.store.read.chunk", generation,
                JSONObject().put("id", "paint-read").put("offset", 0).put("size", bytes.size))
            assertTrue(answer.getJSONObject("meta").getBoolean("ok"))
            assertArrayEquals(bytes, android.util.Base64.decode(answer.getString("bytes"), android.util.Base64.NO_WRAP))
            assertFalse(host.frame("recovery.store.read.chunk", NativeDocumentFrames.generation(),
                JSONObject().put("id", "paint-read").put("offset", 0).put("size", bytes.size)).getJSONObject("meta").getBoolean("ok"))
            assertFalse(File(host.activity.filesDir, "notes").exists())
        }
    }

    @Test fun noteEntryIntentsDoNotOpenNotesInWatercolor() {
        for (action in listOf(Intent.ACTION_MAIN, Intent.ACTION_CREATE_NOTE, RapierLaunchActivity.ACTION_LOCK_NOTE,
                "app.rapier.action.NEW_NOTE", "app.rapier.action.NEW_DRAWING", "app.rapier.action.VOICE_NOTE",
                RapierNotesWidget.ACTION_OPEN, RapierReminders.ACTION_OPEN_REMINDER, ProGate.ACTION_OPEN_PRO)) {
            Host(action).use { host ->
                assertFalse(action, host.activity.notesRoleAvailable())
                assertNull(action, ReflectionHelpers.getField<String?>(host.activity, "pendingNotesKind"))
                assertTrue(action, ReflectionHelpers.getField<java.util.ArrayDeque<*>>(host.activity, "pendingWidgetNotes").isEmpty())
                assertFalse(action, ReflectionHelpers.getField<Boolean>(host.activity, "lockScreenNotesActive"))
                shadowOf(host.activity.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).setKeyguardLocked(true)
                host.controller.newIntent(Intent(action).putExtra(LockedNotes.RESUME, "forged-resume"))
                assertNull(action, ReflectionHelpers.getField<String?>(host.activity, "pendingNotesKind"))
                assertTrue(action, ReflectionHelpers.getField<java.util.ArrayDeque<*>>(host.activity, "pendingWidgetNotes").isEmpty())
                assertFalse(action, ReflectionHelpers.getField<Boolean>(host.activity, "lockScreenNotesActive"))
                assertFalse(action, File(host.activity.filesDir, "notes").exists())
            }
        }
    }

    @Test fun aFinishedPrintsFallbackCannotEndTheNextPrint() {
        Host().use { host ->
            host.controller.start().resume().visible()
            val view = ReflectionHelpers.getField<WebView>(host.activity, "webView")
            ReflectionHelpers.getField<android.widget.FrameLayout>(host.activity, "rootView").addView(view)
            ReflectionHelpers.setField(host.activity, "nativePrintActive", true)
            host.controller.pause().resume()
            ReflectionHelpers.callInstanceMethod<Unit>(host.activity, "finishNativePrint")
            ReflectionHelpers.setField(host.activity, "nativePrintActive", true)
            shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(1500))
            assertTrue(ReflectionHelpers.getField<Boolean>(host.activity, "nativePrintActive"))
            host.controller.pause().stop()
        }
    }

    @Test fun watercolorPdfUriIntakeDoesNotRunNotesPdfExtraction() {
        Host(Intent.ACTION_VIEW).use { host ->
            val pdf = File(host.activity.cacheDir, "sample.pdf").apply {
                writeBytes("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF".toByteArray())
            }
            val intent = Intent(Intent.ACTION_VIEW).setDataAndType(android.net.Uri.fromFile(pdf), "application/octet-stream")
            host.controller.newIntent(intent)
            shadowOf(Looper.getMainLooper()).idle()
            assertFalse(File(host.activity.filesDir, "notes").exists())
        }
    }
}
