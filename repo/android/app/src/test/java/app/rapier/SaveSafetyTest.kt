package app.rapier

import android.app.Application
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Intent
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper
import org.robolectric.util.ReflectionHelpers
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import java.security.MessageDigest
import java.util.concurrent.ExecutorService
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class SaveSafetyTest {
    class Provider : ContentProvider() {
        override fun onCreate() = true
        override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
            beforeOpen?.invoke(uri, mode)
            val file = filesByUri[uri] ?: throw FileNotFoundException("missing $uri")
            return ParcelFileDescriptor.open(file, ParcelFileDescriptor.parseMode(mode))
        }
        override fun query(uri: Uri, p: Array<String>?, s: String?, a: Array<String>?, o: String?): Cursor? = null
        override fun getType(uri: Uri) = typesByUri[uri] ?: "text/plain"
        override fun insert(uri: Uri, values: ContentValues?): Uri? = null
        override fun delete(uri: Uri, s: String?, a: Array<String>?) = 0
        override fun update(uri: Uri, values: ContentValues?, s: String?, a: Array<String>?) = 0
    }

    companion object {
        val filesByUri = mutableMapOf<Uri, File>()
        val typesByUri = mutableMapOf<Uri, String>()
        var beforeOpen: ((Uri, String) -> Unit)? = null
    }

    private val directory = Files.createTempDirectory("rapier-save-safety-").toFile()
    private lateinit var controller: ActivityController<MainActivity>
    private lateinit var documents: RapierDocuments

    private fun sha(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).toHex()

    @Before fun prepare() {
        filesByUri.clear()
        typesByUri.clear()
        beforeOpen = null
        Robolectric.setupContentProvider(Provider::class.java, "safety.save")
        controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume()
        documents = ReflectionHelpers.getField(controller.get(), "documents")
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

    private fun stageSave(
        requestId: String,
        purpose: String,
        name: String,
        mime: String,
        bytes: ByteArray,
        authority: String = "doc-auth",
        expectedFileGeneration: String? = null,
        originalFolder: Boolean = false,
        exclusiveNewDestination: Boolean = false,
    ): JSONObject {
        val begin = JSONObject()
            .put("purpose", purpose)
            .put("requestId", requestId)
            .put("name", name)
            .put("mime", mime)
            .put("documentAuthority", authority)
            .put("documentGeneration", 1)
            .put("documentRevision", 1)
            .put("payloadLength", bytes.size)
            .put("payloadDigest", sha(bytes))
            .put("originalFolder", originalFolder)
            .put("exclusiveNewDestination", exclusiveNewDestination)
        expectedFileGeneration?.let { begin.put("fileGeneration", it) }
        val admitted = documents.beginTransfer(begin)
        val replies = mutableListOf<JSONObject>()
        documents.answerTransferFrame(
            NativeFrame(
                "transfer.chunk",
                requestId,
                admitted.getString("generation"),
                JSONObject().put("requestId", requestId).put("sequence", 0),
                bytes,
                0,
                bytes.size,
            ),
        ) { replies += JSONObject(it as String) }
        drain()
        assertTrue(replies.single().getJSONObject("meta").getBoolean("ok"))
        val finished = documents.finishTransfer(JSONObject().put("requestId", requestId))
        ShadowLooper.idleMainLooper()
        return finished
    }

    private fun consumeLatestReceipt(requestId: String, payloadDigest: String): JSONObject {
        drain()
        val raw = documents.pendingSaveEventMessages().single()
        val detail = JSONObject(raw).getJSONObject("detail")
        repeat(3) {
            if (documents.acknowledgeSaveEvent(requestId, payloadDigest)) return detail
            drain()
        }
        fail("save receipt did not retire")
        return detail
    }

    @Test fun patchFileSaveResolvesDiffMimeAndVerifiesBytes() {
        val systemPatch = android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension("patch") ?: "text/x-diff"
        val systemDiff = android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension("diff") ?: "text/x-diff"
        assertEquals(systemPatch, documents.resolveDocumentMime("fix.patch", "application/octet-stream"))
        assertEquals(systemDiff, documents.resolveDocumentMime("fix.diff", ""))

        val patchBytes = "diff --git a/App.kt b/App.kt\n--- a/App.kt\n+++ b/App.kt\n".toByteArray()
        val targetUri = Uri.parse("content://safety.save/fix.patch")
        val targetFile = File(directory, "fix.patch").apply { writeBytes(ByteArray(0)) }
        filesByUri[targetUri] = targetFile
        typesByUri[targetUri] = "text/x-diff"

        val finished = stageSave("patch-save", "saveAs", "fix.patch", "application/octet-stream", patchBytes)
        assertTrue(finished.getBoolean("picker"))

        val started = Shadows.shadowOf(controller.get()).nextStartedActivity
        assertNotNull("ACTION_CREATE_DOCUMENT launched", started)
        assertEquals(Intent.ACTION_CREATE_DOCUMENT, started.action)
        assertEquals("fix.patch", started.getStringExtra(Intent.EXTRA_TITLE))
        assertEquals(systemPatch, started.type)

        controller.get().contentResolver.takePersistableUriPermission(
            targetUri,
            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
        )
        documents.completePendingSave(
            targetUri,
            Intent.FLAG_GRANT_READ_URI_PERMISSION or
                Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
        )
        val detail = consumeLatestReceipt("patch-save", sha(patchBytes))
        assertEquals("confirmed", detail.getString("status"))
        assertTrue(detail.getBoolean("verified"))
        assertArrayEquals(patchBytes, targetFile.readBytes())
    }

    @Test fun nativeSaveFailuresEmitTypedErrorCodes() {
        assertEquals("read_only", documents.classifySaveErrorCode(SecurityException("read-only grant")))
        assertEquals("file_missing", documents.classifySaveErrorCode(FileNotFoundException("missing document")))
        assertEquals("disk_full", documents.classifySaveErrorCode(IOException("No space left on device")))

        val initial = "old line\n".toByteArray()
        val updated = "new line\n".toByteArray()
        val uri = Uri.parse("content://safety.save/note.md")
        val file = File(directory, "note.md").apply { writeBytes(initial) }
        filesByUri[uri] = file
        controller.get().contentResolver.takePersistableUriPermission(
            uri,
            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
        )

        file.writeBytes("outside edit\n".toByteArray())
        stageSave(
            requestId = "changed-outside",
            purpose = "saveAs",
            name = "note.md",
            mime = "text/markdown",
            bytes = updated,
            exclusiveNewDestination = true,
        )
        Shadows.shadowOf(controller.get()).nextStartedActivity
        documents.completePendingSave(
            uri,
            Intent.FLAG_GRANT_READ_URI_PERMISSION or
                Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
        )
        val changedReceipt = consumeLatestReceipt("changed-outside", sha(updated))
        assertEquals("failed", changedReceipt.getString("status"))
        assertEquals("external_file_changed", changedReceipt.getString("errorCode"))
    }

    @Test fun originalFolderSaveAsSeedsTreeUriAndNeverSilentlyOverwrites() {
        val treeUri = Uri.parse("content://safety.save/tree/primary%3ANotes/document/primary%3ANotes")
        documents.setActiveOriginalFolderUri(treeUri)
        val body = "Fresh copy.\n".toByteArray()
        stageSave("orig-save-as", "saveAs", "copy.md", "text/markdown", body, originalFolder = true)
        val started = Shadows.shadowOf(controller.get()).nextStartedActivity
        assertNotNull(started)
        assertEquals(treeUri, started.getParcelableExtra(DocumentsContract.EXTRA_INITIAL_URI, Uri::class.java))
        documents.cancelTransfer("orig-save-as")
        consumeLatestReceipt("orig-save-as", sha(body))
    }

    @Test fun repeatedSavesAfterOutsideEditKeepEachDraftAsANewCopy() {
        val store = linkedMapOf(
            "note.md" to "initial\n".toByteArray(),
        )
        var nextIdentity = 10
        val ids = linkedMapOf("note.md" to "id-1")
        val versions = linkedMapOf("note.md" to 1L)

        fun entryFor(name: String): OriginalFolderEntry {
            val bytes = store.getValue(name)
            val v = versions.getValue(name)
            return OriginalFolderEntry(ids.getValue(name), name, false, bytes.size.toLong(), "${bytes.size}:$v", true)
        }

        val backend = object : OriginalFolderFiles {
            override val root = OriginalFolderEntry("root", "Notes", true, 0L, "0:1", true)
            override fun permission(write: Boolean) {}
            override fun children(directory: OriginalFolderEntry): List<OriginalFolderEntry> =
                store.keys.map(::entryFor)
            override fun input(file: OriginalFolderEntry): InputStream =
                ByteArrayInputStream(store[file.name] ?: throw FolderRefused("not_found"))
            override fun create(parent: OriginalFolderEntry, name: String): OriginalFolderEntry {
                if (store.containsKey(name)) throw FolderRefused("destination_exists")
                store[name] = ByteArray(0)
                ids[name] = "id-${++nextIdentity}"
                versions[name] = 1L
                return entryFor(name)
            }
            override fun rename(file: OriginalFolderEntry, name: String): OriginalFolderEntry {
                throw FolderRefused("unsupported")
            }
            override fun save(file: OriginalFolderEntry, stage: File, length: Long, digest: String, expected: String) {
                val current = store[file.name] ?: throw FolderRefused("not_found")
                val actualGen = "sha256:${sha(current)}:${current.size}"
                if (actualGen != expected) throw FolderRefused("external_file_changed")
                store[file.name] = stage.readBytes()
                versions[file.name] = (versions[file.name] ?: 1L) + 1L
            }
        }

        OriginalFolderSession(backend, File(directory, "session-scratch")).use { session ->
            val lookup = session.call("lookup", JSONObject().put("path", "note.md")) as JSONObject
            val pinId = lookup.getString("id")
            val initialBytes = "initial\n".toByteArray()
            val expected = JSONObject()
                .put("size", initialBytes.size)
                .put("version", lookup.getString("version"))
                .put("digest", sha(initialBytes))

            val outsideBytes = "outside modification\n".toByteArray()
            store["note.md"] = outsideBytes
            versions["note.md"] = 2L

            fun runWrite(draftText: String): JSONObject {
                val bytes = draftText.toByteArray()
                val retained = (session.call("retain", JSONObject().put("id", pinId).put("forSave", true)) as JSONObject)
                    .getString("id")
                val writeId = session.call(
                    "writeStart",
                    JSONObject()
                        .put("id", retained)
                        .put("size", bytes.size)
                        .put("digest", sha(bytes))
                        .put("expected", expected),
                ) as String
                session.call(
                    "writeChunk",
                    JSONObject()
                        .put("write", writeId)
                        .put("offset", 0)
                        .put("data", java.util.Base64.getEncoder().encodeToString(bytes)),
                )
                val out = session.call("writeFinish", JSONObject().put("write", writeId)) as JSONObject
                session.call("writeClose", JSONObject().put("write", writeId))
                session.call("release", JSONObject().put("ids", org.json.JSONArray().put(retained)))
                return out
            }

            val first = runWrite("my draft v1\n")
            assertEquals("kept-both", first.getString("status"))
            assertEquals("note (edited).md", first.getString("destinationName"))
            assertArrayEquals(outsideBytes, store["note.md"])
            assertArrayEquals("my draft v1\n".toByteArray(), store["note (edited).md"])
            assertFalse(store.containsKey("note (edited 2).md"))

            val second = runWrite("my draft v2\n")
            assertEquals("kept-both", second.getString("status"))
            assertEquals("note (edited 2).md", second.getString("destinationName"))
            assertArrayEquals(outsideBytes, store["note.md"])
            assertArrayEquals("my draft v1\n".toByteArray(), store["note (edited).md"])
            assertArrayEquals("my draft v2\n".toByteArray(), store["note (edited 2).md"])
        }
    }
}
