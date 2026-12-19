package app.rapier

import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import android.os.Handler
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.SpeechRecognizer
import java.util.concurrent.Executor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowLooper
import org.robolectric.shadows.ShadowSpeechRecognizer
import org.robolectric.util.ReflectionHelpers

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class ForegroundAndSpeechLifecycleTest {

    @Implements(SpeechRecognizer::class)
    class ImmediateSupportSpeechRecognizer : ShadowSpeechRecognizer() {
        @Implementation
        protected fun checkRecognitionSupport(
            recognizerIntent: Intent,
            executor: Executor,
            supportListener: RecognitionSupportCallback,
        ) {
            val support = RecognitionSupport.Builder()
                .setInstalledOnDeviceLanguages(arrayListOf("en-US"))
                .build()
            executor.execute { supportListener.onSupportResult(support) }
        }
    }

    @Test
    fun voiceCaptureServiceSetsOnlyAlertOnceIgnoresLateStateAfterEndAndHandlesTimeout() {
        val app = RuntimeEnvironment.getApplication()
        val startIntent = Intent(app, VoiceCaptureService::class.java).setAction(VoiceCaptureService.ACTION_START)
        val controller = Robolectric.buildService(VoiceCaptureService::class.java, startIntent).create()
        val service = controller.get()
        var hubAction: String? = null
        VoiceCaptureHub.listener = { hubAction = it }
        try {
            service.onStartCommand(startIntent, 0, 1)
            val initial = checkNotNull(shadowOf(service).lastForegroundNotification)
            assertTrue(
                "Voice capture foreground notification must set FLAG_ONLY_ALERT_ONCE",
                initial.flags and Notification.FLAG_ONLY_ALERT_ONCE != 0,
            )

            val stateIntent = Intent(app, VoiceCaptureService::class.java)
                .setAction(VoiceCaptureService.ACTION_STATE)
                .putExtra(VoiceCaptureService.EXTRA_WORDS, "hello world")
            service.onStartCommand(stateIntent, 0, 2)
            val manager = app.getSystemService(NotificationManager::class.java)
            val updated = shadowOf(manager).getNotification(4107)
            assertNotNull(updated)
            assertEquals("hello world", updated.extras.getCharSequence(Notification.EXTRA_TEXT)?.toString())

            service.onTimeout(2, 0)
            ShadowLooper.idleMainLooper()
            assertEquals("stop", hubAction)
            assertTrue(shadowOf(service).isStoppedBySelf)

            manager.cancelAll()
            service.onStartCommand(stateIntent, 0, 3)
            assertNull("Stale ACTION_STATE after stop must not repost notification", shadowOf(manager).getNotification(4107))
        } finally {
            VoiceCaptureHub.listener = null
            controller.destroy()
        }
    }

    @Test
    @Config(sdk = [34], application = Application::class, shadows = [ImmediateSupportSpeechRecognizer::class])
    fun speechEngineCheckRemovesDelayedTimeoutCallbackFromMainLooperOnCompletion() {
        ShadowSpeechRecognizer.setIsOnDeviceRecognitionAvailable(true)
        val app = RuntimeEnvironment.getApplication()
        val engine = AndroidSpeechEngine(app)
        val mainHandler = ReflectionHelpers.getField<Handler>(engine, "main")
        var answered: Words? = null

        engine.check("en-US") { answered = it }
        ShadowLooper.idleMainLooper()

        assertEquals(Words.LIVE, answered)
        assertFalse(
            "Completed speech support check must remove its 4000ms timeout Runnable from the main Looper",
            mainHandler.hasMessages(0),
        )
    }
}
