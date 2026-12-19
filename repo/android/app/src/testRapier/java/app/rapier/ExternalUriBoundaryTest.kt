package app.rapier

import android.app.Application
import android.content.ClipData
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Intent
import android.content.pm.ProviderInfo
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import java.io.File
import java.nio.file.Files
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper
import org.robolectric.util.ReflectionHelpers

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class, shadows = [DupFileDescriptorShadow::class, ExternalUriBoundaryTest.ReadlinkOs::class])
class ExternalUriBoundaryTest {
    @org.robolectric.annotation.Implements(android.system.Os::class)
    class ReadlinkOs {
        companion object {
            @JvmStatic
            @org.robolectric.annotation.Implementation
            fun readlink(path: String): String = Files.readSymbolicLink(java.nio.file.Paths.get(path)).toString()
        }
    }

    @get:Rule val temporary = TemporaryFolder()

    class BoundaryTestProvider : ContentProvider() {
        override fun onCreate(): Boolean = true
        override fun query(
            uri: Uri,
            projection: Array<out String>?,
            selection: String?,
            selectionArgs: Array<out String>?,
            sortOrder: String?,
        ): Cursor {
            blockLatch?.let { latch ->
                enteredLatch?.countDown()
                latch.await(5, TimeUnit.SECONDS)
            }
            val file = checkNotNull(targetFile)
            val cols = projection ?: arrayOf(OpenableColumns.DISPLAY_NAME)
            return MatrixCursor(cols).apply {
                addRow(cols.map<String, Any?> {
                    if (it == OpenableColumns.DISPLAY_NAME) file.name else null
                }.toTypedArray())
            }
        }
        override fun getType(uri: Uri): String = reportedMime
        override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
            val file = checkNotNull(targetFile)
            return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        }
        override fun insert(uri: Uri, values: ContentValues?): Uri? = null
        override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0
        override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = 0

        companion object {
            const val AUTHORITY = "app.rapier.test.boundary"
            @Volatile var targetFile: File? = null
            @Volatile var reportedMime: String = "text/markdown"
            @Volatile var blockLatch: CountDownLatch? = null
            @Volatile var enteredLatch: CountDownLatch? = null
        }
    }

    @Test
    fun shareStagingTimesOutThroughProviderIoAndRejectsOwnFileProviderAndSymlinkedPrivateStorage() {
        Robolectric.buildContentProvider(BoundaryTestProvider::class.java)
            .create(ProviderInfo().apply { authority = BoundaryTestProvider.AUTHORITY })

        val controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume()
        val activity = controller.get()
        val documents = ReflectionHelpers.getField<RapierDocuments>(activity, "documents")
        try {
            val ownShareUri = Uri.parse("content://${activity.packageName}.fileprovider/shared/internal.md")
            val ownShareIntent = Intent(Intent.ACTION_SEND).setType("text/markdown").putExtra(Intent.EXTRA_STREAM, ownShareUri)
            assertThrows(SecurityException::class.java) {
                documents.sharedInputsFromIntent(ownShareIntent)
            }
            assertThrows(SecurityException::class.java) {
                documents.viewedJpegXlFromUri(Uri.parse("content://${activity.packageName}.fileprovider/shared/internal.jxl"), "image/jxl")
            }

            val privateSecret = File(activity.noBackupFilesDir, "locked-secret.md").apply {
                parentFile?.mkdirs()
                writeText("top-secret-locked-note")
            }
            val alias = File(temporary.newFolder("aliases"), "leaked.md").toPath()
            Files.createSymbolicLink(alias, privateSecret.toPath())
            BoundaryTestProvider.targetFile = alias.toFile()
            BoundaryTestProvider.reportedMime = "text/markdown"

            val evilUri = Uri.parse("content://${BoundaryTestProvider.AUTHORITY}/leaked.md")
            val evilShare = Intent(Intent.ACTION_SEND).setType("text/markdown").putExtra(Intent.EXTRA_STREAM, evilUri)
            val stagedInputs = documents.sharedInputsFromIntent(evilShare)
            val dupProbe = runCatching {
                java.io.FileInputStream(alias.toFile()).use { ParcelFileDescriptor.dup(it.fd).use { dup -> "fd=${dup.fd} link=${android.system.Os.readlink("/proc/self/fd/${dup.fd}")} roots=${runCatching { ReflectionHelpers.getField<Any?>(documents, "privateIntakeRoots") }.getOrNull()} secret=${privateSecret.canonicalPath}" } }
            }.fold({ it }, { error -> "dup failed: $error ${error.stackTrace.take(6).joinToString(" | ")}" })
            assertThrows("symlinked private storage must be rejected (dup probe: $dupProbe)", SecurityException::class.java) {
                stagedInputs.single().open().use { it.readBytes() }
            }

            assertTrue(documents.queueClipboardIntake(ClipData.Item(evilUri), "text/markdown", false, "tok-1") {})
            ReflectionHelpers.getField<ExecutorService>(documents, "intakeExecutor").submit {}.get(5, TimeUnit.SECONDS)
            ShadowLooper.idleMainLooper()
            assertFalse("Clipboard paste pointing via symlink to private app files must be rejected", documents.hasPendingDocumentIntake())

            val notesRoot = notesDirectory(activity).apply { mkdirs() }
            val visibleNote = File(notesRoot, "public-note.md").apply { writeText("# Visible note\n") }
            val hiddenSync = File(notesRoot, ".rapier-sync.json").apply { writeText("{\"secret\":true}") }
            val docsProviderInfo = ProviderInfo().apply {
                authority = "${activity.packageName}.documents"
                exported = true
                grantUriPermissions = true
                readPermission = "android.permission.MANAGE_DOCUMENTS"
                writePermission = readPermission
            }
            Robolectric.buildContentProvider(RapierNotesDocuments::class.java).create(docsProviderInfo)

            val externalSample = temporary.newFile("outside.md").apply { writeText("# External\n") }
            BoundaryTestProvider.targetFile = externalSample
            val okShare = Intent(Intent.ACTION_SEND).setType("text/markdown")
                .putExtra(Intent.EXTRA_STREAM, Uri.parse("content://${BoundaryTestProvider.AUTHORITY}/outside.md"))
            val okBytes = documents.sharedInputsFromIntent(okShare).single().open().use { it.readBytes() }
            assertArrayEquals("# External\n".toByteArray(Charsets.UTF_8), okBytes)
            assertTrue(visibleNote.isFile && hiddenSync.isFile)

            val block = CountDownLatch(1)
            val entered = CountDownLatch(1)
            BoundaryTestProvider.blockLatch = block
            BoundaryTestProvider.enteredLatch = entered
            val fastIo = ProviderIO(timeoutMs = 120, calls = 2)
            try {
                assertThrows(ProviderUnavailableException::class.java) {
                    documents.sharedInputsFromIntent(okShare, fastIo)
                }
                assertTrue(entered.await(1, TimeUnit.SECONDS))
            } finally {
                block.countDown()
                BoundaryTestProvider.blockLatch = null
                BoundaryTestProvider.enteredLatch = null
                fastIo.close()
            }
        } finally {
            BoundaryTestProvider.targetFile = null
            BoundaryTestProvider.blockLatch = null
            BoundaryTestProvider.enteredLatch = null
            controller.pause().stop().destroy()
        }
    }
}
