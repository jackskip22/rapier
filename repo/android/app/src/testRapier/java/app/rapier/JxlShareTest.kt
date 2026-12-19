package app.rapier

import android.app.Application
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.nio.file.Files

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29, 34], application = Application::class)
class JxlShareTest {
    private val app get() = RuntimeEnvironment.getApplication()
    private val file = Uri.parse("content://files/document/1")

    private fun targets(intent: Intent): Set<String> =
        app.packageManager.queryIntentActivities(intent, PackageManager.MATCH_ALL).map { it.activityInfo.name }.toSet()
    private fun view(type: String) = Intent(Intent.ACTION_VIEW).setDataAndType(file, type)
    private fun send(type: String, multiple: Boolean = false) =
        Intent(if (multiple) Intent.ACTION_SEND_MULTIPLE else Intent.ACTION_SEND).setType(type)

    private val main = "app.rapier.MainActivity"
    private val converter = CONVERT_PICTURES_ALIAS

    @Test fun aJpegXlFileOpensInRapier() {
        assertTrue(main in targets(view("image/jxl")))
        assertTrue(main in targets(view("application/octet-stream")))
    }

    @Test fun picturesAreOfferedToTheConverterAndToRapier() {
        for (type in listOf("image/jpeg", "image/png", "image/webp", "image/gif", "image/jxl")) {
            assertEquals(type, setOf(main, converter), targets(send(type)).intersect(setOf(main, converter)))
            assertEquals(type, setOf(main, converter), targets(send(type, multiple = true)).intersect(setOf(main, converter)))
        }
        assertTrue(converter in targets(send("image/*", multiple = true)))
    }

    @Test fun markdownWordAndPdfKeepTheirWayAndNeverReachTheConverter() {
        val docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        for (type in listOf("text/markdown", "text/plain", "application/pdf", docx)) {
            assertTrue(type, main in targets(view(type)))
            assertTrue(type, main in targets(send(type)))
            assertFalse(type, converter in targets(send(type)))
            assertFalse(type, converter in targets(send(type, multiple = true)))
        }
    }

    private fun input(name: String, mime: String) = NativeShareInbox.Input(name, mime) { ByteArray(1).inputStream() }
    private fun shared(alias: Boolean, multiple: Boolean = false) = send("image/*", multiple).apply {
        if (alias) component = ComponentName(RapierProducts.APPLICATION_ID + ".debug", converter)
    }

    @Test fun onlyJpegXlSharesToRapierGoToTheConverter() {
        assertTrue(sharesToConverter(shared(false), listOf(input("photo.jxl", "image/jxl"))))
        assertTrue(sharesToConverter(shared(false, true), listOf(input("a.jxl", "image/jxl"), input("b.JXL", "image/*"))))
        assertFalse(sharesToConverter(shared(false), listOf(input("photo.jpg", "image/jpeg"))))
        assertFalse(sharesToConverter(shared(false, true), listOf(input("a.jxl", "image/jxl"), input("b.png", "image/png"))))
        assertFalse(sharesToConverter(shared(false), listOf(input("note.md", "text/markdown"))))
    }

    @Test fun everythingSentToTheConverterGoesThereAndItTakesPicturesOnly() {
        assertTrue(sharesToConverter(shared(true), listOf(input("photo.jpg", "image/jpeg"))))
        assertTrue(sharesToConverter(shared(true, true), listOf(input("a.png", "image/png"), input("b.gif", "image/gif"), input("c.webp", "image/webp"))))
        assertThrows(IllegalArgumentException::class.java) { sharesToConverter(shared(true), listOf(input("note.md", "text/markdown"))) }
        assertFalse(sharesToConverter(Intent(Intent.ACTION_PROCESS_TEXT), listOf(input("shared.txt", "text/plain"))))
    }

    @Test fun aConverterBatchIsKeptAndAcknowledgedLikeANotesShare() {
        val noBackup = Files.createTempDirectory("rapier-jxl-share").toFile()
        try {
            val inbox = NativeShareInbox(noBackup)
            val id = "00000000-0000-4000-8000-000000000009"
            val bytes = byteArrayOf(0xff.toByte(), 0x0a, 0, 1, 2)
            inbox.stage(NativeShareInbox.CONVERT + id, listOf(NativeShareInbox.Input("photo.jxl", "image/jxl") { bytes.inputStream() }))
            inbox.stage(id, listOf(NativeShareInbox.Input("a.txt", "text/plain") { "words".byteInputStream() }))
            val rows = inbox.list()
            assertEquals(setOf("jxl-$id:0", "$id:0"), rows.map { it.id }.toSet())
            val picture = rows.single { it.id.startsWith(NativeShareInbox.CONVERT) }
            assertArrayEquals(bytes, inbox.read(picture.id, 0, bytes.size))
            assertTrue(inbox.contains(NativeShareInbox.CONVERT + id))
            inbox.ack(picture.id, picture.digest)
            assertEquals(listOf("$id:0"), inbox.list().map { it.id })
            assertThrows(IllegalArgumentException::class.java) { inbox.stage("png-$id", listOf(input("a.png", "image/png"))) }
        } finally { noBackup.deleteRecursively() }
    }

    @Test fun jpegXlIsKnownByTypeOrName() {
        assertTrue(isJpegXl("x", "image/jxl; charset=binary"))
        assertTrue(isJpegXl("Photo.JXL", "application/octet-stream"))
        assertFalse(isJpegXl("photo.jpg", "image/jpeg"))
        assertFalse(isJpegXl(null, null))
    }

    @Test fun actionSendAdmitsNamedJpegXlEvenWhenProviderReportsOctetStream() {
        val uri = Uri.parse("content://app.rapier.jxlshare/Photo.JXL")
        val sendIntent = Intent(Intent.ACTION_SEND).setType("application/octet-stream").putExtra(Intent.EXTRA_STREAM, uri)
        org.robolectric.Shadows.shadowOf(app.contentResolver).registerInputStream(uri, byteArrayOf(0xff.toByte(), 0x0a).inputStream())
        val admitted = sharedNoteInputs(sendIntent, app.contentResolver)
        assertEquals(1, admitted.size)
        assertEquals("Photo.JXL", admitted.single().name)
        assertEquals("image/jxl", admitted.single().mime)
        assertTrue(sharesToConverter(sendIntent, admitted))

        val binaryUri = Uri.parse("content://app.rapier.jxlshare/archive.bin")
        val badIntent = Intent(Intent.ACTION_SEND).setType("application/octet-stream").putExtra(Intent.EXTRA_STREAM, binaryUri)
        assertThrows(IllegalArgumentException::class.java) { sharedNoteInputs(badIntent, app.contentResolver) }
    }
}
