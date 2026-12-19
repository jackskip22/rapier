package app.rapier

import android.app.Application
import android.content.Intent
import android.net.Uri
import android.webkit.WebView
import java.io.ByteArrayInputStream
import java.io.File
import java.lang.management.ManagementFactory
import java.security.MessageDigest
import java.util.concurrent.ExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeNotNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper
import org.robolectric.util.ReflectionHelpers

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class IntakeClearTest {
    private lateinit var controller: ActivityController<MainActivity>

    @After fun close() { if (::controller.isInitialized) controller.pause().stop().destroy() }

    @Test fun coldViewIntentKeepsExactBytesBeforeThePageIsReady() {
        val uri = Uri.parse("content://intake-fixture/cold.txt")
        val source = "\uFEFFcold\r\n日本語\r\n".toByteArray(Charsets.UTF_8)
        shadowOf(RuntimeEnvironment.getApplication().contentResolver).registerInputStreamSupplier(uri) { ByteArrayInputStream(source) }
        val intent = Intent(Intent.ACTION_VIEW).setDataAndType(uri, "text/plain").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        controller = Robolectric.buildActivity(MainActivity::class.java, intent).create().start().resume()
        val documents = ReflectionHelpers.getField<RapierDocuments>(controller.get(), "documents")
        prepared(documents)
        assertFalse(ReflectionHelpers.getField<Boolean>(controller.get(), "pageReadyForNotes"))
        assertEquals("cold.txt", ReflectionHelpers.getField<String>(first(documents), "name"))
        assertEquals("text/plain", ReflectionHelpers.getField<String>(first(documents), "contentType"))
        assertTrue(source.contentEquals(bytes(first(documents))))
    }

    @Test fun warmNewViewIntentsQueueInOrderWhileThePageIsDelayed() {
        val documents = start()
        val sources = listOf("first\r\n", "\uFEFFsecond e\u0301\n", "")
        sources.forEachIndexed { index, source ->
            val uri = Uri.parse("content://intake-fixture/warm-$index.txt")
            shadowOf(controller.get().contentResolver).registerInputStreamSupplier(uri) { ByteArrayInputStream(source.toByteArray(Charsets.UTF_8)) }
            controller.newIntent(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "text/plain").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
        }
        prepared(documents)
        assertFalse(ReflectionHelpers.getField<Boolean>(controller.get(), "pageReadyForNotes"))
        sources.forEachIndexed { index, source ->
            assertEquals("warm-$index.txt", ReflectionHelpers.getField<String>(first(documents), "name"))
            assertTrue(source.toByteArray(Charsets.UTF_8).contentEquals(bytes(first(documents))))
            documents.clearDocumentIntakePayload(id(first(documents)))
        }
        assertFalse(documents.hasPendingDocumentIntake())
    }

    @Test fun anIntakeClearWithNoIdAbandonsThePendingIntake() {
        controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume()
        val activity = controller.get()
        val documents = ReflectionHelpers.getField<RapierDocuments>(activity, "documents")
        val view = WebView(activity)
        ReflectionHelpers.setField(activity, "webView", view)
        val bridge = RapierBridge(activity, view, documents, ReflectionHelpers.getField(activity, "billing"))
        ReflectionHelpers.setField(activity, "bridge", bridge)
        documents.queueTextIntake("words\n", "shared.md")
        prepared(documents)
        assertTrue(documents.hasPendingDocumentIntake())
        val replies = mutableListOf<JSONObject>()
        bridge.handleHostRequest("""{"id":"c1","operation":"intake.clear","arguments":{}}""", { replies += JSONObject(it) }, {})
        ShadowLooper.idleMainLooper()
        assertEquals("the clear is answered ok", true, replies.single().optBoolean("ok"))
        assertFalse("nothing is left pending", documents.hasPendingDocumentIntake())
    }

    private fun start(): RapierDocuments {
        controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume()
        val documents = ReflectionHelpers.getField<RapierDocuments>(controller.get(), "documents")
        prepared(documents)
        return documents
    }

    private fun prepared(documents: RapierDocuments) {
        ReflectionHelpers.getField<ExecutorService>(documents, "intakeExecutor").submit {}.get(10, TimeUnit.SECONDS)
        ShadowLooper.idleMainLooper()
    }

    private fun first(documents: RapierDocuments): Any = ReflectionHelpers.getField(documents, "pendingIntake")

    @Test fun keyboardImageKeepsBinaryUntilAcknowledgedAndReleasesItsGrantAfterStaging() {
        val documents = start()
        val uri = Uri.parse("content://intake-fixture/keyboard.gif")
        val original = ByteArray(130_123) { (it * 191).toByte() }
        shadowOf(controller.get().contentResolver).registerInputStreamSupplier(uri) { ByteArrayInputStream(original) }
        var released = false
        val token = java.util.UUID.randomUUID().toString()
        assertTrue(documents.queueClipboardIntake(android.content.ClipData.Item(uri), "image/gif", false, token) { released = true })
        prepared(documents)
        val request = first(documents)
        assertTrue(released)
        assertEquals("clipboard", ReflectionHelpers.getField<String>(request, "purpose"))
        assertEquals(token, ReflectionHelpers.getField<String>(request, "pasteToken"))
        assertTrue(original.contentEquals(bytes(request)))
        val stage = ReflectionHelpers.getField<File>(request, "stagedFile")
        assertTrue(stage.isFile)
        documents.clearDocumentIntakePayload(id(request))
        assertFalse(stage.exists())
        assertFalse(documents.hasPendingDocumentIntake())
    }

    @Test fun keyboardRichClipNeverRestoresAsAnOpenedDocumentAfterProcessDeath() {
        val documents = start()
        val html = "<p>日本語 <strong>exact</strong>\r\n</p>"
        val token = java.util.UUID.randomUUID().toString()
        assertTrue(documents.queueClipboardIntake(android.content.ClipData.Item("plain fallback", html), "text/html", false, token) {})
        prepared(documents)
        assertTrue(html.toByteArray().contentEquals(bytes(first(documents))))
        val stage = ReflectionHelpers.getField<File>(first(documents), "stagedFile")
        val restored = RapierDocuments(controller.get())
        try {
            prepared(restored)
            assertFalse(restored.hasPendingDocumentIntake())
            assertFalse(stage.exists())
        } finally { restored.destroy() }
    }
    private fun id(request: Any): Long = ReflectionHelpers.getField(request, "id")
    private fun bytes(request: Any): ByteArray = ReflectionHelpers.getField<File>(request, "stagedFile").readBytes()

    @Test fun sharedTextKeepsExactEncodingAcrossBufferBoundaries() {
        val documents = start()
        val text = "\uFEFF" + "x".repeat(65_534) + "\uD83E\uDD8A\r\n日本語 e\u0301\u0000\uD800end"
        documents.queueTextIntake(text, "encoding.txt")
        prepared(documents)
        assertTrue(text.toByteArray(Charsets.UTF_8).contentEquals(bytes(first(documents))))
        controller.pause().stop().destroy()
        val restored = start()
        assertTrue(text.toByteArray(Charsets.UTF_8).contentEquals(bytes(first(restored))))
    }

    @Test fun anOversizeEncodedShareKeepsEarlierCustodyAndCleansItsOwnStage() {
        val documents = start()
        documents.queueTextIntake("earlier\r\n", "earlier.txt")
        prepared(documents)
        val retained = ReflectionHelpers.getField<File>(first(documents), "stagedFile")
        documents.queueTextIntake("日".repeat(64 * 1024 * 1024 / 3 + 1), "oversize.txt")
        prepared(documents)
        assertEquals("earlier\r\n", retained.readText())
        assertEquals(listOf(retained.name), retained.parentFile!!.listFiles()!!.map { it.name }.sorted())
        documents.clearDocumentIntakePayload(id(first(documents)))
        assertFalse(documents.hasPendingDocumentIntake())
    }

    @Test fun measuredSharedTextIntakePreservesBytes() {
        val fixturePath = System.getenv("RAPIER_ANDROID_MEMORY_FIXTURE")
        assumeNotNull(fixturePath)
        val fixture = File(fixturePath!!)
        val text = fixture.readText(Charsets.UTF_8)
        val documents = start()
        documents.queueTextIntake("warmup", "warmup.txt")
        prepared(documents)
        documents.clearDocumentIntakePayload(id(first(documents)))
        prepared(documents)
        val executor = ReflectionHelpers.getField<ExecutorService>(documents, "intakeExecutor")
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
        try {
            documents.queueTextIntake(text, fixture.name)
            prepared(documents)
        } finally {
            peak.accumulateAndGet(heap.heapMemoryUsage.used, ::maxOf)
            sampling.set(false)
            sampler.join()
        }
        val after = executor.submit<Long> { allocator.getThreadAllocatedBytes(Thread.currentThread().id) }.get()
        val retained = ReflectionHelpers.getField<File>(first(documents), "stagedFile")
        val measured = JSONObject().put("fixture", fixture.name).put("sourceBytes", fixture.length())
            .put("stagedBytes", retained.length()).put("workerAllocatedBytes", after - before)
            .put("initialHeapBytes", initial).put("observedPeakHeapBytes", peak.get())
            .put("observedHeapIncreaseBytes", peak.get() - initial)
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
            return digest.digest().joinToString("") { "%02x".format(it) }
        }
        val expected = hash(fixture)
        assertEquals(expected, hash(retained))
        measured.put("sourceSha256", expected)
        controller.pause().stop().destroy()
        val restored = start()
        assertEquals(expected, hash(ReflectionHelpers.getField(first(restored), "stagedFile")))
        restored.clearDocumentIntakePayload(id(first(restored)))
        assertFalse(retained.exists())
        measured.put("activityRestart", "exact bytes").put("cleanup", "released after explicit clear")
        println("RAPIER_INTAKE_MEMORY $measured")
    }

    @Test fun unreadableJournalDoesNotLetNewIntakeOverwriteRetainedBytes() {
        var documents = start()
        documents.queueTextIntake("retained\r\n", "retained.txt")
        prepared(documents)
        val retained = ReflectionHelpers.getField<File>(first(documents), "stagedFile")
        controller.get().getSharedPreferences(RapierState.STORE, 0).edit()
            .putString(RapierState.PENDING_INTAKE, "{broken").commit()
        controller.pause().stop().destroy()
        documents = start()
        documents.queueTextIntake("replacement", "replacement.txt")
        prepared(documents)
        assertEquals("retained\r\n", retained.readText())
    }

    @Test fun anExistingDestinationIsNotOwnedByANewIntake() {
        val documents = start()
        documents.queueTextIntake("retained", "retained.txt")
        prepared(documents)
        val retained = ReflectionHelpers.getField<File>(first(documents), "stagedFile")
        ReflectionHelpers.getField<java.util.concurrent.atomic.AtomicLong>(documents, "intakeIds").set(0L)
        documents.queueTextIntake("replacement", "replacement.txt")
        prepared(documents)
        assertEquals("retained", retained.readText())
    }

    @Test fun anExistingTemporaryStageIsNotOwnedByANewIntake() {
        val documents = start()
        val directory = ReflectionHelpers.callInstanceMethod<File>(documents, "intakeStageDirectory")
        val retained = File(directory, "intake-1.body.tmp")
        retained.writeText("retained temporary bytes")
        documents.queueTextIntake("replacement", "replacement.txt")
        prepared(documents)
        assertEquals("retained temporary bytes", retained.readText())
        assertFalse(File(directory, "intake-1.body").exists())
    }

    @Test fun exhaustedIdsDoNotReuseAWaitingIntakesStage() {
        val documents = start()
        documents.queueTextIntake("retained", "retained.txt")
        prepared(documents)
        val retained = ReflectionHelpers.getField<File>(first(documents), "stagedFile")
        ReflectionHelpers.getField<java.util.concurrent.atomic.AtomicLong>(documents, "intakeIds").set(Long.MAX_VALUE)
        documents.queueTextIntake("replacement", "replacement.txt")
        prepared(documents)
        assertEquals("retained", retained.readText())
    }

    @Test fun delayedArrivalsKeepTheirBytesAndStaleAcknowledgementCannotClearTheNextFile() {
        val documents = start()
        val bodies = listOf("\uFEFFA\r\n", "日本語 e\u0301\n", "")
        bodies.forEachIndexed { index, text -> documents.queueTextIntake(text, "file-$index.txt") }
        prepared(documents)
        var previous = 0L
        bodies.forEachIndexed { index, text ->
            val request = first(documents)
            assertEquals("file-$index.txt", ReflectionHelpers.getField<String>(request, "name"))
            assertTrue(text.toByteArray(Charsets.UTF_8).contentEquals(bytes(request)))
            if (previous > 0) {
                documents.clearDocumentIntakePayload(previous)
                assertEquals(id(request), id(first(documents)))
            }
            previous = id(request)
            documents.clearDocumentIntakePayload(previous)
        }
        assertFalse(documents.hasPendingDocumentIntake())
    }

    @Test fun activityRestartRetainsEveryWaitingFileInArrivalOrder() {
        var documents = start()
        documents.queueTextIntake("first\r\n", "first.txt")
        documents.queueTextIntake("\uFEFFsecond\n", "second.txt")
        prepared(documents)
        controller.pause().stop().destroy()
        documents = start()
        assertEquals("first.txt", ReflectionHelpers.getField<String>(first(documents), "name"))
        assertTrue("first\r\n".toByteArray().contentEquals(bytes(first(documents))))
        documents.clearDocumentIntakePayload(0)
        assertEquals("second.txt", ReflectionHelpers.getField<String>(first(documents), "name"))
        assertTrue("\uFEFFsecond\n".toByteArray().contentEquals(bytes(first(documents))))
        documents.clearDocumentIntakePayload(0)
        assertFalse(documents.hasPendingDocumentIntake())
    }

    @Test fun anUnresponsiveProviderTimesOutOffMainAndKeepsWaitingWords() {
        val documents = start()
        documents.queueTextIntake("kept\r\n日本語", "kept.txt")
        prepared(documents)
        val kept = id(first(documents))
        val uri = Uri.parse("content://intake-fixture/never.txt")
        val entered = java.util.concurrent.CountDownLatch(1)
        val release = java.util.concurrent.CountDownLatch(1)
        val readOnMain = AtomicBoolean(false)
        shadowOf(controller.get().contentResolver).registerInputStreamSupplier(uri) {
            object : ByteArrayInputStream(byteArrayOf(1)) {
                override fun read(bytes: ByteArray, offset: Int, length: Int): Int {
                    readOnMain.set(android.os.Looper.myLooper() == android.os.Looper.getMainLooper())
                    entered.countDown()
                    while (release.count > 0) try { release.await() } catch (_: InterruptedException) {}
                    return -1
                }
            }
        }
        val start = System.nanoTime()
        documents.queueUriIntake(uri, transient = true, mimeHint = "text/plain")
        val admittedNs = System.nanoTime() - start
        try {
            assertTrue(entered.await(3, TimeUnit.SECONDS))
            ReflectionHelpers.getField<ExecutorService>(documents, "intakeExecutor").submit {}.get(15, TimeUnit.SECONDS)
            ShadowLooper.idleMainLooper()
            assertFalse(readOnMain.get())
            assertEquals(kept, id(first(documents)))
            assertEquals("kept\r\n日本語", bytes(first(documents)).toString(Charsets.UTF_8))
            assertTrue(org.robolectric.shadows.ShadowToast.getTextOfLatestToast().toString().contains("provider"))
            println("ANDROID_INTAKE " + JSONObject().put("mainAdmissionNs", admittedNs)
                .put("providerReadsOnMain", 0).put("deadlineElapsedMs", TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start)))
        } finally { release.countDown() }
    }

    @Test fun failedProviderReadAndQueuePressurePreserveAlreadyWaitingInput() {
        val documents = start()
        documents.queueTextIntake("kept", "kept.txt")
        prepared(documents)
        val kept = id(first(documents))
        documents.queueUriIntake(Uri.parse("content://missing-provider/not-a-file"), transient = true)
        prepared(documents)
        assertEquals(kept, id(first(documents)))
        assertEquals("kept", bytes(first(documents)).toString(Charsets.UTF_8))
        repeat(16) { documents.queueTextIntake("next-$it", "next-$it.txt") }
        prepared(documents)
        assertEquals(kept, id(first(documents)))
        var count = 0
        while (documents.hasPendingDocumentIntake()) {
            documents.clearDocumentIntakePayload(id(first(documents)))
            count++
            assertTrue(count <= 16)
        }
        assertEquals(16, count)
    }

    @Test fun transientProviderBytesAndTypeSurviveLossOfTheProviderAndRestart() {
        var documents = start()
        val uri = Uri.parse("content://intake-fixture/exact.txt")
        val source = byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte(), 65, 13, 10)
        shadowOf(controller.get().contentResolver).registerInputStreamSupplier(uri) { ByteArrayInputStream(source) }
        documents.queueUriIntake(uri, transient = true, mimeHint = "text/plain")
        prepared(documents)
        assertTrue(source.contentEquals(bytes(first(documents))))
        assertEquals("text/plain", ReflectionHelpers.getField<String>(first(documents), "contentType"))
        controller.pause().stop().destroy()
        documents = start()
        assertTrue(source.contentEquals(bytes(first(documents))))
        assertEquals("exact.txt", ReflectionHelpers.getField<String>(first(documents), "name"))
        assertEquals("text/plain", ReflectionHelpers.getField<String>(first(documents), "contentType"))
    }

    @Test fun openRasterWithItsMimeOrGenericProviderTypeStreamsExactBinaryBytes() {
        val documents = start()
        val source = ByteArray(NativeDocumentFrames.CHUNK + 31) { (it * 29).toByte() }
        for ((index, type) in listOf("image/openraster", "application/octet-stream", "application/zip").withIndex()) {
            val uri = Uri.parse("content://intake-fixture/layers-$index.ORA")
            shadowOf(controller.get().contentResolver).registerInputStreamSupplier(uri) { ByteArrayInputStream(source) }
            documents.queueUriIntake(uri, transient = true, mimeHint = type)
            prepared(documents)
            var begin: JSONObject? = null
            var end: JSONObject? = null
            val output = java.io.ByteArrayOutputStream()
            val proxy = object : androidx.webkit.JavaScriptReplyProxy() {
                private fun chunk(frame: NativeFrame) {
                    output.write(frame.bytes, frame.from, frame.to - frame.from)
                    val answer = JSONObject().put("v", NativeTransport.VERSION).put("op", "intake.chunk")
                        .put("requestId", frame.requestId).put("generation", frame.generation)
                        .put("meta", JSONObject().put("ok", true).put("result", JSONObject().put("sequence", frame.meta.getInt("sequence"))))
                    documents.onNativeIntakeMessage(answer.toString(), this)
                }
                override fun postMessage(message: String) {
                    val frame = openNativeFrame(null, message, NativeDocumentFrames.CHUNK)
                    if (frame != null) { chunk(frame); return }
                    val value = JSONObject(message)
                    if (value.optString("type") == "begin") begin = value
                    if (value.optString("type") == "end") end = value
                }
                override fun postMessage(arrayBuffer: ByteArray) { chunk(requireNotNull(openNativeFrame(arrayBuffer, null, NativeDocumentFrames.CHUNK))) }
                override fun executeJavaScript(script: String, receiver: androidx.webkit.WebViewOutcomeReceiver<String, androidx.webkit.JavaScriptExecutionException>?) { error("No frame script") }
            }
            documents.setNativeIntakeMessagingSupported(true)
            documents.onNativeIntakeMessage(JSONObject().put("type", "ready").put("session", "ora-$index").toString(), proxy)
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
            while (end == null && System.nanoTime() < deadline) { ShadowLooper.idleMainLooper(); Thread.sleep(2) }
            assertTrue("OpenRaster uses the binary import route", begin?.optBoolean("binary") == true)
            assertEquals("image/openraster", begin?.optString("contentType"))
            assertTrue("all exact bytes crossed the acknowledged seam", source.contentEquals(output.toByteArray()))
            assertTrue("the entire stream finished", end != null)
            prepared(documents)
            documents.clearDocumentIntakePayload(id(first(documents)))
            documents.detachRendererIntake()
        }
    }

    @Test fun aReadGrantOnlyFileFromAnotherAppIsNeverBoundForWriting() {
        val documents = start()
        val uri = Uri.parse("content://intake-fixture/from-files.md")
        documents.queueUriIntake(uri, grantedFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION, mimeHint = "text/markdown")
        prepared(documents)
        assertFalse("a read grant is not durable write access", documents.hasDurableUriAccess(uri))
        assertFalse("a read-only file cannot be bound for writing",
            documents.bindDocumentAuthority(uri.toString(), "read-only-file", "sha256:" + "0".repeat(64) + ":12"))
    }

    @Test fun twoArrivalsOfOneUriKeepTheGrantUntilTheLastUnboundArrivalLeaves() {
        val documents = start()
        val uri = Uri.parse("content://intake-fixture/durable.txt")
        val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
        documents.queueUriIntake(uri, grantedFlags = flags, mimeHint = "text/plain")
        documents.queueUriIntake(uri, grantedFlags = flags, mimeHint = "text/plain")
        prepared(documents)
        assertTrue(documents.hasDurableUriAccess(uri))
        documents.clearDocumentIntakePayload(id(first(documents)))
        assertTrue("the queued file still owns access", documents.hasDurableUriAccess(uri))
        documents.clearDocumentIntakePayload(id(first(documents)))
        assertFalse("the unbound grant is released once no arrival owns it", documents.hasDurableUriAccess(uri))
    }

    @Test fun expiredIntakeTimestampMatchesStagingTtl() {
        val day = 24L * 60 * 60 * 1000
        assertTrue(intakeRecordExpired(0L, 5 * day, day))
        assertTrue(intakeRecordExpired(day, 2 * day + 1, day))
        assertFalse(intakeRecordExpired(day, 2 * day, day))
    }

    @Test fun sixteenExpiredOrRevokedPendingIntakesAreDroppedSoNewOpensSucceed() {
        var documents = start()
        val stageDir = ReflectionHelpers.callInstanceMethod<File>(documents, "intakeStageDirectory")
        val expiredAt = System.currentTimeMillis() - 25L * 60 * 60 * 1000
        val expiredRows = (1L..16L).map { id ->
            val body = "stale-$id"
            File(stageDir, "intake-$id.body").writeText(body)
            JSONObject().put("version", 2).put("kind", "staged").put("id", id).put("name", "old-$id.txt")
                .put("file", "intake-$id.body").put("length", body.length).put("createdAt", expiredAt)
        }
        val expiredFirst = expiredRows.first().apply { put("waiting", org.json.JSONArray(expiredRows.drop(1))) }
        val prefs = controller.get().getSharedPreferences(RapierState.STORE, 0)
        assertTrue(prefs.edit().putString(RapierState.PENDING_INTAKE, expiredFirst.toString()).commit())
        controller.pause().stop().destroy()

        documents = start()
        assertFalse("all 16 expired records must be cleared from pending_intake", prefs.contains(RapierState.PENDING_INTAKE))
        assertTrue("expired intake stage files must be pruned", stageDir.listFiles().orEmpty().isEmpty())
        documents.queueTextIntake("fresh\r\n", "fresh.txt")
        prepared(documents)
        assertTrue("new intake must succeed once expired records are dropped", documents.hasPendingDocumentIntake())
        assertEquals("fresh\r\n", bytes(first(documents)).toString(Charsets.UTF_8))
        documents.clearDocumentIntakePayload(id(first(documents)))

        val now = System.currentTimeMillis()
        val revokedRows = (101L..116L).map { id ->
            JSONObject().put("version", 2).put("kind", "uri").put("id", id).put("name", "revoked-$id.md")
                .put("uri", "content://intake-fixture/revoked-$id.md").put("baselineModes", 0)
                .put("releaseModes", 0).put("createdAt", now)
        }
        val revokedFirst = revokedRows.first().apply { put("waiting", org.json.JSONArray(revokedRows.drop(1))) }
        assertTrue(prefs.edit().putString(RapierState.PENDING_INTAKE, revokedFirst.toString()).commit())
        controller.pause().stop().destroy()

        documents = start()
        assertFalse("ungranted URI records must be cleared from pending_intake", prefs.contains(RapierState.PENDING_INTAKE))
        documents.queueTextIntake("after-uri\r\n", "after-uri.txt")
        prepared(documents)
        assertTrue(documents.hasPendingDocumentIntake())
        assertEquals("after-uri\r\n", bytes(first(documents)).toString(Charsets.UTF_8))
        documents.clearDocumentIntakePayload(id(first(documents)))
    }
}
