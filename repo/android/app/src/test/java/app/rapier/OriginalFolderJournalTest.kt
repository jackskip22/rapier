package app.rapier

import android.app.Application
import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import org.junit.After
import org.junit.Before
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper
import org.robolectric.util.ReflectionHelpers
import java.io.File
import java.io.FileNotFoundException
import java.nio.file.Files
import java.security.MessageDigest
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorService
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class OriginalFolderJournalTest {
    class Provider : ContentProvider() {
        override fun onCreate() = true
        override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
            opens += mode; beforeOpen?.invoke(mode)
            return ParcelFileDescriptor.open(target, ParcelFileDescriptor.parseMode(mode))
        }
        override fun query(uri: Uri, p: Array<String>?, s: String?, a: Array<String>?, o: String?): Cursor? = null
        override fun getType(uri: Uri) = "text/markdown"
        override fun insert(uri: Uri, values: ContentValues?): Uri? = null
        override fun delete(uri: Uri, s: String?, a: Array<String>?) = 0
        override fun update(uri: Uri, values: ContentValues?, s: String?, a: Array<String>?) = 0
    }
    companion object {
        lateinit var target: File
        val opens = mutableListOf<String>()
        var beforeOpen: ((String) -> Unit)? = null
        val uri: Uri = Uri.parse("content://original.folder/target.md")
    }
    private val directory = Files.createTempDirectory("original-folder-journal-").toFile()
    private lateinit var controller: ActivityController<MainActivity>
    private lateinit var documents: RapierDocuments
    private lateinit var io: ExecutorService
    private val original = "\uFEFF---\r\nkey: exact\n---\r\nOld words".toByteArray()
    private val intended = "\uFEFF---\r\nkey: exact\n---\r\nNew words".toByteArray()
    private fun sha(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).toHex()
    @Before fun prepare() {
        opens.clear(); beforeOpen = null
        target = File(directory, "target.md").apply { writeBytes(original) }
        Robolectric.setupContentProvider(Provider::class.java, "original.folder")
        controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume()
        documents = ReflectionHelpers.getField(controller.get(), "documents")
        io = ReflectionHelpers.getField(documents, "ioExecutor")
        drain()
    }
    private fun drain() { io.submit {}.get(10, TimeUnit.SECONDS); ShadowLooper.idleMainLooper() }
    @After fun close() {
        if (::io.isInitialized) drain()
        if (::controller.isInitialized) controller.pause().stop().destroy()
        directory.deleteRecursively()
    }
    private fun save() {
        val stage = File(directory, "draft.part").apply { writeBytes(intended) }
        try {
            io.submit { documents.saveOriginalFolderFile(uri, "target.md", stage, intended.size.toLong(), sha(intended),
                "sha256:${sha(original)}:${original.size}") }.get(10, TimeUnit.SECONDS)
        } catch (error: ExecutionException) { throw error.cause!! }
        finally { drain() }
    }
    @Test fun folderSaveUsesTheJournalAndVerifiesExactBytes() {
        save()
        assertArrayEquals(intended, target.readBytes())
        assertEquals(1, opens.count { it != "r" })
        assertTrue(documents.pendingSaveEventMessages().isEmpty())
    }
    @Test fun aStaleGenerationNeverOpensTheDestinationForWriting() {
        val external = "outside words".toByteArray(); target.writeBytes(external)
        try { save(); fail("stale generation was admitted") }
        catch (error: FolderRefused) { assertEquals("external_file_changed", error.code) }
        assertArrayEquals(external, target.readBytes()); assertEquals(0, opens.count { it != "r" })
    }
    @Test fun anUncertainOpenNeverReplacesAnOutsideEditViaFallback() {
        val external = "outside during open".toByteArray()
        beforeOpen = { mode -> if (mode == "rwt") { target.writeBytes(external); throw FileNotFoundException("open refused after outside edit") } }
        try { save(); fail("uncertain write was acknowledged") }
        catch (error: FolderRefused) { assertEquals("external_file_changed", error.code) }
        assertArrayEquals(external, target.readBytes()); assertEquals(0, opens.count { it == "wt" })
    }
}
