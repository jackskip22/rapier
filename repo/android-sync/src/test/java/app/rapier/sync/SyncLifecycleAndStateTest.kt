package app.rapier.sync

import android.app.Application
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowAlertDialog

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = Application::class)
class SyncLifecycleAndStateTest {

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

    @Test
    fun syncActivityDismissesOpenDialogOnDestroyDuringRotation() {
        val controller = Robolectric.buildActivity(SyncActivity::class.java).setup()
        val activity = controller.get()
        val root = activity.findViewById<View>(android.R.id.content)
        val logRow = allViews(root).filterIsInstance<TextView>().single { it.text?.toString() == "Transfers and audit log" }
        logRow.performClick()

        val dialog = checkNotNull(ShadowAlertDialog.getLatestAlertDialog())
        assertTrue(dialog.isShowing)

        controller.pause().stop().destroy()
        assertFalse("SyncActivity must dismiss open AlertDialog on teardown", dialog.isShowing)
    }

    @Test
    fun providerSetupRestoresNonSecretFieldsAndReplaceModeAcrossProcessDeathWithoutPersistingSecretsAndDismissesDialogs() {
        val main = SetupProFixture().apply { granted = true }
        val base = main.app.noBackupFilesDir
        val places = PlainDestinations(File(base, "plain"), Durable.JVM)
        val acct = "d".repeat(32)
        val r2Id = places.approve("r2", "$acct eu vault-bucket", "Vault Notes", true, true, "c".repeat(32))
        val r2Place = places.resolve(r2Id)
        val slots = HashMap<String, MemorySlot>()
        fun slot(name: String) = slots.getOrPut(name) { MemorySlot() }
        PlainPlaces.sealKey(
            r2Place,
            mapOf("accessKeyId" to "OLD_AKIA_SECRET", "secretAccessKey" to "OLD_R2_SECRET"),
            slot(PlainPlaces.secretName(r2Id)),
            alreadyApproved = false,
        )

        val controllerA = Robolectric.buildActivity(FixtureProviderSetupActivity::class.java).setup()
        val activityA = controllerA.get()
        val screenA = setupScreen(activityA)
        screenA.plainSlots = ::slot
        screenA.refresh()
        finishSetupWork(screenA)

        buttons(chosen(screenA)).single { it.text.toString() == "Replace storage settings" }.performClick()
        finishSetupWork(screenA)
        val editsA = edits(form(screenA))
        editsA.single { it.hint.toString() == "Access key ID" }.setText("TYPED_KEY_ID_SECRET")
        editsA.single { it.hint.toString() == "Secret access key" }.setText("TYPED_SECRET_VALUE")

        buttons(chosen(screenA)).single { it.text.toString().startsWith("${PlainPlaces.label("r2")} · ") }.performClick()
        val forgetDialog = checkNotNull(ShadowAlertDialog.getLatestAlertDialog())
        assertTrue(forgetDialog.isShowing)

        val savedState = Bundle()
        controllerA.pause().stop().saveInstanceState(savedState).destroy()
        assertFalse("ProviderSetupActivity teardown must dismiss active AlertDialog", forgetDialog.isShowing)

        for (key in savedState.keySet()) {
            val serialized = savedState.get(key)?.toString().orEmpty()
            assertFalse("Saved state must never carry accessKeyId", serialized.contains("TYPED_KEY_ID_SECRET"))
            assertFalse("Saved state must never carry secretAccessKey", serialized.contains("TYPED_SECRET_VALUE"))
            assertFalse("Saved state must never carry sealed key", serialized.contains("OLD_AKIA_SECRET"))
            assertFalse("Saved state must never carry sealed secret", serialized.contains("OLD_R2_SECRET"))
        }

        val controllerB = Robolectric.buildActivity(FixtureProviderSetupActivity::class.java).create(savedState).start().resume()
        val activityB = controllerB.get()
        val screenB = setupScreen(activityB)
        try {
            screenB.plainSlots = ::slot
            screenB.refresh()
            finishSetupWork(screenB)

            val editsB = edits(form(screenB))
            val folderB = editsB.single { it.hint.toString() == "Folder name" }
            val accountB = editsB.single { it.hint.toString() == "Cloudflare account ID" }
            val bucketB = editsB.single { it.hint.toString() == "R2 bucket" }
            val jurisdictionB = editsB.single { it.hint.toString() == "Jurisdiction" }
            val accessKeyB = editsB.single { it.hint.toString() == "Access key ID" }
            val secretKeyB = editsB.single { it.hint.toString() == "Secret access key" }

            assertEquals("Vault Notes", folderB.text.toString())
            assertEquals(acct, accountB.text.toString())
            assertEquals("vault-bucket", bucketB.text.toString())
            assertEquals("eu", jurisdictionB.text.toString())
            assertFalse(folderB.isEnabled)
            assertFalse(accountB.isEnabled)
            assertFalse(bucketB.isEnabled)
            assertFalse(jurisdictionB.isEnabled)
            assertEquals("", accessKeyB.text.toString())
            assertEquals("", secretKeyB.text.toString())
            assertNotNull(buttons(form(screenB)).singleOrNull { it.text.toString() == "Save storage settings" })
            assertTrue(screenB.consumesBack())
        } finally {
            controllerB.pause().stop().destroy()
        }
    }
}
