package app.rapier

import android.app.Application
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.webkit.WebView
import android.window.OnBackInvokedCallback
import androidx.webkit.JavaScriptExecutionException
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewOutcomeReceiver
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
import org.robolectric.shadows.ShadowKeyguardManager
import org.robolectric.shadows.ShadowLooper
import org.robolectric.util.ReflectionHelpers

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
@LooperMode(LooperMode.Mode.PAUSED)
class LockCaptureTest {
    private lateinit var controller: ActivityController<MainActivity>
    private lateinit var activity: MainActivity
    private lateinit var view: WebView

    @Before fun open() {
        ShadowApplication.setEnableOnBackInvokedCallback(true)
        controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume().visible()
        activity = controller.get()
        view = WebView(activity)
        ReflectionHelpers.setField(activity, "webView", view)
        ReflectionHelpers.setField(activity, "pageReadyForNotes", true)
        ReflectionHelpers.setField(activity, "hostReplyProxy", object : JavaScriptReplyProxy() {
            override fun postMessage(message: String) {}
            override fun postMessage(arrayBuffer: ByteArray) {}
            override fun executeJavaScript(script: String, receiver: WebViewOutcomeReceiver<String, JavaScriptExecutionException>?) {}
        })
        ReflectionHelpers.setField(activity, "bridge", RapierBridge(activity, view,
            ReflectionHelpers.getField(activity, "documents"), ReflectionHelpers.getField(activity, "billing")))
    }

    @After fun close() { if (!activity.isDestroyed) controller.pause().stop().destroy() }

    private fun keyguard() = shadowOf(activity.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager)
    private fun capturing(preparing: Boolean) {
        ReflectionHelpers.setField(activity, "lockScreenNotesActive", true)
        ReflectionHelpers.setField(activity, "captureToken", "t")
        ReflectionHelpers.setField(activity, "capturePreparing", preparing)
    }
    private fun field(name: String): Any? = ReflectionHelpers.getField(activity, name)

    @Test fun anUnlockedNotesShortcutLeavesTheLockScreenCapture() {
        capturing(preparing = false)
        controller.newIntent(Intent(Intent.ACTION_CREATE_NOTE)); ShadowLooper.idleMainLooper()
        assertEquals(false, field("lockScreenNotesActive"))
        assertNull(field("captureToken"))
    }

    @Test fun anUnlockedLauncherOpenEndsThePagesCapture() {
        capturing(preparing = false)
        controller.newIntent(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)); ShadowLooper.idleMainLooper()
        assertEquals(false, field("lockScreenNotesActive"))
        assertEquals("window.rapierNotesUnlocked && window.rapierNotesUnlocked(\"t\");", shadowOf(view).lastEvaluatedJavascript)
    }

    @Test fun aCancelledUnlockAfterAFailedCaptureKeepsTheSession() {
        keyguard().setKeyguardLocked(true); keyguard().setIsDeviceLocked(true)
        capturing(preparing = true)
        activity.captureReady("t", false); ShadowLooper.idleMainLooper()
        ReflectionHelpers.getStaticField<KeyguardManager.KeyguardDismissCallback>(ShadowKeyguardManager::class.java, "callback")
            .onDismissCancelled()
        ShadowLooper.idleMainLooper()
        assertFalse(activity.isFinishing)
        assertTrue(shadowOf(activity).isTaskMovedToBack)
        assertSame(view, field("webView"))
    }

    @Test fun backWhileACaptureIsConcealedLeavesForTheLockScreen() {
        keyguard().setKeyguardLocked(true); keyguard().setIsDeviceLocked(true)
        capturing(preparing = true)
        ReflectionHelpers.callInstanceMethod<Unit>(activity, "updateBackCallback")
        val dispatcher = checkNotNull(ReflectionHelpers.getField<Any?>(activity.onBackInvokedDispatcher, "mActualDispatcher"))
        checkNotNull(ReflectionHelpers.callInstanceMethod<OnBackInvokedCallback?>(dispatcher, "getTopCallback")).onBackInvoked()
        ShadowLooper.idleMainLooper()
        assertNull(shadowOf(view).lastEvaluatedJavascript)
        assertTrue(shadowOf(activity).isTaskMovedToBack)
        assertFalse(activity.isFinishing)
    }

    @Test fun aFinishedPrintsFallbackCannotEndTheNextPrint() {
        ReflectionHelpers.getField<android.widget.FrameLayout>(activity, "rootView").addView(view)
        ReflectionHelpers.setField(activity, "nativePrintActive", true)
        controller.pause().resume()
        ReflectionHelpers.callInstanceMethod<Unit>(activity, "finishNativePrint")
        ReflectionHelpers.setField(activity, "nativePrintActive", true)
        shadowOf(android.os.Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(1500))
        assertEquals(true, field("nativePrintActive"))
    }

    private fun overLock() = shadowOf(activity).showWhenLocked

    @Test fun anOrdinaryLaunchWhileLockedNeverShowsOverTheLock() {
        keyguard().setKeyguardLocked(true); keyguard().setIsDeviceLocked(true)
        for (intent in listOf(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), Intent("app.rapier.action.NEW_NOTE"),
                Intent("app.rapier.action.NEW_DRAWING"), Intent(RapierNotesWidget.ACTION_OPEN).putExtra("file", "note"),
                Intent(RapierReminders.ACTION_OPEN_REMINDER), Intent(Intent.ACTION_VIEW))) {
            controller.newIntent(intent); ShadowLooper.idleMainLooper()
            assertFalse(intent.action, overLock())
            assertEquals(intent.action, false, field("lockScreenNotesActive"))
        }
    }

    @Test fun aLockLaunchOverAnOpenDocumentHidesThePageBeforeItShows() {
        keyguard().setKeyguardLocked(true); keyguard().setIsDeviceLocked(true)
        view.visibility = android.view.View.VISIBLE
        controller.newIntent(Intent(RapierLaunchActivity.ACTION_LOCK_NOTE)); ShadowLooper.idleMainLooper()
        assertTrue(overLock())
        assertEquals(android.view.View.INVISIBLE, view.visibility)
        assertEquals(true, field("capturePreparing"))
        activity.captureReady(field("captureToken") as String, false); ShadowLooper.idleMainLooper()
        assertFalse(overLock())
        assertEquals(android.view.View.INVISIBLE, view.visibility)
    }

    @Test fun aLockLaunchAfterTheUnlockOpensNothingOverTheLock() {
        keyguard().setKeyguardLocked(false); keyguard().setIsDeviceLocked(false)
        controller.newIntent(Intent(RapierLaunchActivity.ACTION_LOCK_NOTE)); ShadowLooper.idleMainLooper()
        assertFalse(overLock())
        assertEquals(false, field("lockScreenNotesActive"))
    }

    @Test fun anOrdinaryLaunchDuringALockedCaptureHidesThePageForTheUnlock() {
        keyguard().setKeyguardLocked(true); keyguard().setIsDeviceLocked(true)
        capturing(preparing = false)
        controller.newIntent(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)); ShadowLooper.idleMainLooper()
        assertFalse(overLock())
        assertEquals(android.view.View.INVISIBLE, view.visibility)
        assertEquals(true, field("lockScreenNotesActive"))
    }

    @Test fun aColdLockLaunchStartsConcealed() {
        keyguard().setKeyguardLocked(true); keyguard().setIsDeviceLocked(true)
        val cold = Robolectric.buildActivity(MainActivity::class.java, Intent(RapierLaunchActivity.ACTION_LOCK_NOTE)).create()
        try {
            ShadowLooper.idleMainLooper()
            assertTrue(shadowOf(cold.get()).showWhenLocked)
            assertEquals(true, ReflectionHelpers.getField(cold.get(), "capturePreparing"))
            assertNotNull(ReflectionHelpers.getField(cold.get(), "captureToken"))
        } finally { cold.destroy() }
    }

    @Test fun theLauncherDoorSendsTheCaptureOnlyWhileLocked() {
        val app = org.robolectric.RuntimeEnvironment.getApplication()
        for (locked in listOf(true, false)) {
            keyguard().setKeyguardLocked(locked)
            Robolectric.buildActivity(RapierLaunchActivity::class.java).create().destroy()
            val sent = checkNotNull(shadowOf(app).nextStartedActivity)
            assertEquals(if (locked) RapierLaunchActivity.ACTION_LOCK_NOTE else Intent.ACTION_MAIN, sent.action)
        }
    }
}
