package app.rapier

import android.app.Application
import android.content.ComponentName
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.webkit.WebView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import org.robolectric.shadows.ShadowLooper
import org.robolectric.util.ReflectionHelpers
import org.robolectric.util.ReflectionHelpers.ClassParameter

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
@LooperMode(LooperMode.Mode.PAUSED)
class TextZoomTest {
    @Test fun largePhoneFontLeavesThePageAtItsOwnSize() {
        RuntimeEnvironment.setFontScale(2f)
        val controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume().visible()
        try {
            val activity = controller.get()
            ShadowLooper.idleMainLooper()
            ReflectionHelpers.callInstanceMethod<Unit>(activity, "initializeWebView",
                ClassParameter.from(Boolean::class.javaPrimitiveType, false))
            ShadowLooper.idleMainLooper()
            val view = ReflectionHelpers.getField<WebView>(activity, "webView")
            assertEquals("the page starts at its own size under a 200% phone font", 100, view.settings.textZoom)
            view.settings.textZoom = 150
            activity.onConfigurationChanged(Configuration(activity.resources.configuration).apply { fontScale = 1.6f })
            ShadowLooper.idleMainLooper()
            assertEquals("a font size change puts it back", 100, view.settings.textZoom)
        } finally {
            controller.pause().stop().destroy()
        }
    }

    @Test fun hardwareKeyboardNavigationChangeKeepsMainActivityAlive() {
        val app = RuntimeEnvironment.getApplication()
        val info = app.packageManager.getActivityInfo(ComponentName(app, MainActivity::class.java), 0)
        assertTrue(info.configChanges and ActivityInfo.CONFIG_KEYBOARD != 0)
        assertTrue(info.configChanges and ActivityInfo.CONFIG_KEYBOARD_HIDDEN != 0)
        assertTrue("Manifest must handle navigation changes from hardware keyboards", info.configChanges and ActivityInfo.CONFIG_NAVIGATION != 0)

        val controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume().visible()
        try {
            val activity = controller.get()
            val next = Configuration(activity.resources.configuration).apply {
                navigation = if (navigation == Configuration.NAVIGATION_DPAD) Configuration.NAVIGATION_NONAV else Configuration.NAVIGATION_DPAD
            }
            controller.configurationChange(next)
            ShadowLooper.idleMainLooper()
            assertSame("Connecting a hardware keyboard must not recreate MainActivity", activity, controller.get())
            assertFalse(activity.isDestroyed)
        } finally {
            controller.pause().stop().destroy()
        }
    }
}
