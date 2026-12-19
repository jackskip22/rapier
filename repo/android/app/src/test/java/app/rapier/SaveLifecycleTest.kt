package app.rapier

import android.app.Application
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Intent
import android.content.SharedPreferences
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.Assume.assumeNotNull
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper
import org.robolectric.util.ReflectionHelpers
import java.io.File
import java.nio.file.Files
import java.lang.management.ManagementFactory
import java.security.MessageDigest
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class SaveLifecycleTest {
    class Provider : ContentProvider() {
        override fun onCreate() = true
        override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
            synchronized(opens) { opens += mode }
            beforeOpen?.invoke(mode)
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
        val uri: Uri = Uri.parse("content://durability.save/target.md")
    }
    private val directory = Files.createTempDirectory("rapier-save-lifecycle").toFile()
    private lateinit var controller: ActivityController<MainActivity>
    private lateinit var documents: RapierDocuments
    private val original = "old words\r\n".toByteArray()
    private val intended = "\uFEFFnew words\r\n日本語 e\u0301\r\n".toByteArray()
    private val digest get() = MessageDigest.getInstance("SHA-256").digest(intended).toHex()
    private var gate: CountDownLatch? = null

    @Before fun prepare() {
        opens.clear()
        beforeOpen = null
        target = File(directory, "target.md").apply { writeBytes(original) }
        Robolectric.setupContentProvider(Provider::class.java, "durability.save")
        start()
    }
    @After fun close() {
        gate?.countDown()
        if (::documents.isInitialized) drain()
        if (::controller.isInitialized) controller.pause().stop().destroy()
        directory.deleteRecursively()
    }
    private fun start() {
        controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume()
        documents = ReflectionHelpers.getField(controller.get(), "documents")
        drain()
    }
    private fun drain() {
        ReflectionHelpers.getField<ExecutorService>(documents, "ioExecutor").submit {}.get(10, TimeUnit.SECONDS)
        ShadowLooper.idleMainLooper()
    }
    private fun transfer() {
        val admitted = documents.beginTransfer(JSONObject().put("purpose", "export").put("requestId", "lifecycle")
            .put("name", "target.md").put("mime", "text/markdown")
            .put("documentAuthority", "lifecycle-document").put("documentGeneration", 2).put("documentRevision", 1)
            .put("payloadLength", intended.size).put("payloadDigest", digest))
        val replies = mutableListOf<JSONObject>()
        documents.answerTransferFrame(NativeFrame("transfer.chunk", "lifecycle", admitted.getString("generation"),
            JSONObject().put("requestId", "lifecycle").put("sequence", 0), intended, 0, intended.size)) {
            replies += JSONObject(it as String)
        }
        drain()
        assertTrue(replies.single().getJSONObject("meta").getBoolean("ok"))
        assertTrue(documents.finishTransfer(JSONObject().put("requestId", "lifecycle")).getBoolean("picker"))
        ShadowLooper.idleMainLooper()
    }
    private fun choose() = documents.completePendingSave(uri,
        Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
    private fun receipt() = JSONObject(documents.pendingSaveEventMessages().single()).getJSONObject("detail")
    private fun ack() {
        repeat(3) { if (documents.acknowledgeSaveEvent("lifecycle", digest)) return; drain() }
        fail("the durable result did not retire")
    }

    @Test fun anOrphanedPickerRecordNeverBlocksTheNextSave() {
        controller.pause().stop().destroy()
        controller.get().getSharedPreferences(RapierState.STORE, 0).edit()
            .putString("pending_save_picker", JSONObject().put("requestId", "gone").put("cancelled", false).toString()).commit()
        start()
        transfer()
        val picker = controller.get().getSharedPreferences(RapierState.STORE, 0).getString("pending_save_picker", null)
        assertEquals("lifecycle", JSONObject(picker!!).getString("requestId"))
        choose(); drain(); ack()
    }

    @Test fun anUnrestorableIncompleteTransferNeverBlocksTheNextSave() {
        controller.pause().stop().destroy()
        controller.get().getSharedPreferences(RapierState.STORE, 0).edit().putString(RapierState.PENDING_SAVE, JSONObject()
            .put("version", 1).put("purpose", "export").put("stagedPath", "rapier-gone.part").put("length", 4)
            .put("digest", "a".repeat(64)).put("name", "old.md").put("mime", "text/markdown").put("requestId", "old")
            .put("documentAuthority", "old-document").put("documentGeneration", 1).put("documentRevision", 1)
            .put("createdAt", System.currentTimeMillis()).put("transferIncomplete", true).toString()).commit()
        start()
        transfer()
        choose(); drain(); ack()
    }

    private fun heldResults(count: Int) = org.json.JSONArray().apply {
        repeat(count) { index ->
            val heldDigest = "%064x".format(index + 1)
            put(JSONObject().put("requestId", "held-$index").put("message", JSONObject().put("type", "event")
                .put("event", "document.saveResult").put("detail", JSONObject().put("requestId", "held-$index")
                    .put("payloadDigest", heldDigest).put("purpose", "saveInPlace").put("documentAuthority", "held-document-$index")
                    .put("documentGeneration", 1).put("documentRevision", 1).put("payloadLength", 4)
                    .put("fileGeneration", "sha256:$heldDigest:4").put("status", "confirmed").put("ok", true).put("verified", true)
                    .put("bindingPublished", false).put("destinationSelected", false).put("destinationName", "held-$index.md"))
                .toString()))
        }
    }.toString()
    private fun resetHeldStore() {
        ReflectionHelpers.getStaticField<MutableMap<String, String>>(RapierDocuments::class.java, "pendingSaveEvents").clear()
        ReflectionHelpers.setStaticField(RapierDocuments::class.java, "pendingSaveEventStoreHydrated", false)
        ReflectionHelpers.setStaticField(RapierDocuments::class.java, "pendingSaveEventStoreReadable", true)
    }
    private fun startHolding(raw: String) {
        controller.pause().stop().destroy()
        val edit = controller.get().getSharedPreferences(RapierState.STORE, 0).edit().putString(RapierState.PENDING_SAVE_EVENTS, raw)
        assertTrue(edit.commit())
        resetHeldStore()
        start()
    }
    private fun heldIds() = documents.pendingSaveEventMessages().map { JSONObject(it).getJSONObject("detail").getString("requestId") }

    @Test fun eightHeldResultsNeverRefuseTheNextSave() {
        try {
            startHolding(heldResults(8))
            transfer()
            assertEquals("the oldest held result made room", (1 until 8).map { "held-$it" }, heldIds())
            choose(); drain()
            assertTrue(heldIds().contains("lifecycle"))
            ack()
        } finally { resetHeldStore() }
    }

    @Test fun anUnreadableResultStoreStartsAgainInsteadOfRefusingEverySave() {
        try {
            startHolding("{corrupt")
            transfer()
            choose(); drain(); ack()
            assertTrue(heldIds().isEmpty())
        } finally { resetHeldStore() }
    }

    @Test fun anUnreadableStoreWithAnInterruptedTransferNeverBlocksTheNextSave() {
        try {
            controller.get().getSharedPreferences(RapierState.STORE, 0).edit().putString(RapierState.PENDING_SAVE, JSONObject()
                .put("version", 1).put("purpose", "export").put("stagedPath", "rapier-gone.part").put("length", 4)
                .put("digest", "a".repeat(64)).put("name", "old.md").put("mime", "text/markdown").put("requestId", "old")
                .put("documentAuthority", "old-document").put("documentGeneration", 1).put("documentRevision", 1)
                .put("createdAt", System.currentTimeMillis()).put("transferIncomplete", true).toString()).commit()
            startHolding("{corrupt")
            transfer()
            choose(); drain(); ack()
        } finally { resetHeldStore() }
    }

    @Test fun aSlowOpenedWriteSurvivesActivityReplacementAndItsReceiptRetiresExactlyOnce() {
        transfer()
        val opened = CountDownLatch(1)
        val release = CountDownLatch(1).also { gate = it }
        beforeOpen = { mode -> if (mode == "rwt") {
            opened.countDown()
            check(release.await(10, TimeUnit.SECONDS))
        } }
        choose()
        assertTrue("the real provider open was reached", opened.await(10, TimeUnit.SECONDS))
        assertFalse("a write already opening cannot promise cancellation", documents.cancelTransfer("lifecycle").getBoolean("cancelled"))
        controller.pause().stop().destroy()
        controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume()
        documents = ReflectionHelpers.getField(controller.get(), "documents")
        release.countDown()
        drain()
        assertArrayEquals(intended, target.readBytes())
        assertEquals("confirmed", receipt().getString("status"))
        assertTrue(receipt().getBoolean("verified"))
        assertEquals(1, opens.count { it != "r" })
        assertTrue(documents.acknowledgeSaveEvent("lifecycle", "0".repeat(64)))
        assertEquals("an unrelated ACK cannot consume the real result", 1, documents.pendingSaveEventMessages().size)
        ack()
        controller.pause().stop().destroy()
        start()
        assertTrue(documents.pendingSaveEventMessages().isEmpty())
        assertEquals("replacement cannot replay the completed provider write", 1, opens.count { it != "r" })
    }

    @Test fun aTimedOutDestructiveOpenKeepsBothLocalCopiesAndNeverStartsRollback() {
        transfer()
        val opened = CountDownLatch(1)
        val release = CountDownLatch(1).also { gate = it }
        beforeOpen = { mode -> if (mode == "rwt") {
            opened.countDown()
            while (release.count > 0) try { release.await() } catch (_: InterruptedException) {}
        } }
        choose(); assertTrue(opened.await(3, TimeUnit.SECONDS))
        ReflectionHelpers.getField<ExecutorService>(documents, "ioExecutor").submit {}.get(15, TimeUnit.SECONDS)
        ShadowLooper.idleMainLooper()
        assertEquals("failed", receipt().getString("status"))
        assertTrue(receipt().getString("error").contains("provider"))
        assertFalse(receipt().getBoolean("verified"))
        assertEquals(1, opens.count { it != "r" })
        assertTrue(documents.hasSaveRecovery())
        val prefs = controller.get().getSharedPreferences(RapierState.STORE, android.content.Context.MODE_PRIVATE)
        val kept = org.json.JSONArray(prefs.getString(RapierState.PENDING_SAVE_RECOVERY, null)).getJSONObject(0)
        fun retainedWords() {
            assertEquals(intended.size, kept.getInt("length"))
            assertEquals(digest, kept.getString("digest"))
            val staged = File(controller.get().noBackupFilesDir, "transfers/" + kept.getString("stagedPath")).readBytes()
            assertTrue(staged.size >= intended.size)
            assertArrayEquals(intended, staged.copyOfRange(0, kept.getInt("length")))
            assertArrayEquals(original, File(controller.get().noBackupFilesDir, "transfers/" + kept.getString("rollbackPath")).readBytes())
        }
        retainedWords()
        release.countDown()
        retainedWords()
    }

    @Test fun hungProviderLeavesNoUntouchedCopiesAndResolvesTimedOutWriteOnceReadable() {
        val transfers = File(controller.get().noBackupFilesDir, "transfers").apply { mkdirs() }
        val prefs = controller.get().getSharedPreferences(RapierState.STORE, android.content.Context.MODE_PRIVATE)
        val originalDigest = MessageDigest.getInstance("SHA-256").digest(original).toHex()

        transfer()
        val unfinished = ReflectionHelpers.getField<java.util.concurrent.atomic.AtomicInteger>(ProviderIO.shared, "unfinished")
        unfinished.incrementAndGet()
        try {
            choose(); drain()
        } finally {
            unfinished.decrementAndGet()
        }
        assertEquals("failed", receipt().getString("status"))
        assertTrue(receipt().getString("error").contains("provider"))
        assertFalse("an untouched save during a provider hang must not remain in recovery", documents.hasSaveRecovery())
        ack()
        assertTrue("no staged copy is left behind", transfers.listFiles().orEmpty().isEmpty())

        val staleStage = File(transfers, "rapier-transfer-stale.part").apply { writeBytes(intended) }
        prefs.edit().putString(RapierState.PENDING_SAVE_RECOVERY, org.json.JSONArray().put(
            JSONObject().put("requestId", "stale-untouched").put("targetUri", uri.toString())
                .put("stagedPath", staleStage.name).put("length", intended.size).put("digest", digest)
                .put("writeStarted", false)
        ).toString()).commit()
        documents.retryRetainedSaveRecoveries(); drain()
        assertFalse(documents.hasSaveRecovery())
        assertFalse("the untouched staged file must be deleted", staleStage.exists())

        controller.get().contentResolver.takePersistableUriPermission(
            uri, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        val startedStage = File(transfers, "rapier-transfer-timedout.part").apply { writeBytes(intended) }
        val startedRollback = File(transfers, "rapier-rollback-timedout.part").apply { writeBytes(original) }
        target.writeBytes(intended)
        prefs.edit().putString(RapierState.PENDING_SAVE_RECOVERY, org.json.JSONArray().put(
            JSONObject().put("requestId", "timed-out-commit").put("targetUri", uri.toString())
                .put("stagedPath", startedStage.name).put("length", intended.size).put("digest", digest)
                .put("rollbackPath", startedRollback.name).put("rollbackLength", original.size).put("rollbackDigest", originalDigest)
                .put("writeStarted", true)
        ).toString()).commit()
        documents.retryRetainedSaveRecoveries(); drain()
        assertFalse("a timed-out write whose target matches the staged bytes must resolve", documents.hasSaveRecovery())
        assertFalse(startedStage.exists())
        assertFalse(startedRollback.exists())

        val unknownStage = File(transfers, "rapier-transfer-unknown.part").apply { writeBytes(intended) }
        val unknownRollback = File(transfers, "rapier-rollback-unknown.part").apply { writeBytes(original) }
        target.writeBytes("outside edit\r\n".toByteArray())
        prefs.edit().putString(RapierState.PENDING_SAVE_RECOVERY, org.json.JSONArray().put(
            JSONObject().put("requestId", "timed-out-unknown").put("targetUri", uri.toString())
                .put("stagedPath", unknownStage.name).put("length", intended.size).put("digest", digest)
                .put("rollbackPath", unknownRollback.name).put("rollbackLength", original.size).put("rollbackDigest", originalDigest)
                .put("writeStarted", true)
        ).toString()).commit()
        try {
            documents.retryRetainedSaveRecoveries(); drain()
            assertTrue("an unknown-state started write stays retained", documents.hasSaveRecovery())
            assertTrue(unknownStage.exists())
            assertTrue(unknownRollback.exists())
        } finally {
            prefs.edit().remove(RapierState.PENDING_SAVE_RECOVERY).commit()
            unknownStage.delete(); unknownRollback.delete()
        }
    }

    @Test fun cancellationWhileTheSnapshotIsSlowNeverOpensTheProviderForWriting() {
        transfer()
        val opened = CountDownLatch(1)
        val release = CountDownLatch(1).also { gate = it }
        beforeOpen = { mode -> if (mode == "r") {
            opened.countDown()
            check(release.await(10, TimeUnit.SECONDS))
        } }
        choose()
        assertTrue(opened.await(10, TimeUnit.SECONDS))
        assertTrue(documents.cancelTransfer("lifecycle").getBoolean("cancelled"))
        release.countDown()
        drain()
        assertArrayEquals(original, target.readBytes())
        assertEquals(0, opens.count { it != "r" })
        assertEquals("cancelled", receipt().getString("status"))
        ack()
    }

    @Test fun revokedReadAccessKeepsOriginalBytesAndAReplayableFailure() {
        transfer()
        beforeOpen = { throw SecurityException("fixture grant revoked") }
        choose()
        drain()
        assertArrayEquals(original, target.readBytes())
        assertEquals(0, opens.count { it != "r" })
        assertEquals("failed", receipt().getString("status"))
        assertFalse(receipt().getBoolean("verified"))
        controller.pause().stop().destroy()
        start()
        assertEquals("failed", receipt().getString("status"))
        ack()
    }

    @Test fun discardedRendererTransferRetainsAResultWithoutOpeningTheDestination() {
        documents.beginTransfer(JSONObject().put("purpose", "export").put("requestId", "lifecycle")
            .put("name", "target.md").put("payloadLength", intended.size).put("payloadDigest", digest))
        controller.pause().stop().destroy()
        start()
        assertArrayEquals(original, target.readBytes())
        assertTrue(opens.isEmpty())
        assertFalse(receipt().getBoolean("verified"))
        ack()
    }

    @Test fun aRejectedAdmissionCommitNeverAcknowledgesOrOpensAProvider() {
        val preferences = controller.get().getSharedPreferences(RapierState.STORE, 0)
        val rejecting = object : SharedPreferences by preferences {
            override fun edit(): SharedPreferences.Editor {
                val editor = preferences.edit()
                return object : SharedPreferences.Editor by editor {
                    override fun putString(key: String, value: String?): SharedPreferences.Editor {
                        editor.putString(key, value)
                        return this
                    }
                    override fun remove(key: String): SharedPreferences.Editor {
                        editor.remove(key)
                        return this
                    }
                    override fun commit(): Boolean { editor.commit(); return false }
                }
            }
        }
        ReflectionHelpers.setField(documents, "prefs\$delegate", lazyOf(rejecting))
        assertThrows(IllegalStateException::class.java) {
            documents.beginTransfer(JSONObject().put("purpose", "export").put("requestId", "lifecycle")
                .put("name", "target.md").put("payloadLength", intended.size).put("payloadDigest", digest))
        }
        assertTrue("ambiguous admission retains its journal", preferences.contains(RapierState.PENDING_SAVE))
        assertTrue(opens.isEmpty())
        controller.pause().stop().destroy()
        start()
        documents.resumeRestoredPendingSave(resumeWrite = true, relaunchPicker = false)
        drain()
        assertArrayEquals(original, target.readBytes())
        assertTrue(opens.isEmpty())
        assertFalse(receipt().getBoolean("verified"))
        ack()
    }

    @Test fun aRefusedPickerCommitOnRestoredSaveAsDoesNotCrashLaunch() {
        transfer()
        controller.pause().stop().destroy()
        start()
        val preferences = controller.get().getSharedPreferences(RapierState.STORE, 0)
        var rejectCommits = true
        val gated = object : SharedPreferences by preferences {
            override fun edit(): SharedPreferences.Editor {
                val editor = preferences.edit()
                return object : SharedPreferences.Editor by editor {
                    override fun putString(key: String, value: String?): SharedPreferences.Editor {
                        editor.putString(key, value)
                        return this
                    }
                    override fun remove(key: String): SharedPreferences.Editor {
                        editor.remove(key)
                        return this
                    }
                    override fun commit(): Boolean = if (rejectCommits) false else editor.commit()
                }
            }
        }
        ReflectionHelpers.setField(documents, "prefs\$delegate", lazyOf(gated))
        val executor = ReflectionHelpers.getField<ExecutorService>(documents, "ioExecutor")
        val uncaught = java.util.concurrent.atomic.AtomicReference<Throwable?>(null)
        val previous = executor.submit<Thread.UncaughtExceptionHandler?> {
            val current = Thread.currentThread().uncaughtExceptionHandler
            Thread.currentThread().uncaughtExceptionHandler = Thread.UncaughtExceptionHandler { _, error -> uncaught.compareAndSet(null, error) }
            current
        }.get(10, TimeUnit.SECONDS)
        try {
            documents.resumeRestoredPendingSave(resumeWrite = true, relaunchPicker = true)
            drain()
            assertNull("a refused picker commit must not throw uncaught on the I/O thread", uncaught.get())
            assertTrue("restoredPending remains armed so the picker can relaunch once space returns",
                ReflectionHelpers.getField<AtomicBoolean>(documents, "restoredPending").get())

            rejectCommits = false
            documents.resumeRestoredPendingSave(resumeWrite = false, relaunchPicker = true)
            drain()
            assertNull(uncaught.get())
            choose(); drain()
            assertEquals("confirmed", receipt().getString("status"))
            ack()
        } finally {
            rejectCommits = false
            ReflectionHelpers.setField(documents, "prefs\$delegate", lazyOf(preferences))
            executor.submit { Thread.currentThread().uncaughtExceptionHandler = previous }.get(10, TimeUnit.SECONDS)
        }
    }

    @Test fun aPartialProviderOpenRollsBackOnlyItsOwnPrefix() {
        transfer()
        var interrupted = false
        beforeOpen = { mode -> if (mode == "rwt" && !interrupted) {
            interrupted = true
            target.writeBytes(intended.copyOf(3))
            throw java.io.FileNotFoundException("provider stopped after a partial side effect")
        } }
        choose()
        drain()
        assertArrayEquals(original, target.readBytes())
        assertEquals("the uncertain descriptor open cannot authorize wt", 0, opens.count { it == "wt" })
        assertEquals("failed", receipt().getString("status"))
        assertFalse(receipt().getBoolean("verified"))
        assertEquals("one interrupted open and one verified rollback", 2, opens.count { it != "r" })
        controller.pause().stop().destroy()
        start()
        assertArrayEquals(original, target.readBytes())
        assertEquals("failed", receipt().getString("status"))
        assertEquals(2, opens.count { it != "r" })
        ack()
    }

    @Test fun measuredProviderExportPreservesTheFixture() {
        val fixturePath = System.getenv("RAPIER_ANDROID_MEMORY_FIXTURE")
        assumeNotNull(fixturePath)
        val fixture = File(fixturePath!!)
        fun hash(file: File): String {
            val digest = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val buffer = ByteArray(8192)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    digest.update(buffer, 0, count)
                }
            }
            return digest.digest().toHex()
        }
        val expected = hash(fixture)
        fixture.copyTo(target, overwrite = true)
        val accepted = documents.beginTransfer(JSONObject().put("purpose", "export").put("requestId", "lifecycle")
            .put("name", "target.md").put("mime", "text/markdown")
            .put("payloadLength", fixture.length()).put("payloadDigest", expected))
        fixture.inputStream().use { input ->
            val bytes = ByteArray(NativeDocumentFrames.CHUNK)
            var sequence = 0
            while (true) {
                val count = input.read(bytes)
                if (count < 0) break
                var reply: JSONObject? = null
                documents.answerTransferFrame(NativeFrame("transfer.chunk", "lifecycle", accepted.getString("generation"),
                    JSONObject().put("requestId", "lifecycle").put("sequence", sequence++), bytes, 0, count)) {
                    reply = JSONObject(it as String)
                }
                drain()
                assertTrue(requireNotNull(reply).getJSONObject("meta").getBoolean("ok"))
            }
        }
        assertTrue(documents.finishTransfer(JSONObject().put("requestId", "lifecycle")).getBoolean("picker"))
        ShadowLooper.idleMainLooper()
        val executor = ReflectionHelpers.getField<ExecutorService>(documents, "ioExecutor")
        val allocator = ManagementFactory.getThreadMXBean() as com.sun.management.ThreadMXBean
        allocator.isThreadAllocatedMemoryEnabled = true
        val heap = ManagementFactory.getMemoryMXBean()
        System.gc()
        val initial = heap.heapMemoryUsage.used
        val peak = AtomicLong(initial)
        val sampling = AtomicBoolean(true)
        val sampler = Thread {
            while (sampling.get()) {
                peak.accumulateAndGet(heap.heapMemoryUsage.used, ::maxOf)
                Thread.sleep(1)
            }
        }.apply { isDaemon = true; start() }
        val before = executor.submit<Long> { allocator.getThreadAllocatedBytes(Thread.currentThread().id) }.get()
        try { choose(); drain() }
        finally {
            peak.accumulateAndGet(heap.heapMemoryUsage.used, ::maxOf)
            sampling.set(false)
            sampler.join()
        }
        val allocated = executor.submit<Long> { allocator.getThreadAllocatedBytes(Thread.currentThread().id) }.get() - before
        assertEquals(expected, hash(target))
        assertEquals("confirmed", receipt().getString("status"))
        assertTrue(receipt().getBoolean("verified"))
        assertEquals(1, opens.count { it != "r" })
        assertTrue(documents.acknowledgeSaveEvent("lifecycle", expected))
        assertTrue(documents.pendingSaveEventMessages().isEmpty())
        assertFalse(controller.get().getSharedPreferences(RapierState.STORE, 0).contains(RapierState.PENDING_SAVE))
        println("RAPIER_PROVIDER_MEMORY " + JSONObject().put("fixture", fixture.name)
            .put("sourceBytes", fixture.length()).put("sourceSha256", expected).put("workerAllocatedBytes", allocated)
            .put("initialHeapBytes", initial).put("observedPeakHeapBytes", peak.get())
            .put("observedHeapIncreaseBytes", peak.get() - initial).put("providerModes", opens.toString())
            .put("verifiedReceiptAcknowledged", true))
    }
}
