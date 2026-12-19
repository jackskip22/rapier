package app.rapier

import android.app.Application
import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import org.junit.After
import org.junit.Before
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.util.ReflectionHelpers
import java.io.File
import java.io.FileNotFoundException
import java.nio.file.Files
import java.security.MessageDigest

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class SaveReadsTest {
    class Provider : ContentProvider() {
        override fun onCreate() = true
        override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
            opens += mode
            if (mode == "r" && opens.count { it == "r" } == 2) outside?.let { file.writeBytes(it) }
            if (mode != "r") beforeWrite?.invoke(mode)
            return ParcelFileDescriptor.open(file, ParcelFileDescriptor.parseMode(mode))
        }
        override fun query(uri: Uri, p: Array<String>?, s: String?, a: Array<String>?, o: String?): Cursor? = null
        override fun getType(uri: Uri) = "text/markdown"
        override fun insert(uri: Uri, values: ContentValues?): Uri? = null
        override fun delete(uri: Uri, s: String?, a: Array<String>?) = 0
        override fun update(uri: Uri, values: ContentValues?, s: String?, a: Array<String>?) = 0
    }

    companion object {
        lateinit var file: File
        val opens = mutableListOf<String>()
        var outside: ByteArray? = null
        var beforeWrite: ((String) -> Unit)? = null
    }

    private lateinit var controller: ActivityController<MainActivity>
    private val folder: File = Files.createTempDirectory("rapier-save-reads").toFile()

    @After fun close() { controller.pause().stop().destroy(); folder.deleteRecursively() }
    @Before fun resetProvider() { outside = null; beforeWrite = null }

    private fun save(old: ByteArray, new: ByteArray): ByteArray {
        file = File(folder, "target.md").apply { writeBytes(old) }
        opens.clear()
        Robolectric.setupContentProvider(Provider::class.java, "j134.saves")
        controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume()
        val documents = ReflectionHelpers.getField<Any>(controller.get(), "documents")
        val staged = File(folder, "staged.part").apply { writeBytes(new) }
        val digest = MessageDigest.getInstance("SHA-256").digest(new).joinToString("") { "%02x".format(it) }
        val target = Uri.parse("content://j134.saves/target.md")
        val pending = Class.forName("app.rapier.RapierDocuments\$PendingSave")
        val payload = pending.declaredConstructors.single { it.parameterCount == 20 }.apply { isAccessible = true }
            .newInstance("export", staged, new.size.toLong(), digest, "target.md", "text/markdown", "j134", "", 1L, 1L,
                null, false, target, true, 0, null, false, false,
                false, false)
        val phase = Class.forName("app.rapier.RapierDocuments\$SavePhase").enumConstants.single { it.toString() == "PREPARING" }
        val owner = Class.forName("app.rapier.RapierDocuments\$ActiveSave").declaredConstructors.single().apply { isAccessible = true }
            .newInstance(payload, phase)
        documents.javaClass.getDeclaredField("activeSave").apply { isAccessible = true }.set(null, owner)
        documents.javaClass.getDeclaredMethod("writePendingSave", Uri::class.java, pending, String::class.java, Int::class.javaPrimitiveType)
            .apply { isAccessible = true }.invoke(documents, target, payload, null, 0)
        documents.javaClass.getMethod("acknowledgeSaveEvent", String::class.java, String::class.java).invoke(documents, "j134", digest)
        return file.readBytes()
    }

    @Test fun aSaveReadsTheFileTwiceBeforeReplacingIt() {
        outside = null
        assertArrayEquals("the new bytes", "new words\n".toByteArray(), save("old words\n".toByteArray(), "new words\n".toByteArray()))
        assertEquals("reads before the file is replaced", 2, opens.takeWhile { it == "r" }.size)
    }

    @Test fun anEditMadeOutsideAfterTheSnapshotIsStillRefused() {
        outside = "edited elsewhere\n".toByteArray()
        assertArrayEquals("the outside edit stays", outside, save("old words\n".toByteArray(), "new words\n".toByteArray()))
        assertEquals("nothing replaced the file", 0, opens.count { it != "r" })
    }

    @Test fun aFailedDescriptorOpenCannotOverwriteAnOutsideEditThroughFallback() {
        val external = "outside while the provider was opening\r\n".toByteArray()
        beforeWrite = { mode ->
            if (mode == "rwt") {
                file.writeBytes(external)
                throw FileNotFoundException("provider failed after its open side effect")
            }
        }
        assertArrayEquals(external, save("old words\n".toByteArray(), "new words\n".toByteArray()))
        assertEquals("the uncertain open cannot authorize another destructive open", 0, opens.count { it == "wt" })
    }

    @Test fun aProviderWithoutReadWriteModeCanStillSaveWhenTheTargetIsUnchanged() {
        beforeWrite = { mode -> if (mode == "rwt") throw FileNotFoundException("only write mode is supported") }
        val intended = "new words\n".toByteArray()
        assertArrayEquals(intended, save("old words\n".toByteArray(), intended))
        assertEquals(1, opens.count { it == "wt" })
    }
}
