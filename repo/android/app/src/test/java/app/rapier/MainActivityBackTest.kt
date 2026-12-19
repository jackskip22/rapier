package app.rapier

import android.app.Application
import android.app.AlertDialog
import android.content.DialogInterface
import android.os.SystemClock
import android.webkit.ValueCallback
import android.webkit.WebView
import android.window.OnBackInvokedCallback
import androidx.webkit.JavaScriptExecutionException
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewOutcomeReceiver
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import org.robolectric.shadows.ShadowApplication
import org.robolectric.shadows.ShadowLooper
import org.robolectric.util.ReflectionHelpers

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
@LooperMode(LooperMode.Mode.PAUSED)
class MainActivityBackTest {
    private lateinit var controller: ActivityController<MainActivity>
    private lateinit var activity: MainActivity
    private lateinit var view: WebView
    private lateinit var bridge: RapierBridge
    private val events = mutableListOf<JSONObject>()
    private var destroyed = false

    @Before fun open() {
        ShadowApplication.setEnableOnBackInvokedCallback(true)
        controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume().visible()
        activity = controller.get()
        assertFalse("Activity must be live before renderer injection", activity.isFinishing)
        assertFalse(activity.isDestroyed)
        view = WebView(activity)
        ReflectionHelpers.setField(activity, "webView", view)
        ReflectionHelpers.getField<android.widget.FrameLayout>(activity, "rootView").addView(view)
        ReflectionHelpers.setField(activity, "pageReadyForNotes", true)
        ReflectionHelpers.setField(activity, "hostReplyProxy", object : JavaScriptReplyProxy() {
            override fun postMessage(message: String) { events.add(JSONObject(message)) }
            override fun postMessage(arrayBuffer: ByteArray) { error("Unexpected binary close event") }
            override fun executeJavaScript(
                script: String,
                receiver: WebViewOutcomeReceiver<String, JavaScriptExecutionException>?,
            ) { error("Unexpected frame script") }
        })
        bridge = RapierBridge(
            activity, view,
            ReflectionHelpers.getField(activity, "documents"),
            ReflectionHelpers.getField(activity, "billing"),
        )
        ReflectionHelpers.setField(activity, "bridge", bridge)
        assertFalse("Back fixture must start live", activity.isFinishing)
        assertNotNull(topCallback())
    }

    @After fun close() {
        if (!destroyed && ::controller.isInitialized) controller.pause().stop().destroy()
    }

    private fun topCallback(): OnBackInvokedCallback? {
        val dispatcher = checkNotNull(ReflectionHelpers.getField<Any?>(
            activity.onBackInvokedDispatcher, "mActualDispatcher",
        )) { "The Activity window dispatcher must be attached" }
        return ReflectionHelpers.callInstanceMethod(dispatcher, "getTopCallback")
    }

    private fun pressBack() {
        checkNotNull(topCallback()).onBackInvoked()
        ShadowLooper.idleMainLooper()
    }

    private fun answerPage(value: String) {
        checkNotNull(shadowOf(view).lastEvaluatedJavascriptCallback).onReceiveValue(value)
        ShadowLooper.idleMainLooper()
    }

    private fun closeRequests() = events.filter { it.optString("event") == "window.closeRequested" }

    private fun elapseBackGrace() {
        val attempt = checkNotNull(ReflectionHelpers.getField<Any?>(activity, "backAttempt"))
        ReflectionHelpers.setField(attempt, "startedAt", SystemClock.elapsedRealtime() - 5_001L)
    }

    private fun nativeBackChoice(): AlertDialog? = ReflectionHelpers.getField(activity, "backWaitDialog")

    @Test fun silentRendererCoalescesBackAndOnlyExplicitChoiceBackgrounds() {
        pressBack()
        val answer = checkNotNull(shadowOf(view).lastEvaluatedJavascriptCallback)
        repeat(3) { pressBack() }
        assertSame(answer, shadowOf(view).lastEvaluatedJavascriptCallback)
        elapseBackGrace()
        assertNull(nativeBackChoice())
        assertFalse(shadowOf(activity).isTaskMovedToBack)
        pressBack()
        val waiting = checkNotNull(nativeBackChoice())
        waiting.getButton(DialogInterface.BUTTON_POSITIVE).performClick()
        ShadowLooper.idleMainLooper()
        pressBack()
        assertSame(answer, shadowOf(view).lastEvaluatedJavascriptCallback)
        assertNull(nativeBackChoice())
        elapseBackGrace()
        pressBack()
        checkNotNull(nativeBackChoice()).getButton(DialogInterface.BUTTON_NEGATIVE).performClick()
        ShadowLooper.idleMainLooper()
        assertTrue(shadowOf(activity).isTaskMovedToBack)
        assertFalse(activity.isFinishing)
        assertSame(view, ReflectionHelpers.getField<WebView>(activity, "webView"))
        answer.onReceiveValue("false")
        ShadowLooper.idleMainLooper()
        assertTrue(closeRequests().isEmpty())
    }

    @Test fun delayedRepliesAndPausedChoiceCannotActOnResumedAttempt() {
        pressBack()
        val answer = checkNotNull(shadowOf(view).lastEvaluatedJavascriptCallback)
        elapseBackGrace()
        pressBack()
        val choice = checkNotNull(nativeBackChoice())
        answer.onReceiveValue("false")
        ShadowLooper.idleMainLooper()
        assertEquals(1, closeRequests().size)
        assertFalse(activity.isFinishing)
        controller.pause().resume()
        assertNull(nativeBackChoice())
        pressBack()
        val resumedAnswer = checkNotNull(shadowOf(view).lastEvaluatedJavascriptCallback)
        elapseBackGrace()
        pressBack()
        val resumedChoice = checkNotNull(nativeBackChoice())
        choice.getButton(DialogInterface.BUTTON_POSITIVE).performClick()
        choice.getButton(DialogInterface.BUTTON_NEGATIVE).performClick()
        answer.onReceiveValue("false")
        ShadowLooper.idleMainLooper()
        assertSame(resumedChoice, nativeBackChoice())
        assertFalse(shadowOf(activity).isTaskMovedToBack)
        assertEquals(1, closeRequests().size)
        resumedAnswer.onReceiveValue("true")
        ShadowLooper.idleMainLooper()
        assertNull(nativeBackChoice())
        assertFalse(activity.isFinishing)
    }

    @Test fun pendingCloseAllowsPageConfirmationBackAndCleanStateReleasesSystemBack() {
        pressBack()
        answerPage("false")
        assertEquals(1, closeRequests().size)
        pressBack()
        answerPage("true")
        assertEquals(1, closeRequests().size)
        assertNull(nativeBackChoice())
        assertFalse(activity.isFinishing)
        pressBack()
        val answer = checkNotNull(shadowOf(view).lastEvaluatedJavascriptCallback)
        elapseBackGrace()
        pressBack()
        val choice = checkNotNull(nativeBackChoice())
        val callback = topCallback()
        activity.publishBackState(false)
        assertNotSame(callback, topCallback())
        assertNull(nativeBackChoice())
        choice.getButton(DialogInterface.BUTTON_NEGATIVE).performClick()
        answer.onReceiveValue("false")
        ShadowLooper.idleMainLooper()
        assertFalse(shadowOf(activity).isTaskMovedToBack)
        assertFalse(activity.isFinishing)
        assertEquals(1, closeRequests().size)
    }

    @Test fun consumedPageBackKeepsActivityOpen() {
        pressBack()
        answerPage("true")
        assertFalse(activity.isFinishing)
        assertTrue(closeRequests().isEmpty())
    }

    @Test fun unconsumedPageBackNegotiatesThenApprovedProtocolFinishes() {
        pressBack()
        answerPage("false")
        assertEquals(1, closeRequests().size)
        assertFalse(activity.isFinishing)
        var response: JSONObject? = null
        bridge.handleHostRequest(
            JSONObject().put("id", "close").put("operation", "window.closeApproved")
                .put("arguments", JSONObject().put("closeToken", 1)).toString(),
            { response = JSONObject(it) },
            { error("Unexpected binary reply") },
        )
        assertNull("Close approval waits for its posted UI fence", response)
        ShadowLooper.idleMainLooper()
        assertTrue(checkNotNull(response).getBoolean("ok"))
        assertEquals(1L, checkNotNull(response).getJSONObject("result").getLong("closeToken"))
        assertTrue(checkNotNull(response).getJSONObject("result").getBoolean("closing"))
        assertTrue(activity.isFinishing)
    }

    @Test fun nullPageAnswerStillNegotiates() {
        pressBack()
        answerPage("null")
        assertEquals(1, closeRequests().size)
        assertFalse(activity.isFinishing)
    }

    @Test fun failedWebViewEvaluationStillNegotiates() {
        val failed = object : WebView(activity) {
            override fun evaluateJavascript(script: String, resultCallback: ValueCallback<String>?) {
                throw IllegalStateException("Renderer unavailable")
            }
        }
        ReflectionHelpers.setField(activity, "webView", failed)
        pressBack()
        assertEquals(1, closeRequests().size)
        assertFalse(activity.isFinishing)
        failed.destroy()
    }

    @Test fun recoveringPageWithoutReadinessCanLeave() {
        ReflectionHelpers.setField(activity, "pageReadyForNotes", false)
        ReflectionHelpers.setField(activity, "rendererRecoveryInProgress", true)
        pressBack()
        assertTrue(activity.isFinishing)
        assertTrue(closeRequests().isEmpty())
    }

    @Test fun absentReplyChannelCanLeave() {
        ReflectionHelpers.setField(activity, "hostReplyProxy", null)
        pressBack()
        answerPage("false")
        assertTrue(activity.isFinishing)
    }

    @Test fun oldRendererReplyCannotCloseReplacement() {
        pressBack()
        val answer = checkNotNull(shadowOf(view).lastEvaluatedJavascriptCallback)
        val replacement = WebView(activity)
        ReflectionHelpers.setField(activity, "webView", replacement)
        answer.onReceiveValue("false")
        ShadowLooper.idleMainLooper()
        assertTrue(closeRequests().isEmpty())
        assertFalse(activity.isFinishing)
        replacement.destroy()
    }

    @Test fun destroyedActivityIgnoresLateReplyAndBackState() {
        pressBack()
        val answer = checkNotNull(shadowOf(view).lastEvaluatedJavascriptCallback)
        controller.pause().stop().destroy()
        destroyed = true
        events.clear()
        answer.onReceiveValue("false")
        activity.publishBackState(true)
        assertFalse(activity.approveClose(bridge, view, stillApproved = { true }, commitFinish = { true }))
        ShadowLooper.idleMainLooper()
        assertTrue(activity.isDestroyed)
        assertFalse(activity.isFinishing)
        assertTrue(closeRequests().isEmpty())
    }

    @Test fun cleanRootReleasesSystemBackAndInternalStateRegistersAgain() {
        val pageCallback = checkNotNull(topCallback())
        activity.publishBackState(false)
        assertNotSame(pageCallback, topCallback())
        activity.publishBackState(true)
        assertSame(pageCallback, topCallback())
        pressBack()
        answerPage("true")
        assertFalse(activity.isFinishing)
    }

    @Test fun lockedCaptureRoutesPageBackWithoutUnlocking() {
        ReflectionHelpers.setField(activity, "lockScreenNotesActive", true)
        pressBack()
        answerPage("true")
        assertFalse(activity.isFinishing)
        assertTrue(closeRequests().isEmpty())
        assertTrue(ReflectionHelpers.getField(activity, "lockScreenNotesActive"))
    }

    @Test fun drawExclusionFollowsCanvasBoundsAndClosingRestoresTheSystemEdge() {
        var exclusions = emptyList<android.graphics.Rect>()
        view = object : WebView(activity) {
            override fun setSystemGestureExclusionRects(rects: List<android.graphics.Rect>) { exclusions = rects }
        }
        ReflectionHelpers.setField(activity, "webView", view)
        view.left = 0; view.top = 0; view.right = 780; view.bottom = 1500
        assertEquals("the WebView has a physical width", 780, view.width)
        assertEquals("the WebView has a physical height", 1500, view.height)
        assertFalse("ordinary editor", activity.lockedNoteMode)
        assertFalse("unlocked activity", ReflectionHelpers.getField(activity, "lockScreenNotesActive"))
        activity.publishGestureExclusion(JSONObject().put("width", 390).put("rect", JSONObject()
            .put("left", -12).put("top", 100).put("right", 410).put("bottom", 600)))
        assertEquals(listOf(android.graphics.Rect(0, 200, 780, 1200)), exclusions)
        activity.publishGestureExclusion(JSONObject().put("width", 390))
        assertTrue(exclusions.isEmpty())
        val callback = topCallback()
        activity.publishBackState(false)
        assertNotSame(callback, topCallback())
    }

    class NonRootBackActivity : MainActivity() {
        override fun moveTaskToBack(nonRoot: Boolean): Boolean = false
    }

    @Test fun hostRefusedCloseOffersImmediateNativeLeaveAndFallsBackToFinishWhenMoveTaskToBackFails() {
        val digest = java.security.MessageDigest.getInstance("SHA-256").digest(byteArrayOf())
            .joinToString("") { "%02x".format(it) }
        val documents: RapierDocuments = ReflectionHelpers.getField(activity, "documents")
        documents.beginTransfer(
            JSONObject().put("purpose", "export").put("requestId", "stuck-save")
                .put("name", "note.md").put("mime", "text/markdown").put("documentAuthority", "doc-1")
                .put("documentGeneration", 1).put("documentRevision", 1)
                .put("payloadLength", 0).put("payloadDigest", digest),
        )
        try {
            pressBack()
            answerPage("false")
            assertEquals(1, closeRequests().size)
            var closeReply: JSONObject? = null
            bridge.handleHostRequest(
                JSONObject().put("id", "close-refused").put("operation", "window.closeApproved")
                    .put("arguments", JSONObject().put("closeToken", 1)).toString(),
                { closeReply = JSONObject(it) },
                { error("Unexpected binary reply") },
            )
            ShadowLooper.idleMainLooper()
            assertTrue(checkNotNull(closeReply).getJSONObject("result").getBoolean("cancelled"))
            pressBack()
            val choice = checkNotNull(nativeBackChoice())
            choice.getButton(DialogInterface.BUTTON_POSITIVE).performClick()
            ShadowLooper.idleMainLooper()
            assertNull(nativeBackChoice())
        } finally {
            documents.cancelTransfer("stuck-save")
        }

        val nonRootController = Robolectric.buildActivity(NonRootBackActivity::class.java).create().start().resume().visible()
        val nonRoot = nonRootController.get()
        try {
            val nonRootView = WebView(nonRoot)
            ReflectionHelpers.setField(nonRoot, "webView", nonRootView)
            ReflectionHelpers.getField<android.widget.FrameLayout>(nonRoot, "rootView").addView(nonRootView)
            ReflectionHelpers.setField(nonRoot, "pageReadyForNotes", true)
            val nonRootDispatcher = checkNotNull(ReflectionHelpers.getField<Any?>(nonRoot.onBackInvokedDispatcher, "mActualDispatcher"))
            val cb: OnBackInvokedCallback = checkNotNull(ReflectionHelpers.callInstanceMethod(nonRootDispatcher, "getTopCallback"))
            cb.onBackInvoked()
            ShadowLooper.idleMainLooper()
            val attempt = checkNotNull(ReflectionHelpers.getField<Any?>(nonRoot, "backAttempt"))
            ReflectionHelpers.setField(attempt, "startedAt", SystemClock.elapsedRealtime() - 5_001L)
            cb.onBackInvoked()
            ShadowLooper.idleMainLooper()
            val dialog: AlertDialog = checkNotNull(ReflectionHelpers.getField(nonRoot, "backWaitDialog"))
            dialog.getButton(DialogInterface.BUTTON_NEGATIVE).performClick()
            ShadowLooper.idleMainLooper()
            assertTrue(nonRoot.isFinishing)
        } finally {
            nonRootController.pause().stop().destroy()
        }
    }
}
