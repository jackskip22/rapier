package app.rapier

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.net.Uri
import android.webkit.WebView
import androidx.webkit.JavaScriptExecutionException
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewOutcomeReceiver
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.annotation.LooperMode
import org.robolectric.shadows.ShadowLooper
import org.robolectric.shadow.api.Shadow
import org.robolectric.util.ReflectionHelpers
import java.security.MessageDigest
import java.util.ArrayDeque
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.ExecutorService
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
@LooperMode(LooperMode.Mode.PAUSED)
class NativeCloseTokenOwnerTest {
    @Implements(value = WebViewFeature::class, isInAndroidSdk = false)
    class ListenerFeatureShadow {
        companion object {
            @Implementation @JvmStatic
            fun isFeatureSupported(feature: String): Boolean =
                feature == WebViewFeature.WEB_MESSAGE_LISTENER ||
                    feature == WebViewFeature.DOCUMENT_START_SCRIPT ||
                    Shadow.directlyOn<Boolean, WebViewFeature>(WebViewFeature::class.java, "isFeatureSupported",
                        ReflectionHelpers.ClassParameter.from(String::class.java, feature))
        }
    }

    @Implements(value = WebViewCompat::class, isInAndroidSdk = false)
    @Suppress("UNUSED_PARAMETER")
    class ListenerTransportShadow {
        companion object {
            val documentStarts = mutableListOf<Triple<WebView, String, Set<String>>>()

            @Implementation @JvmStatic
            fun addWebMessageListener(view: WebView, name: String, origins: Set<String>,
                listener: WebViewCompat.WebMessageListener) = Unit

            @Implementation @JvmStatic
            fun removeWebMessageListener(view: WebView, name: String) = Unit

            @Implementation @JvmStatic
            fun addDocumentStartJavaScript(view: WebView, script: String, origins: Set<String>): ScriptHandler {
                documentStarts.add(Triple(view, script, origins.toSet()))
                return object : ScriptHandler { override fun remove() = Unit }
            }
        }
    }
    class FinishActivity : MainActivity() {
        enum class FinishMode { FRAMEWORK, THROW, RETURN }
        var finishMode = FinishMode.FRAMEWORK
        var finishCalls = 0
        val finishOrigins = mutableListOf<String>()
        override fun finish() {
            finishCalls++
            finishOrigins.add(Throwable("finish caller").stackTraceToString())
            when (finishMode) {
                FinishMode.FRAMEWORK -> super.finish()
                FinishMode.THROW -> throw IllegalStateException("fixture finish outcome unknown")
                FinishMode.RETURN -> Unit
            }
        }
        fun deliverIntent(intent: Intent) = onNewIntent(intent)
    }

    private class DeferredIo : AbstractExecutorService() {
        private val queue = ArrayDeque<Runnable>()
        private var stopped = false
        override fun execute(command: Runnable) { synchronized(queue) { check(!stopped); queue.add(command) } }
        override fun shutdown() { stopped = true }
        override fun shutdownNow(): MutableList<Runnable> = synchronized(queue) {
            queue.toMutableList().also { queue.clear(); stopped = true }
        }
        override fun isShutdown() = stopped
        override fun isTerminated() = stopped && queue.isEmpty()
        override fun awaitTermination(timeout: Long, unit: TimeUnit) = isTerminated
        fun releaseAll() {
            while (true) {
                val next = synchronized(queue) { queue.pollFirst() } ?: break
                val task = FutureTask { next.run() }
                Thread(task, "CloseOwnerFixtureIO").start()
                task.get(10, TimeUnit.SECONDS)
                ShadowLooper.idleMainLooper()
            }
        }
    }

    private lateinit var controller: ActivityController<FinishActivity>
    private lateinit var activity: FinishActivity
    private lateinit var view: WebView
    private lateinit var bridge: RapierBridge
    private lateinit var documents: RapierDocuments
    private lateinit var processIo: ExecutorService
    private val deferred = DeferredIo()
    private val events = mutableListOf<JSONObject>()
    private var serial = 0
    private var receiptPreferencesForCleanup: SharedPreferences? = null

    private fun proxy(out: MutableList<JSONObject>) = object : JavaScriptReplyProxy() {
        override fun postMessage(message: String) { out.add(JSONObject(message)) }
        override fun postMessage(arrayBuffer: ByteArray) { error("Unexpected binary event") }
        override fun executeJavaScript(script: String, receiver: WebViewOutcomeReceiver<String, JavaScriptExecutionException>?) {
            error("Unexpected frame script")
        }
    }

    @Before fun open() {
        controller = Robolectric.buildActivity(FinishActivity::class.java).create().start().resume().visible()
        activity = controller.get()
        assertFalse("Fixture must start with a live Activity", activity.isFinishing)
        assertFalse(activity.isDestroyed)
        documents = ReflectionHelpers.getField(activity, "documents")
        processIo = ReflectionHelpers.getField(documents, "ioExecutor")
        processIo.submit {}.get(10, TimeUnit.SECONDS)
        ReflectionHelpers.getField<ExecutorService>(documents, "intakeExecutor").submit {}.get(10, TimeUnit.SECONDS)
        ShadowLooper.idleMainLooper()
        view = WebView(activity)
        ReflectionHelpers.setField(activity, "webView", view)
        ReflectionHelpers.getField<android.widget.FrameLayout>(activity, "rootView").addView(view)
        ReflectionHelpers.setField(activity, "pageReadyForNotes", true)
        ReflectionHelpers.setField(activity, "hostReplyProxy", proxy(events))
        bridge = RapierBridge(activity, view, documents, ReflectionHelpers.getField(activity, "billing"))
        ReflectionHelpers.setField(activity, "bridge", bridge)
        ReflectionHelpers.setField(documents, "ioExecutor", deferred)
        assertFalse(documents.storageBusy())
        coldReceiptOwner()
        assertTrue(documents.canCloseWithSettledSaveReceipts())
        assertTrue(documents.pendingSaveEventMessages().isEmpty())
        assertEquals(0, activity.finishCalls)
    }

    @After fun close() {
        receiptPreferencesForCleanup?.let { ReflectionHelpers.setField(documents, "prefs\$delegate", lazyOf(it)) }
        if (::documents.isInitialized) ReflectionHelpers.setField(documents, "ioExecutor", processIo)
        if (::controller.isInitialized) controller.pause().stop().destroy()
    }

    private fun request(operation: String, args: JSONObject = JSONObject(), onReply: ((JSONObject) -> Unit)? = null): MutableList<JSONObject> {
        val replies = mutableListOf<JSONObject>()
        bridge.handleHostRequest(JSONObject().put("id", "close-owner-${++serial}").put("operation", operation)
            .put("arguments", args).toString(), { raw ->
                val response = JSONObject(raw)
                replies.add(response)
                onReply?.invoke(response)
            }, { error("Unexpected control-frame response") })
        return replies
    }

    private fun approve(token: Long, onReply: ((JSONObject) -> Unit)? = null) =
        request("window.closeApproved", JSONObject().put("closeToken", token), onReply)
    private fun cancel(token: Long) = request("window.cancelClose", JSONObject().put("closeToken", token))
    private fun dirty(value: Boolean) = request("document.dirty", JSONObject().put("dirty", value))
    private fun approval(): Any = checkNotNull(ReflectionHelpers.getField<Any?>(bridge, "closeApproval"))

    private fun deliverClose(owner: RapierBridge = bridge, held: Any = approval()) {
        owner.javaClass.getDeclaredMethod("finishClose", held.javaClass).apply { isAccessible = true }.invoke(owner, held)
    }

    private fun result(replies: List<JSONObject>): JSONObject {
        assertEquals(1, replies.size)
        assertTrue(replies.single().getBoolean("ok"))
        return replies.single().getJSONObject("result")
    }
    private fun cancelled(replies: List<JSONObject>, token: Long) {
        val value = result(replies)
        assertEquals(token, value.getLong("closeToken"))
        assertTrue(value.getBoolean("cancelled"))
        assertFalse(value.has("closing"))
    }
    private fun closing(replies: List<JSONObject>, token: Long) {
        val value = result(replies)
        assertEquals(token, value.getLong("closeToken"))
        assertTrue(value.getBoolean("closing"))
        assertFalse(value.has("cancelled"))
    }
    private fun refused(replies: List<JSONObject>) {
        assertEquals(1, replies.size)
        assertFalse(replies.single().getBoolean("ok"))
        assertFalse(replies.single().optJSONObject("result")?.optBoolean("cancelled") == true)
    }
    private fun cancelledEvents(token: Long) = events.filter {
        it.optString("event") == "window.closeCancelled" && it.optJSONObject("detail")?.optLong("closeToken") == token
    }
    private fun frame(): MutableList<JSONObject> {
        val replies = mutableListOf<JSONObject>()
        val header = JSONObject().put("v", NativeTransport.VERSION).put("op", "transfer.chunk")
            .put("requestId", "close-frame-${++serial}").put("generation", NativeDocumentFrames.generation())
            .put("meta", JSONObject().put("requestId", "absent-transfer").put("sequence", 0))
        bridge.handleHostFrame(NativeTransport.frame(header.toString(), byteArrayOf(1)), null) {
            replies.add(JSONObject(it as String))
        }
        return replies
    }

    private fun coldReceiptOwner(preferences: SharedPreferences =
        activity.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE)) {
        assertFalse(documents.storageBusy())
        val lock = ReflectionHelpers.getStaticField<Any>(RapierDocuments::class.java, "saveEventLock")
        synchronized(lock) {
            assertNull(ReflectionHelpers.getStaticField<Any?>(RapierDocuments::class.java, "activeSave"))
            ReflectionHelpers.getStaticField<MutableMap<String, String>>(RapierDocuments::class.java, "pendingSaveEvents").clear()
            ReflectionHelpers.setStaticField(RapierDocuments::class.java, "pendingSaveEventStoreHydrated", false)
            ReflectionHelpers.setStaticField(RapierDocuments::class.java, "pendingSaveEventStoreReadable", true)
            receiptPreferencesForCleanup = activity.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE)
            ReflectionHelpers.setField(documents, "prefs\$delegate", lazyOf(preferences))
        }
    }

    private fun receiptsSettled(): Boolean = documents.canCloseWithSettledSaveReceipts()

    @Test fun validApprovalIsDeferredAndClosingReceiptNeverMeansUnsealed() {
        val replies = approve(1)
        assertTrue(replies.isEmpty())
        assertFalse(activity.isFinishing)
        val held = approval()
        deliverClose(held = held)
        closing(replies, 1)
        assertTrue(activity.isFinishing)
        assertEquals(1, activity.finishCalls)
        deliverClose(held = held)
        assertEquals("A delivered finalizer cannot repeat finish", 1, activity.finishCalls)
        assertTrue(cancelledEvents(1).isEmpty())
    }

    @Test fun cancelBeforeApprovalRetiresTheToken() {
        cancelled(cancel(1), 1)
        cancelled(approve(1), 1)
        assertFalse(activity.isFinishing)
        assertEquals(0, activity.finishCalls)
    }

    @Test fun staleCancelOlderApprovalAndDuplicateApprovalCannotReplaceNewerAuthority() {
        cancelled(cancel(1), 1)
        val newer = approve(2)
        val held = approval()
        cancelled(cancel(1), 1)
        cancelled(approve(1), 1)
        refused(approve(2))
        assertSame(held, approval())
        assertTrue(newer.isEmpty())
        deliverClose(held = held)
        closing(newer, 2)
    }

    @Test fun invalidTokenNeverApprovesDestruction() {
        refused(request("window.closeApproved"))
        for (token in listOf<Any>(0, -1, 1.5, "1", true, 9007199254740992.0)) {
            refused(request("window.closeApproved", JSONObject().put("closeToken", token)))
        }
        assertFalse(activity.isFinishing)
        assertEquals(0, activity.finishCalls)
    }

    @Test fun overlappingApprovalCannotSurviveCancellationProofFromThePriorReply() {
        var cancelledSecond: List<JSONObject>? = null
        var replayedSecond: List<JSONObject>? = null
        val first = approve(1) { response ->
            if (response.optJSONObject("result")?.optBoolean("cancelled") == true) {
                cancelledSecond = cancel(2)
                replayedSecond = approve(2)
            }
        }
        val held = approval()
        refused(approve(2))
        assertSame("Overlapping approval must preserve the first owner", held, approval())
        assertTrue(first.isEmpty())
        assertNull("Refusal must not invoke the first cancellation callback", cancelledSecond)
        cancelled(cancel(1), 1)
        cancelled(first, 1)
        cancelled(checkNotNull(cancelledSecond), 2)
        cancelled(checkNotNull(replayedSecond), 2)
        cancelled(approve(2), 2)
        deliverClose(held = held)
        assertEquals(0, activity.finishCalls)
    }

    private fun finishFromCancellationReply(): MutableList<JSONObject> = approve(1) { response ->
        if (response.optJSONObject("result")?.optBoolean("cancelled") == true) {
            val next = approve(2)
            deliverClose()
            closing(next, 2)
        }
    }

    @Test fun intakeAdmissionRechecksAfterCancellationReplyCommitsAnotherFinish() {
        val first = finishFromCancellationReply()
        val intake = mutableListOf<JSONObject>()
        val session: String = ReflectionHelpers.getField(documents, "intakePageSession")
        MainActivity::class.java.getDeclaredMethod("handleNativeIntakeMessage", String::class.java, JavaScriptReplyProxy::class.java)
            .apply { isAccessible = true }.invoke(activity, JSONObject().put("type", "ready").put("session", "reentered").toString(), proxy(intake))
        cancelled(first, 1)
        assertTrue(activity.isFinishing)
        assertEquals(1, activity.finishCalls)
        assertEquals("error", intake.single().getString("type"))
        assertEquals(session, ReflectionHelpers.getField<String>(documents, "intakePageSession"))
        closing(cancel(2), 2)
    }

    @Test fun intentAdmissionRechecksAfterCancellationReplyCommitsAnotherFinish() {
        val originalIntent = activity.intent
        val first = finishFromCancellationReply()
        activity.deliverIntent(Intent(Intent.ACTION_MAIN))
        cancelled(first, 1)
        assertTrue(activity.isFinishing)
        assertEquals(1, activity.finishCalls)
        assertSame(originalIntent, activity.intent)
        closing(cancel(2), 2)
    }

    @Test fun alreadyActiveJsonRequestRefusesClose() {
        val picked = request("file.open", JSONObject().put("purpose", "open"))
        assertTrue("The real picker callback is still outstanding", picked.isEmpty())
        cancelled(approve(1), 1)
        assertFalse(activity.isFinishing)
        MainActivity::class.java.getDeclaredMethod("finishFileChooser", Int::class.javaPrimitiveType, Intent::class.java)
            .apply { isAccessible = true }.invoke(activity, Activity.RESULT_CANCELED, null)
        assertEquals(1, picked.size)
        assertEquals(0, activity.finishCalls)
    }

    @Test fun activeBinaryFailureCannotBecomeCloseAuthority() {
        val binary = frame()
        assertTrue(binary.isEmpty())
        cancelled(approve(1), 1)
        deferred.releaseAll()
        assertFalse(binary.single().getJSONObject("meta").getBoolean("ok"))
        assertFalse(activity.isFinishing)
    }

    @Test fun newlyAdmittedJsonAndBinaryFailureWithdrawBeforeTheirOwnersRun() {
        val first = approve(1)
        val firstHeld = approval()
        refused(request("unsupported.close-fixture-operation"))
        cancelled(first, 1)
        deliverClose(held = firstHeld)
        val second = approve(2)
        val secondHeld = approval()
        val binary = frame()
        cancelled(second, 2)
        assertTrue("The binary owner is still queued", binary.isEmpty())
        deferred.releaseAll()
        assertFalse(binary.single().getJSONObject("meta").getBoolean("ok"))
        deliverClose(held = secondHeld)
        assertFalse(activity.isFinishing)
    }

    @Test fun actualStorageWorkAndRetainedSaveReceiptEachRefuseClose() {
        val digest = MessageDigest.getInstance("SHA-256").digest(byteArrayOf()).joinToString("") { "%02x".format(it) }
        documents.beginTransfer(JSONObject().put("purpose", "export").put("requestId", "close-busy")
            .put("name", "close.md").put("mime", "text/markdown").put("documentAuthority", "close-document")
            .put("documentGeneration", 1).put("documentRevision", 1).put("payloadLength", 0).put("payloadDigest", digest))
        assertTrue(documents.storageBusy())
        cancelled(approve(1), 1)
        assertTrue(documents.cancelTransfer("close-busy").getBoolean("cancelled"))
        assertFalse(documents.storageBusy())
        assertTrue(documents.pendingSaveEventMessages().isNotEmpty())
        cancelled(approve(2), 2)
        assertEquals(0, activity.finishCalls)
    }

    @Test fun dirtyBeforeApprovalIsAllowedButNewDirtyTrueWithdrawsAndFalseDoesNot() {
        assertTrue(dirty(true).single().getBoolean("ok"))
        val replies = approve(1)
        val held = approval()
        assertTrue(dirty(false).single().getBoolean("ok"))
        assertSame(held, approval())
        assertTrue(replies.isEmpty())
        assertTrue(dirty(true).single().getBoolean("ok"))
        cancelled(replies, 1)
        assertEquals(1, cancelledEvents(1).size)
        deliverClose(held = held)
        assertFalse(activity.isFinishing)
    }

    @Test fun actualDurableBindingChangeInvalidatesTheCapturedTuple() {
        val uri = Uri.parse("content://close.fixture/document.md")
        activity.contentResolver.takePersistableUriPermission(uri,
            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        assertTrue(documents.bindDocumentAuthority(uri.toString(), "close-a", "sha256:" + "a".repeat(64) + ":1"))
        val replies = approve(1)
        val held = approval()
        assertTrue(documents.bindDocumentAuthority(uri.toString(), "close-b", "sha256:" + "b".repeat(64) + ":2"))
        deliverClose(held = held)
        cancelled(replies, 1)
        assertFalse(activity.isFinishing)
    }

    @Test fun closingReplyReentryWithdrawsBeforeFinishAndRefusesNewPicker() {
        var picker: List<JSONObject>? = null
        val replies = approve(1) { response ->
            if (response.optJSONObject("result")?.optBoolean("closing") == true) {
                picker = request("file.open", JSONObject().put("purpose", "open"))
            }
        }
        deliverClose()
        closing(replies, 1)
        refused(checkNotNull(picker))
        assertEquals(1, cancelledEvents(1).size)
        assertNull(ReflectionHelpers.getField<Any?>(activity, "documentPickerReply"))
        assertFalse(activity.isFinishing)
        assertEquals(0, activity.finishCalls)
    }

    @Test fun failedClosingReplyBeforeFinishWithdrawsWithMatchingEvent() {
        val replies = approve(1) { throw IllegalStateException("fixture response delivery failure") }
        deliverClose()
        closing(replies, 1)
        assertEquals(1, cancelledEvents(1).size)
        assertFalse(activity.isFinishing)
        assertEquals(0, activity.finishCalls)
    }

    @Test fun newIntentBeforeFinishWithdrawsPendingApproval() {
        val replies = approve(1)
        val held = approval()
        val intent = Intent(Intent.ACTION_MAIN)
        activity.deliverIntent(intent)
        cancelled(replies, 1)
        assertSame(intent, activity.intent)
        deliverClose(held = held)
        assertFalse(activity.isFinishing)
    }

    @Config(shadows = [ListenerFeatureShadow::class, ListenerTransportShadow::class])
    @Test fun rendererLossDisposesAuthorityWithoutWithdrawalProof() {
        ListenerTransportShadow.documentStarts.clear()
        val replies = approve(1)
        val held = approval()
        val oldBridge = bridge
        MainActivity::class.java.getDeclaredMethod("recoverFromRendererLoss", WebView::class.java, Boolean::class.javaPrimitiveType)
            .apply { isAccessible = true }.invoke(activity, view, false)
        assertTrue(replies.isEmpty())
        assertTrue(cancelledEvents(1).isEmpty())
        deliverClose(oldBridge, held)
        assertEquals(activity.finishOrigins.joinToString("\n"), 0, activity.finishCalls)
        bridge = ReflectionHelpers.getField(activity, "bridge")
        view = ReflectionHelpers.getField(activity, "webView")
        assertEquals(1, ListenerTransportShadow.documentStarts.size)
        val (registeredView, script, origins) = ListenerTransportShadow.documentStarts.single()
        assertSame(view, registeredView)
        val names = if (BuildConfig.NATIVE_APP == "watercolor") " globalThis.__RAPIER_NATIVE_APP = \"watercolor\";" else ""
        assertEquals("if (window === window.top) {" + names + " globalThis.__RAPIER_ANDROID_UPDATED = false; }", script)
        assertEquals(setOf("https://appassets.androidplatform.net"), origins)
    }

    @Test fun bridgeDisposalNeverRepliesCancelledImmediatelyBeforeDestruction() {
        val replies = approve(1)
        val held = approval()
        bridge.destroy()
        assertTrue(replies.isEmpty())
        assertTrue(cancelledEvents(1).isEmpty())
        refused(cancel(1))
        deliverClose(held = held)
        assertEquals(0, activity.finishCalls)
    }

    @Test fun committedFinishKeepsFenceAgainstDirtyCancelIntakeAndNewIntent() {
        val replies = approve(1)
        deliverClose()
        closing(replies, 1)
        assertTrue(activity.isFinishing)
        dirty(true)
        closing(cancel(1), 1)
        closing(approve(1), 1)
        refused(cancel(2))
        refused(request("document.detach"))
        val intake = mutableListOf<JSONObject>()
        val session: String = ReflectionHelpers.getField(documents, "intakePageSession")
        MainActivity::class.java.getDeclaredMethod("handleNativeIntakeMessage", String::class.java, JavaScriptReplyProxy::class.java)
            .apply { isAccessible = true }.invoke(activity, JSONObject().put("type", "ready").put("session", "late").toString(), proxy(intake))
        assertEquals("error", intake.single().getString("type"))
        assertEquals(session, ReflectionHelpers.getField<String>(documents, "intakePageSession"))
        val originalIntent = activity.intent
        activity.deliverIntent(Intent(Intent.ACTION_VIEW, Uri.parse("content://close.fixture/late.md")))
        assertSame(originalIntent, activity.intent)
        assertTrue(cancelledEvents(1).isEmpty())
        assertEquals(1, activity.finishCalls)
    }

    private fun unknownFinish(mode: FinishActivity.FinishMode) {
        activity.finishMode = mode
        val replies = approve(1)
        val held = approval()
        deliverClose(held = held)
        closing(replies, 1)
        assertEquals(1, activity.finishCalls)
        assertFalse(activity.isFinishing)
        dirty(true)
        closing(cancel(1), 1)
        refused(request("document.detach"))
        deliverClose(held = held)
        assertEquals(1, activity.finishCalls)
        assertTrue(cancelledEvents(1).isEmpty())
    }
    @Test fun finishThrowAfterInvocationRemainsUnknownAndNeverMintedCancelled() = unknownFinish(FinishActivity.FinishMode.THROW)
    @Test fun finishReturnWithoutFinishingRemainsUnknownAndNeverMintedCancelled() = unknownFinish(FinishActivity.FinishMode.RETURN)

    @Test fun corruptColdReceiptStoreIsNotSettledDespiteItsEmptyProjection() {
        ReflectionHelpers.setField(documents, "ioExecutor", processIo)
        bridge.destroy()
        documents.destroy()
        processIo.submit {}.get(10, TimeUnit.SECONDS)
        val prefs = activity.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE)
        assertTrue(prefs.edit().putString(RapierState.PENDING_SAVE_EVENTS, "{corrupt").commit())
        documents = RapierDocuments(activity)
        processIo.submit {}.get(10, TimeUnit.SECONDS)
        ReflectionHelpers.getField<ExecutorService>(documents, "intakeExecutor").submit {}.get(10, TimeUnit.SECONDS)
        ShadowLooper.idleMainLooper()
        ReflectionHelpers.setField(activity, "documents", documents)
        bridge = RapierBridge(activity, view, documents, ReflectionHelpers.getField(activity, "billing"))
        ReflectionHelpers.setField(activity, "bridge", bridge)
        ReflectionHelpers.setField(documents, "ioExecutor", deferred)
        coldReceiptOwner(prefs)
        assertTrue(documents.pendingSaveEventMessages().isEmpty())
        val gate = documents.javaClass.declaredMethods.single {
            it.name.substringBefore('$') == "canCloseWithSettledSaveReceipts" && it.parameterCount == 0
        }.apply { isAccessible = true }
        assertEquals(false, gate.invoke(documents))
        cancelled(approve(1), 1)
        assertEquals("{corrupt", prefs.getString(RapierState.PENDING_SAVE_EVENTS, null))
        assertEquals(0, activity.finishCalls)
    }

    @Test fun absentAndValidEmptyColdReceiptStoreRemainSettled() {
        val prefs = activity.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE)
        assertFalse(prefs.contains(RapierState.PENDING_SAVE_EVENTS))
        coldReceiptOwner(prefs)
        assertTrue(receiptsSettled())
        assertTrue(receiptsSettled())
        assertTrue(documents.pendingSaveEventMessages().isEmpty())
        assertFalse("A query must not manufacture a receipt preference", prefs.contains(RapierState.PENDING_SAVE_EVENTS))

        assertTrue(prefs.edit().putString(RapierState.PENDING_SAVE_EVENTS, "[]").commit())
        coldReceiptOwner(prefs)
        assertTrue(receiptsSettled())
        assertTrue(receiptsSettled())
        assertTrue(documents.pendingSaveEventMessages().isEmpty())
        assertEquals("[]", prefs.getString(RapierState.PENDING_SAVE_EVENTS, null))
        val replies = approve(1)
        assertTrue(replies.isEmpty())
        deliverClose()
        closing(replies, 1)
        assertEquals(1, activity.finishCalls)
    }

    @Test fun validColdPendingReceiptNeedsMatchingAcknowledgement() {
        val prefs = activity.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE)
        val digest = MessageDigest.getInstance("SHA-256").digest(byteArrayOf()).joinToString("") { "%02x".format(it) }
        documents.beginTransfer(JSONObject().put("purpose", "export").put("requestId", "close-cold-receipt")
            .put("name", "close.md").put("mime", "text/markdown").put("documentAuthority", "close-document")
            .put("documentGeneration", 1).put("documentRevision", 1).put("payloadLength", 0).put("payloadDigest", digest))
        assertTrue(documents.cancelTransfer("close-cold-receipt").getBoolean("cancelled"))
        assertFalse(documents.storageBusy())
        assertFalse(prefs.contains(RapierState.PENDING_SAVE))
        val message = documents.pendingSaveEventMessages().single()
        val raw = checkNotNull(prefs.getString(RapierState.PENDING_SAVE_EVENTS, null))
        coldReceiptOwner(prefs)
        assertFalse(receiptsSettled())
        assertFalse(receiptsSettled())
        assertEquals(listOf(message), documents.pendingSaveEventMessages())
        assertEquals(raw, prefs.getString(RapierState.PENDING_SAVE_EVENTS, null))
        cancelled(approve(1), 1)

        assertTrue(documents.acknowledgeSaveEvent("close-cold-receipt", "0".repeat(64)))
        assertEquals(listOf(message), documents.pendingSaveEventMessages())
        assertEquals(raw, prefs.getString(RapierState.PENDING_SAVE_EVENTS, null))
        assertFalse(receiptsSettled())
        assertTrue(documents.acknowledgeSaveEvent("close-cold-receipt", digest))
        assertTrue(documents.pendingSaveEventMessages().isEmpty())
        assertTrue(receiptsSettled())
        assertFalse(prefs.contains(RapierState.PENDING_SAVE_EVENTS))
        val replies = approve(2)
        assertTrue(replies.isEmpty())
        deliverClose()
        closing(replies, 2)
        assertEquals(1, activity.finishCalls)
    }

    @Test fun wrongTypedColdReceiptStoreRefusesFirstAndRepeatedQueriesAndRetainsValue() {
        val prefs = activity.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE)
        assertTrue(prefs.edit().putInt(RapierState.PENDING_SAVE_EVENTS, 7).commit())
        coldReceiptOwner(prefs)
        assertFalse(receiptsSettled())
        assertFalse(receiptsSettled())
        assertTrue(documents.pendingSaveEventMessages().isEmpty())
        assertTrue(prefs.contains(RapierState.PENDING_SAVE_EVENTS))
        assertEquals(7, prefs.getInt(RapierState.PENDING_SAVE_EVENTS, -1))
        assertFalse(documents.acknowledgeSaveEvent("close-wrong-type", "0".repeat(64)))
        cancelled(approve(1), 1)
        assertFalse(receiptsSettled())
        assertEquals(7, prefs.getInt(RapierState.PENDING_SAVE_EVENTS, -1))
        assertEquals(0, activity.finishCalls)
    }

    @Test fun throwingReceiptReadRefusesFirstAndRepeatedQueriesAndRetainsValue() {
        val prefs = activity.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE)
        assertTrue(prefs.edit().putString(RapierState.PENDING_SAVE_EVENTS, "[]").commit())
        var reads = 0
        val rejecting = object : SharedPreferences by prefs {
            override fun getString(key: String, defValue: String?): String? {
                if (key == RapierState.PENDING_SAVE_EVENTS) {
                    reads++
                    throw IllegalStateException("fixture receipt read unavailable")
                }
                return prefs.getString(key, defValue)
            }
        }
        coldReceiptOwner(rejecting)
        assertFalse(receiptsSettled())
        assertFalse(receiptsSettled())
        assertTrue(documents.pendingSaveEventMessages().isEmpty())
        assertEquals("[]", prefs.getString(RapierState.PENDING_SAVE_EVENTS, null))
        assertFalse(documents.acknowledgeSaveEvent("close-read-failed", "0".repeat(64)))
        cancelled(approve(1), 1)
        assertFalse(receiptsSettled())
        assertEquals("The existing unreadable owner is sticky after the first failed hydration", 1, reads)
        assertEquals("[]", prefs.getString(RapierState.PENDING_SAVE_EVENTS, null))
        assertEquals(0, activity.finishCalls)
    }

    @Test fun throwingLazyReceiptPreferencesInitializationRefusesFirstAndRepeatedQueries() {
        val prefs = activity.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE)
        assertTrue(prefs.edit().putString(RapierState.PENDING_SAVE_EVENTS, "[]").commit())
        coldReceiptOwner(prefs)
        var initializations = 0
        ReflectionHelpers.setField(documents, "prefs\$delegate", lazy<SharedPreferences> {
            initializations++
            throw IllegalStateException("fixture preferences initialization unavailable")
        })
        assertFalse(receiptsSettled())
        assertFalse(receiptsSettled())
        assertTrue(documents.pendingSaveEventMessages().isEmpty())
        assertFalse(documents.acknowledgeSaveEvent("close-prefs-failed", "0".repeat(64)))
        cancelled(approve(1), 1)
        assertFalse(receiptsSettled())
        assertEquals(1, initializations)
        assertEquals("[]", prefs.getString(RapierState.PENDING_SAVE_EVENTS, null))
        assertEquals(0, activity.finishCalls)
    }

    @Test fun inFlightPlayAssetDeliveryRequestDoesNotBlockOrWithdrawCloseApproval() {
        val active = ReflectionHelpers.getField<java.util.concurrent.ConcurrentHashMap<String, String>>(bridge, "activeHostRequestIds")
        active["play-part-1"] = "parts.ensure"
        active["play-res-1"] = "resources.ensure"
        try {
            val replies = approve(1)
            assertTrue(replies.isEmpty())
            val held = approval()
            assertTrue(request("window.backState", JSONObject().put("consumes", false)).single().getBoolean("ok"))
            assertTrue(request("window.checkpointCompleted", JSONObject().put("checkpoint", 1L)).single().getBoolean("ok"))
            assertSame(held, approval())
            deliverClose(held = held)
            closing(replies, 1)
            assertTrue(activity.isFinishing)
            assertEquals(1, activity.finishCalls)
        } finally {
            active.remove("play-part-1")
            active.remove("play-res-1")
        }
    }
}
