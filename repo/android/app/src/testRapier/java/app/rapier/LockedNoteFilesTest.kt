package app.rapier

import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.nio.file.Files

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class LockedNoteFilesTest {
    private val key = ByteArray(32) { (it * 7).toByte() }
    private val original = "\uFEFF# Private α 😀\r\n\r\n- [ ] Exact bytes\r\n".toByteArray()
    private fun target(): File = File(Files.createTempDirectory("locked-notes-test").toFile(), "one.locked")
    private fun bytes(store: NativeNotesBytes, name: String): ByteArray {
        val stat = store.beginRead("read", name) ?: error("missing")
        return if (stat.size == 0L) byteArrayOf() else store.readChunk("read", 0, stat.size.toInt())
    }
    private fun write(store: NativeNotesBytes, name: String, data: ByteArray) {
        store.beginWrite("save", name, data.size.toLong(), LockedNoteFiles.hash(data))
        data.asList().chunked(NativeNotesStore.CHUNK).forEachIndexed { i, chunk ->
            store.writeChunk("save", i.toLong() * NativeNotesStore.CHUNK, chunk.toByteArray())
        }
        store.commitWrite("save")
    }
    @Test fun exactBytesAndHistorySurviveCloseWithoutPlaintextFiles() {
        val file = target()
        val history = ByteArray(130_000) { (it % 251).toByte() }
        LockedNoteFiles(file, key).use { store ->
            store.install(mapOf("Private.md" to original, "history/texts/past" to history))
            write(store, "Private.md", original + "Edited\r\n".toByteArray())
            store.pageDraft(".rapier-private-draft-one", original)
        }
        for (disk in file.parentFile!!.walkTopDown().filter { it.isFile }) {
            assertFalse(disk.readBytes().toString(Charsets.ISO_8859_1).contains("Private"))
            assertFalse(disk.name.endsWith(".md"))
        }
        LockedNoteFiles(file, key).use { reopened ->
            assertArrayEquals(original + "Edited\r\n".toByteArray(), bytes(reopened, "Private.md"))
            val stat = reopened.beginRead("past", "history/texts/past")!!
            val out = java.io.ByteArrayOutputStream()
            var offset = 0L
            while (offset < stat.size) {
                val chunk = reopened.readChunk("past", offset, minOf(NativeNotesStore.CHUNK.toLong(), stat.size - offset).toInt())
                out.write(chunk); offset += chunk.size
            }
            assertArrayEquals(history, out.toByteArray())
            assertEquals(String(original), reopened.drafts()[".rapier-private-draft-one"])
        }
    }
    @Test fun unauthenticatedWrongKeyAndTamperedCiphertextCannotOpen() {
        val file = target()
        LockedNoteFiles(file, key).use { it.install(mapOf("Private.md" to original)) }
        assertThrows(Exception::class.java) { LockedNoteFiles(file, ByteArray(32)).use { it.prepare() } }
        val sealed = file.readBytes(); sealed[sealed.lastIndex] = (sealed.last().toInt() xor 1).toByte(); file.writeBytes(sealed)
        assertThrows(Exception::class.java) { LockedNoteFiles(file, key).use { it.prepare() } }
    }
    @Test fun interruptedSaveAndUncommittedStageKeepLastAcknowledgedBytes() {
        val file = target()
        LockedNoteFiles(file, key).use {
            it.install(mapOf("Private.md" to original))
            it.beginWrite("save", "Private.md", 10, LockedNoteFiles.hash(ByteArray(10)))
            it.writeChunk("save", 0, byteArrayOf(1, 2))
        }
        File(file.parentFile, file.name + ".new").writeBytes(byteArrayOf(1, 2, 3))
        LockedNoteFiles(file, key).use { assertArrayEquals(original, bytes(it, "Private.md")) }
    }
    @Test fun backgroundRevokesReadsThenDrainsAnAdmittedSaveAndEncryptedDraft() {
        val file = target(); val store = LockedNoteFiles(file, key)
        store.install(mapOf("Private.md" to original))
        store.beginRead("old", "Private.md")
        val edited = original + "Final edit".toByteArray()
        store.beginWrite("save", "Private.md", edited.size.toLong(), LockedNoteFiles.hash(edited))
        store.suspendReads()
        assertThrows(Exception::class.java) { store.beginRead("new", "Private.md") }
        assertThrows(Exception::class.java) { store.readChunk("old", 0, 1) }
        store.writeChunk("save", 0, edited); store.commitWrite("save")
        store.checkpoint(mapOf(".rapier-private-draft-one" to String(edited)))
        store.close()
        assertThrows(Exception::class.java) { store.pageDraft(".rapier-private-draft-one", original) }
        LockedNoteFiles(file, key).use {
            assertArrayEquals(edited, bytes(it, "Private.md"))
            assertEquals(String(edited), it.drafts()[".rapier-private-draft-one"])
        }
    }
    @Test fun movingCiphertextToAnotherIdentityIsRefused() {
        val file = target()
        LockedNoteFiles(file, key).use { it.install(mapOf("Private.md" to original)) }
        val renamed = File(file.parentFile, "another.locked"); file.copyTo(renamed)
        assertThrows(Exception::class.java) { LockedNoteFiles(renamed, key).use { it.prepare() } }
    }
    @Test fun sameContainerHasOneOwnerAcrossSaveDraftDrainAndClose() {
        val file = target(); val a = LockedNoteFiles(file, key); val b = LockedNoteFiles(file, key)
        a.install(mapOf("Private.md" to original))
        assertThrows(IllegalStateException::class.java) { b.prepare() }
        val edited = original + "Acknowledged A\r\n".toByteArray()
        write(a, "Private.md", edited)
        a.pageDraft(".rapier-private-draft-one", "Unacknowledged words".toByteArray())
        assertThrows(IllegalStateException::class.java) { write(b, "notes.json", "{}".toByteArray()) }
        b.close()
        val retry = LockedNoteFiles(file, key)
        a.suspendReads()
        assertThrows(IllegalStateException::class.java) { retry.prepare() }
        a.close()
        assertThrows(IllegalStateException::class.java) { a.pageDraft(".rapier-private-draft-one", original) }
        retry.use {
            assertArrayEquals(edited, bytes(it, "Private.md"))
            assertEquals("Unacknowledged words", it.drafts()[".rapier-private-draft-one"])
            write(it, "notes.json", "{}".toByteArray())
        }
        LockedNoteFiles(file, key).use { assertArrayEquals(edited, bytes(it, "Private.md")) }
    }
    @Test fun separateNotesCanBeOwnedAtTheSameTime() {
        val first = target(); val second = File(first.parentFile, "second.locked")
        LockedNoteFiles(first, key).use { a -> LockedNoteFiles(second, key).use { b ->
            a.install(mapOf("Private.md" to original)); b.install(mapOf("Private.md" to "Other".toByteArray()))
            write(a, "Private.md", original + "A".toByteArray())
            write(b, "notes.json", "{}".toByteArray())
            assertArrayEquals(original + "A".toByteArray(), bytes(a, "Private.md"))
            assertArrayEquals("Other".toByteArray(), bytes(b, "Private.md"))
        } }
    }
    @Test fun proIsRequiredOnlyToCreateALock() {
        assertThrows(Exception::class.java) { ProGate.requireLock(false) }
        ProGate.requireLock(true)
        val file = target()
        LockedNoteFiles(file, key).use { it.install(mapOf("Private.md" to original)) }
        LockedNoteFiles(file, key).use { assertArrayEquals(original, bytes(it, "Private.md")) }
    }
    @Test fun anAuthoredSubframeCannotWriteOrRemovePrivateRestartCustody() {
        val file = target()
        LockedNoteFiles(file, key).use { store ->
            store.install(mapOf("Private.md" to original))
            val port = LockedDraftsPort(store, "main-frame-token")
            val name = ".rapier-private-draft-kept"
            assertEquals("", port.write("main-frame-token", name, "Kept words"))
            val before = File(file.parentFile, file.name + ".drafts").readBytes()
            assertTrue(port.write("wrong-token", name, "Replaced").isNotEmpty())
            assertTrue(port.remove("wrong-token", name).isNotEmpty())
            assertArrayEquals(before, File(file.parentFile, file.name + ".drafts").readBytes())
            assertEquals("Kept words", store.drafts()[name])
        }
    }
}
