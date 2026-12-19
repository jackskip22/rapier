package app.rapier

import android.app.Activity
import android.app.Application
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Intent
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.webkit.WebView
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
import org.robolectric.shadows.ShadowLog
import org.robolectric.shadows.ShadowLooper
import org.robolectric.util.ReflectionHelpers
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.file.Files
import java.security.MessageDigest
import java.util.concurrent.ExecutorService
import java.util.concurrent.TimeUnit
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class WatercolorSaveTest {
    class Provider : ContentProvider() {
        override fun onCreate() = true
        override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor =
            ParcelFileDescriptor.open(File(directory, uri.lastPathSegment!!), ParcelFileDescriptor.parseMode(mode))
        override fun query(uri: Uri, p: Array<String>?, s: String?, a: Array<String>?, o: String?): Cursor? = null
        override fun getType(uri: Uri) = "application/octet-stream"
        override fun insert(uri: Uri, values: ContentValues?): Uri? = null
        override fun delete(uri: Uri, s: String?, a: Array<String>?) = 0
        override fun update(uri: Uri, values: ContentValues?, s: String?, a: Array<String>?) = 0
    }
    companion object {
        lateinit var directory: File
    }
    private lateinit var controller: ActivityController<MainActivity>
    private lateinit var documents: RapierDocuments

    @Before fun prepare() {
        directory = Files.createTempDirectory("watercolor-save").toFile()
        ShadowLog.stream = System.out
        Robolectric.setupContentProvider(Provider::class.java, "watercolor.save")
        controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume()
        documents = ReflectionHelpers.getField(controller.get(), "documents")
        val view = WebView(controller.get())
        ReflectionHelpers.setField(controller.get(), "webView", view)
        ReflectionHelpers.setField(controller.get(), "bridge",
            RapierBridge(controller.get(), view, documents, ReflectionHelpers.getField(controller.get(), "billing")))
        drain()
    }
    @After fun close() {
        if (::documents.isInitialized) drain()
        if (::controller.isInitialized) controller.pause().stop().destroy()
        directory.deleteRecursively()
    }
    private fun drain() {
        ReflectionHelpers.getField<ExecutorService>(documents, "ioExecutor").submit {}.get(10, TimeUnit.SECONDS)
        ShadowLooper.idleMainLooper()
    }
    private fun sha256(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).toHex()

    private fun save(id: String, name: String, mime: String, bytes: ByteArray): File {
        val target = File(directory, name).apply { writeBytes(ByteArray(0)) }
        val admitted = documents.beginTransfer(JSONObject().put("purpose", "export").put("requestId", id)
            .put("name", name).put("mime", mime).put("documentAuthority", "watercolor-$name")
            .put("documentGeneration", 1).put("documentRevision", 1)
            .put("payloadLength", bytes.size).put("payloadDigest", sha256(bytes)))
        val generation = admitted.getString("generation")
        val chunk = admitted.getInt("chunkBytes")
        var sequence = 0
        var at = 0
        while (at < bytes.size) {
            val end = minOf(bytes.size, at + chunk)
            val text = JSONObject().put("v", NativeTransport.VERSION).put("op", NativeDocumentFrames.TRANSFER_CHUNK)
                .put("requestId", "host-$id-$sequence").put("generation", generation)
                .put("meta", JSONObject().put("requestId", id).put("sequence", sequence))
                .put("bytes", NativeTransport.textForm(bytes.copyOfRange(at, end))).toString()
            val frame = openNativeFrame(null, text, NativeDocumentFrames.CHUNK)
            assertNotNull("the page's text frame opens", frame)
            val replies = mutableListOf<JSONObject>()
            documents.answerTransferFrame(frame!!) { replies += JSONObject(it as String) }
            drain()
            assertTrue("chunk $sequence of $name was taken", replies.single().getJSONObject("meta").getBoolean("ok"))
            at = end; sequence++
        }
        assertTrue(documents.finishTransfer(JSONObject().put("requestId", id)).getBoolean("picker"))
        ShadowLooper.idleMainLooper()
        val picker = shadowOf(controller.get()).nextStartedActivityForResult
        assertNotNull("the picker opened for $name", picker)
        assertEquals(Intent.ACTION_CREATE_DOCUMENT, picker.intent.action)
        shadowOf(controller.get()).receiveResult(picker.intent, Activity.RESULT_OK, Intent().setData(Uri.parse("content://watercolor.save/$name"))
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION))
        fun ownReceipt() = documents.pendingSaveEventMessages().map { JSONObject(it).getJSONObject("detail") }
            .lastOrNull { it.optString("requestId") == id }
        for (turn in 0 until 20) { ShadowLooper.idleMainLooper(); drain(); if (ownReceipt() != null) break }
        val receipt = ownReceipt()
        assertNotNull("$name has a save receipt", receipt)
        assertEquals("$name saved: $receipt", "confirmed", receipt!!.getString("status"))
        repeat(3) { if (documents.acknowledgeSaveEvent(id, sha256(bytes))) return@repeat; drain() }
        return target
    }

    @Test fun theAppDeclaresTheTextLaneForEveryWrite() {
        assertFalse("every byte the page sends or reads takes the text form", documents.binaryTransport)
    }

    @Test fun eachPaintingTheFirstSaveWritesIsTheWholeFile() {
        val svg = ("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"640\" height=\"480\" viewBox=\"0 0 640 480\">" +
            "<rect width=\"640\" height=\"480\" fill=\"#f4efe6\"/><path d=\"M40 400 C200 80 440 80 600 400\" stroke=\"#3b6e8f\" " +
            "stroke-width=\"18\" fill=\"none\" opacity=\"0.6\"/></svg>").toByteArray()
        val ora = ByteArrayOutputStream().also { out ->
            ZipOutputStream(out).use { zip ->
                zip.putNextEntry(ZipEntry("mimetype").apply { method = ZipEntry.STORED; size = 16; compressedSize = 16
                    crc = java.util.zip.CRC32().apply { update("image/openraster".toByteArray()) }.value })
                zip.write("image/openraster".toByteArray()); zip.closeEntry()
                zip.putNextEntry(ZipEntry("stack.xml")); zip.write("<image w=\"640\" h=\"480\"><stack><layer src=\"data/wash.png\"/></stack></image>".toByteArray()); zip.closeEntry()
                zip.putNextEntry(ZipEntry("data/wash.png")); zip.write(ByteArray(70_000) { (it * 31 % 251).toByte() }); zip.closeEntry()
            }
        }.toByteArray()
        val jxl = byteArrayOf(0xFF.toByte(), 0x0A) + ByteArray(200_000) { (it * 7 % 253).toByte() }
        for ((index, painting) in listOf(Triple("Painting.svg", "image/svg+xml", svg),
                Triple("Painting.ora", "image/openraster", ora), Triple("Painting.jxl", "image/jxl", jxl)).withIndex()) {
            val (name, mime, bytes) = painting
            val target = save("first-save-$index", name, mime, bytes)
            assertTrue("$name is not empty", target.length() > 0)
            assertArrayEquals("$name holds every byte the page sent", bytes, target.readBytes())
        }
    }
}
