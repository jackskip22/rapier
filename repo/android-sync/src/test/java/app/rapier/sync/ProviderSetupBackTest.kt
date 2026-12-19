package app.rapier.sync

import android.app.Application
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.window.OnBackInvokedCallback
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.util.ReflectionHelpers

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = Application::class)
class ProviderSetupBackTest {

    private class MemorySlot : CredentialSlot {
        override val monitor = Any()
        private var data: ByteArray? = null
        override fun read(): ByteArray? = synchronized(monitor) { data?.clone() }
        override fun write(bytes: ByteArray) = synchronized(monitor) { data = bytes.clone() }
        override fun remove() = synchronized(monitor) { data = null }
    }

    private fun allViews(view: View): List<View> =
        listOf(view) + if (view is ViewGroup) (0 until view.childCount).flatMap { allViews(view.getChildAt(it)) } else emptyList()

    private fun form(screen: PlainSetupScreen): LinearLayout =
        PlainSetupScreen::class.java.getDeclaredField("form").apply { isAccessible = true }.get(screen) as LinearLayout

    private fun chosen(screen: PlainSetupScreen): LinearLayout =
        PlainSetupScreen::class.java.getDeclaredField("chosen").apply { isAccessible = true }.get(screen) as LinearLayout

    private fun buttons(root: View): List<Button> = allViews(root).filterIsInstance<Button>()

    private fun edits(root: View): List<EditText> = allViews(root).filterIsInstance<EditText>()

    private fun topBackCallback(activity: ProviderSetupActivity): OnBackInvokedCallback? {
        val actual = ReflectionHelpers.getField<Any?>(activity.onBackInvokedDispatcher, "mActualDispatcher") ?: return null
        return ReflectionHelpers.callInstanceMethod(actual, "getTopCallback")
    }

    @Test
    fun systemBackAndPredictiveBackStepFromSubformsToServiceListBeforeFinishing() {
        val main = SetupProFixture().apply { granted = true }
        val base = main.app.noBackupFilesDir
        val places = PlainDestinations(File(base, "plain"), Durable.JVM)
        val davId = places.approve("webdav", "https://dav.example.org/files/", "Notes", true, true, "a".repeat(32))
        val davPlace = places.resolve(davId)
        val slots = HashMap<String, MemorySlot>()
        fun slot(name: String) = slots.getOrPut(name) { MemorySlot() }
        PlainPlaces.sealKey(
            davPlace,
            mapOf("username" to "alex", "password" to "secret-pw"),
            slot(PlainPlaces.secretName(davId)),
            alreadyApproved = false,
        )

        val controller = Robolectric.buildActivity(FixtureProviderSetupActivity::class.java).setup()
        val activity = controller.get()
        val screen = setupScreen(activity)
        try {
            screen.plainSlots = ::slot
            screen.refresh()
            finishSetupWork(screen)

            assertFalse(screen.consumesBack())

            buttons(form(screen)).single { it.text.toString() == PlainPlaces.label("webdav") }.performClick()
            finishSetupWork(screen)
            assertTrue(screen.consumesBack())
            assertTrue(edits(form(screen)).any { it.hint.toString() == "App password" })

            val callback = checkNotNull(topBackCallback(activity)) {
                "ProviderSetupActivity must register OnBackInvokedCallback while a service subform is open"
            }
            callback.onBackInvoked()
            assertFalse("Stepping back from WebDAV form must not finish ProviderSetupActivity", activity.isFinishing)
            assertFalse(screen.consumesBack())
            assertTrue(buttons(form(screen)).any { it.text.toString() == "Join from link" })

            buttons(chosen(screen)).single { it.text.toString() == "Replace storage settings" }.performClick()
            finishSetupWork(screen)
            assertTrue(screen.consumesBack())
            assertTrue(buttons(form(screen)).any { it.text.toString() == "Save storage settings" })

            @Suppress("DEPRECATION")
            activity.onBackPressed()
            assertFalse("Legacy onBackPressed on Replace subform must return to list instead of finishing", activity.isFinishing)
            assertFalse(screen.consumesBack())
            assertNull(
                PlainSetupScreen::class.java.getDeclaredField("replacingDestinationId").apply { isAccessible = true }.get(screen),
            )

            @Suppress("DEPRECATION")
            activity.onBackPressed()
            assertTrue("Back on root service list must finish ProviderSetupActivity", activity.isFinishing)
        } finally {
            controller.pause().stop().destroy()
        }
    }
}
