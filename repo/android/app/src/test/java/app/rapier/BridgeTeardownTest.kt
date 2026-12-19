package app.rapier

import android.app.Application
import android.webkit.WebView
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.util.ReflectionHelpers
import java.io.File
import java.util.concurrent.ExecutorService
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class BridgeTeardownTest {
    @Test fun teardownWithoutSyncKeepsStaging() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).create()
        val activity = controller.get()
        val left = File(activity.noBackupFilesDir, "sync-staging/left.part").apply { parentFile!!.mkdirs(); writeText("staged") }
        val bridge = RapierBridge(activity, WebView(activity), ReflectionHelpers.getField(activity, "documents"), ReflectionHelpers.getField(activity, "billing"))
        bridge.destroy()
        assertTrue(ReflectionHelpers.getField<ExecutorService>(bridge, "syncIo").awaitTermination(5, TimeUnit.SECONDS))
        assertTrue("staging was cleared at teardown", left.isFile)
        controller.destroy()
    }
}
