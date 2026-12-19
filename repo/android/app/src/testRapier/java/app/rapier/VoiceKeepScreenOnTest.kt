package app.rapier

import android.app.Application
import android.view.WindowManager
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import android.os.Looper

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class VoiceKeepScreenOnTest {
    @Test fun voiceCapturingHoldsAndReleasesKeepScreenOnEvenFromWorkerThread() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume()
        val activity = controller.get()
        val flag = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON

        assertEquals(0, activity.window.attributes.flags and flag)

        activity.voiceCapturing(true)
        assertEquals(flag, activity.window.attributes.flags and flag)

        val worker = Executors.newSingleThreadExecutor()
        try {
            worker.submit { activity.voiceCapturing(false) }.get(5, TimeUnit.SECONDS)
            shadowOf(Looper.getMainLooper()).idle()
            assertEquals(0, activity.window.attributes.flags and flag)
        } finally {
            worker.shutdownNow()
        }

        activity.voiceCapturing(true)
        assertEquals(flag, activity.window.attributes.flags and flag)
        controller.pause().stop().destroy()
        assertEquals(0, activity.window.attributes.flags and flag)
    }
}
