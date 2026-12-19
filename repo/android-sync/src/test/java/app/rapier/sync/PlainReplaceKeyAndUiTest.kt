package app.rapier.sync

import android.app.AlertDialog
import android.app.Application
import android.content.ClipboardManager
import android.content.Context
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import java.io.File
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowAlertDialog

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = Application::class)
class PlainReplaceKeyAndUiTest {
    private val root = Files.createTempDirectory("rapier-replace-key-test-").toFile()

    @After fun cleanup() { root.deleteRecursively() }

    private class MemorySlot : CredentialSlot {
        override val monitor = Any()
        private var data: ByteArray? = null
        override fun read(): ByteArray? = synchronized(monitor) { data?.clone() }
        override fun write(bytes: ByteArray) = synchronized(monitor) { data = bytes.clone() }
        override fun remove() = synchronized(monitor) { data = null }
    }

    private class FakeMarkerStore(var marker: String?) : PlainStore {
        var connected = 0
        override fun connect() { connected++ }
        override fun list(area: String) = emptyList<PlainFile>()
        override fun get(area: String, name: String): PlainRead? =
            if (area == "notes" && name == SyncProtocol.PLAIN_MARKER && marker != null)
                PlainRead((marker + "\n").toByteArray(Charsets.UTF_8), "m1")
            else null
        override fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit) = "w1"
        override fun remove(area: String, name: String, ifRev: String, beforeWrite: () -> Unit) = true
    }

    @Test fun keyCoordinatesOmitsSecretsAndReplaceKeyChecksMarkerAccountAndCredentials() {
        val destinations = PlainDestinations(File(root, "places"))
        val marker = "a".repeat(32)
        val davAccount = "https://dav.example.org/files/"
        val davId = destinations.approve("webdav", davAccount, "Notes", true, true, marker)
        val davPlace = destinations.resolve(davId)
        val davSlot = MemorySlot()
        val initialDav = mapOf("username" to "alex", "password" to "old-secret-pw")
        PlainPlaces.sealKey(davPlace, initialDav, davSlot, alreadyApproved = false)

        val davCoords = PlainPlaces.keyCoordinates(davPlace, davSlot)
        assertEquals(mapOf("endpoint" to davAccount, "username" to "alex"), davCoords)
        assertFalse(davCoords.containsKey("password"))

        val store = FakeMarkerStore(marker)
        val blankErr = assertThrows(Refusal::class.java) {
            PlainPlaces.replaceKey(destinations, davId, davAccount, mapOf("username" to "alex", "password" to ""), store, davSlot)
        }
        assertEquals("AUTH", blankErr.code)
        assertEquals(0, store.connected)
        assertEquals(
            PlainPlaces.webDavCredential(PlainPlaces.keyRecord(davPlace, initialDav), davPlace).header(),
            PlainPlaces.webDavCredential(davSlot.read(), davPlace).header(),
        )

        val wrongMarkerStore = FakeMarkerStore("f".repeat(32))
        val markerErr = assertThrows(Refusal::class.java) {
            PlainPlaces.replaceKey(destinations, davId, davAccount, mapOf("username" to "alex", "password" to "new-secret-pw"), wrongMarkerStore, davSlot)
        }
        assertEquals("AUTHORITY", markerErr.code)
        assertEquals(0, wrongMarkerStore.connected)
        assertEquals(
            PlainPlaces.webDavCredential(PlainPlaces.keyRecord(davPlace, initialDav), davPlace).header(),
            PlainPlaces.webDavCredential(davSlot.read(), davPlace).header(),
        )

        val acctErr = assertThrows(Refusal::class.java) {
            PlainPlaces.replaceKey(destinations, davId, "https://other.example.org/files/", mapOf("username" to "alex", "password" to "new-secret-pw"), store, davSlot)
        }
        assertEquals("AUTHORITY", acctErr.code)

        val rotatedDav = mapOf("username" to "alex2", "password" to "new-secret-pw")
        val replaced = PlainPlaces.replaceKey(destinations, davId, davAccount, rotatedDav, store, davSlot)
        assertEquals(davId, replaced.id)
        assertEquals(marker, replaced.marker)
        assertEquals(1, store.connected)
        assertEquals(
            PlainPlaces.webDavCredential(PlainPlaces.keyRecord(davPlace, rotatedDav), davPlace).header(),
            PlainPlaces.webDavCredential(davSlot.read(), davPlace).header(),
        )
        assertEquals("alex2", PlainPlaces.keyCoordinates(davPlace, davSlot)["username"])

        val acct = "b".repeat(32)
        val r2Account = "$acct eu eu-bucket"
        val r2Id = destinations.approve("r2", r2Account, "Archive", true, true, marker)
        val r2Place = destinations.resolve(r2Id)
        val r2Slot = MemorySlot()
        PlainPlaces.sealKey(r2Place, mapOf("accessKeyId" to "OLDKEY123", "secretAccessKey" to "old-r2-secret"), r2Slot, alreadyApproved = false)
        val r2Coords = PlainPlaces.keyCoordinates(r2Place, r2Slot)
        assertEquals(mapOf("accountId" to acct, "jurisdiction" to "eu", "bucket" to "eu-bucket"), r2Coords)
        assertFalse(r2Coords.containsKey("accessKeyId"))
        assertFalse(r2Coords.containsKey("secretAccessKey"))

        val blankS3 = assertThrows(Refusal::class.java) {
            PlainPlaces.replaceKey(destinations, r2Id, r2Account, mapOf("accessKeyId" to "NEWKEY456", "secretAccessKey" to ""), store, r2Slot)
        }
        assertEquals("AUTH", blankS3.code)

        PlainPlaces.replaceKey(destinations, r2Id, r2Account, mapOf("accessKeyId" to "NEWKEY456", "secretAccessKey" to "new-r2-secret"), store, r2Slot)
        assertEquals("NEWKEY456", PlainPlaces.s3Key(r2Slot.read(), r2Place).accessKeyId)

        val dbxId = destinations.approve("dropbox", "custody-1", "Notes", true, true, marker)
        val capErr = assertThrows(Refusal::class.java) {
            PlainPlaces.replaceKey(destinations, dbxId, "custody-1", emptyMap(), store, MemorySlot())
        }
        assertEquals("CAPABILITY", capErr.code)
    }

    @Test fun setupScreenShowsJoinQrCopiesNonSecretLinkJoinsAndLocksImmutableFieldsOnReplace() {
        val main = SetupProFixture().apply { granted = true }
        val base = main.app.noBackupFilesDir
        val places = PlainDestinations(File(base, "plain"), Durable.JVM)
        val marker = "c".repeat(32)
        val acct = "d".repeat(32)
        val r2Account = "$acct eu eu-notes"
        val r2Id = places.approve("r2", r2Account, "EU Notes", true, true, marker)
        val r2Place = places.resolve(r2Id)
        val slots = HashMap<String, MemorySlot>()
        fun slot(name: String) = slots.getOrPut(name) { MemorySlot() }
        PlainPlaces.sealKey(
            r2Place,
            mapOf("accessKeyId" to "AKIA_NEVER_LEAK", "secretAccessKey" to "SECRET_NEVER_LEAK"),
            slot(PlainPlaces.secretName(r2Id)),
            alreadyApproved = false,
        )

        fun allViews(view: View): List<View> =
            listOf(view) + if (view is ViewGroup) (0 until view.childCount).flatMap { allViews(view.getChildAt(it)) } else emptyList()
        fun chosen(screen: PlainSetupScreen) = PlainSetupScreen::class.java.getDeclaredField("chosen").apply { isAccessible = true }.get(screen) as LinearLayout
        fun form(screen: PlainSetupScreen) = PlainSetupScreen::class.java.getDeclaredField("form").apply { isAccessible = true }.get(screen) as LinearLayout
        fun buttons(root: View) = allViews(root).filterIsInstance<Button>()
        fun edits(root: View) = allViews(root).filterIsInstance<EditText>()

        val controller = Robolectric.buildActivity(FixtureProviderSetupActivity::class.java).setup()
        val activity = controller.get()
        val screen = setupScreen(activity)
        try {
            screen.plainSlots = ::slot
            screen.refresh()
            finishSetupWork(screen)

            buttons(chosen(screen)).single { it.text.toString() == "Connect another device" }.performClick()
            finishSetupWork(screen)
            val qrDialog = ShadowAlertDialog.getLatestAlertDialog()
            assertNotNull(qrDialog)
            assertTrue("QR dialog must render an ImageView", allViews(shadowOf(qrDialog).view).any { it is ImageView })
            qrDialog.getButton(AlertDialog.BUTTON_POSITIVE).performClick()
            finishSetupWork(screen)

            val clipboard = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            val copied = clipboard.primaryClip?.getItemAt(0)?.text?.toString().orEmpty()
            assertTrue("Copied link must be a #join= URL: $copied", copied.startsWith("https://rapier.website/#join="))
            assertFalse(copied.contains("AKIA_NEVER_LEAK"))
            assertFalse(copied.contains("SECRET_NEVER_LEAK"))

            buttons(form(screen)).single { it.text.toString() == "Join from link" }.performClick()
            finishSetupWork(screen)
            val joinDialog = ShadowAlertDialog.getLatestAlertDialog()
            assertNotNull(joinDialog)
            val linkInput = edits(shadowOf(joinDialog).view).single()
            linkInput.setText(copied)
            joinDialog.getButton(AlertDialog.BUTTON_POSITIVE).performClick()
            finishSetupWork(screen)

            val joinedFields = edits(form(screen))
            assertEquals("EU Notes", joinedFields.single { it.hint.toString() == "Folder name" }.text.toString())
            assertEquals(acct, joinedFields.single { it.hint.toString() == "Cloudflare account ID" }.text.toString())
            assertEquals("eu-notes", joinedFields.single { it.hint.toString() == "R2 bucket" }.text.toString())
            assertEquals("eu", joinedFields.single { it.hint.toString() == "Jurisdiction" }.text.toString())
            assertEquals("", joinedFields.single { it.hint.toString() == "Access key ID" }.text.toString())
            assertEquals("", joinedFields.single { it.hint.toString() == "Secret access key" }.text.toString())
            assertTrue(buttons(form(screen)).any { it.text.toString() == "Check and choose" })

            buttons(chosen(screen)).single { it.text.toString() == "Replace storage settings" }.performClick()
            finishSetupWork(screen)
            val replaceFields = edits(form(screen))
            assertFalse(replaceFields.single { it.hint.toString() == "Folder name" }.isEnabled)
            assertFalse(replaceFields.single { it.hint.toString() == "Cloudflare account ID" }.isEnabled)
            assertFalse(replaceFields.single { it.hint.toString() == "R2 bucket" }.isEnabled)
            assertFalse(replaceFields.single { it.hint.toString() == "Jurisdiction" }.isEnabled)
            assertTrue(replaceFields.single { it.hint.toString() == "Access key ID" }.isEnabled)
            assertTrue(replaceFields.single { it.hint.toString() == "Secret access key" }.isEnabled)
            assertTrue(buttons(form(screen)).any { it.text.toString() == "Save storage settings" })
        } finally {
            controller.pause().stop().destroy()
        }
    }
}
