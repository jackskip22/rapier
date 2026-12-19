package app.rapier

import android.app.Application
import android.content.pm.ProviderInfo
import android.provider.DocumentsContract.Document
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.io.FileNotFoundException
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class NotesDocumentsPrivacyTest {
    private lateinit var provider: RapierNotesDocuments
    private lateinit var root: File

    @Before fun open() {
        val info = ProviderInfo().apply {
            authority = "app.rapier.documents"; exported = true; grantUriPermissions = true
            readPermission = "android.permission.MANAGE_DOCUMENTS"; writePermission = readPermission
        }
        provider = Robolectric.buildContentProvider(RapierNotesDocuments::class.java).create(info).get()
        val startup = FutureTask { notesStartup(provider.context!!).awaitReady(true) }
        Thread(startup, "NotesPrivacyStartup").start()
        startup.get(5, TimeUnit.SECONDS)
        root = notesDirectory(provider.context!!).apply { mkdirs() }
        for (path in listOf("note.md", "notes.json", "rapier-backup.json", ".rapier-sync.json", ".rapier-owner.json",
            ".rapier-index.json", "history/manifests/m1", "thumbs/t.webp", "imports/i.json", "attachments/a.png",
            "audio/a.m4a", "work/plan.md", "work/notes.json")) File(root, path).apply { parentFile!!.mkdirs(); writeText(path) }
    }

    private fun names(id: String): List<String> {
        val c = provider.queryChildDocuments(id, arrayOf(Document.COLUMN_DISPLAY_NAME), null as String?)
        return List(c.count) { c.moveToPosition(it); c.getString(0) }.also { c.close() }
    }
    private fun flags(id: String): Int {
        val c = provider.queryDocument(id, arrayOf(Document.COLUMN_FLAGS))
        c.moveToFirst(); return c.getInt(0).also { c.close() }
    }
    private fun refused(what: String, body: () -> Unit) {
        try { body(); fail("$what was allowed") } catch (_: FileNotFoundException) {}
    }

    @Test fun recordsAreNeitherListedNorReachable() {
        assertEquals(listOf("attachments", "audio", "note.md", "work"), names("notes"))
        assertEquals(listOf("notes.json", "plan.md"), names("notes/work"))
        for (id in listOf(".rapier-sync.json", ".rapier-owner.json", ".rapier-index.json", "notes.json", "rapier-backup.json",
            "history", "history/manifests/m1", "thumbs/t.webp", "imports/i.json")) {
            refused("query $id") { provider.queryDocument("notes/$id", null) }
            refused("read $id") { provider.openDocument("notes/$id", "r", null) }
            refused("delete $id") { provider.deleteDocument("notes/$id") }
            refused("rename $id") { provider.renameDocument("notes/$id", "x") }
        }
        refused("create notes.json") { provider.createDocument("notes", "application/json", "notes.json") }
        refused("create history") { provider.createDocument("notes", Document.MIME_TYPE_DIR, "history") }
        refused("rename to .rapier-sync.json") { provider.renameDocument("notes/note.md", ".rapier-sync.json") }
        assertEquals(".rapier-sync.json", File(root, ".rapier-sync.json").readText())
        assertTrue(File(root, "history/manifests/m1").isFile && File(root, "note.md").isFile)
    }

    @Test fun picturesAndRecordingsAreReadOnly() {
        provider.openDocument("notes/attachments/a.png", "r", null).close()
        for (id in listOf("attachments", "audio", "attachments/a.png", "audio/a.m4a")) {
            assertEquals(id, 0, flags("notes/$id"))
            refused("delete $id") { provider.deleteDocument("notes/$id") }
            refused("rename $id") { provider.renameDocument("notes/$id", "x") }
        }
        refused("write a picture") { provider.openDocument("notes/attachments/a.png", "wt", null) }
        refused("create in attachments") { provider.createDocument("notes/attachments", "image/png", "b.png") }
        assertEquals("attachments/a.png", File(root, "attachments/a.png").readText())
        assertNotEquals(0, flags("notes/note.md") and Document.FLAG_SUPPORTS_WRITE)
    }

    @Test fun renamingToItsOwnNameKeepsTheNote() {
        assertEquals("notes/note.md", provider.renameDocument("notes/note.md", " note.md "))
        assertEquals("notes/work", provider.renameDocument("notes/work", "work"))
        assertEquals(listOf("attachments", "audio", "note.md", "work"), names("notes"))
    }
}
