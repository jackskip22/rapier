package app.rapier.sync

import java.io.File
import java.nio.file.Files
import java.util.concurrent.CountDownLatch
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class PlainOutboxTest {
    private val root = Files.createTempDirectory("rapier-outbox-test-").toFile()
    private val destinations = PlainDestinations(File(root, "places"))
    private val destination = destinations.approve("webdav", "fixture", "Notes", true, true, "a".repeat(32))
    private val store = MemoryStore()
    private val verbs = PlainVerbs(destinations) { store }
    private fun queue(durability: FileDurability = Durable.JVM) = PlainOutbox(File(root, "outbox"), durability = durability)
    private fun put(queue: PlainOutbox, operationId: String = "1".repeat(32), name: String = "Note.md", area: String = "notes",
        bytes: ByteArray = BODY, ifRev: String? = null, op: String = "put") = queue.enqueue(operationId, destination, area, name, op,
        bytes.size.toLong(), SyncPolicy.digest(bytes), ifRev == null, ifRev, bytes.inputStream()) {}
    private fun stage(queue: PlainOutbox, operationId: String, index: Int, count: Int, name: String = "Note.md", area: String = "notes",
        bytes: ByteArray = BODY, ifRev: String? = null, batchId: String = "e".repeat(32), dependencies: List<PlainOutbox.Dependency> = emptyList()) =
        queue.stage(operationId, destination, area, name, "put", bytes.size.toLong(), SyncPolicy.digest(bytes), ifRev == null, ifRev,
            batchId, index, count, dependencies, bytes.inputStream()) {}
    @After fun cleanup() { root.deleteRecursively() }

    @Test fun interleavedQueuesKeepIndependentDirectoryFailurePolicies() {
        val host = Durable.JVM
        val healthyCalls = mutableListOf<File>(); val failedCalls = mutableListOf<File>()
        val healthy = queue(FileDurability { directory -> healthyCalls += directory; host.syncDirectory(directory) })
        val failedRoot = File(root, "failed-outbox")
        val failed = PlainOutbox(failedRoot, durability = FileDurability { directory ->
            failedCalls += directory; host.syncDirectory(directory)
            throw Refusal("STORAGE", "Only this queue has a failed directory barrier.")
        })
        val healthyRow = try { put(healthy) } catch (error: Exception) {
            throw AssertionError("AS604_DURABILITY_INSTANCE_ISOLATION", error)
        }
        assertEquals("queued", healthyRow.state)
        assertTrue(failedCalls.isEmpty())
        assertEquals("STORAGE", assertThrows(Refusal::class.java) { put(failed) }.code)
        assertArrayEquals(BODY, healthy.readBody(destination, healthyRow.operationId).body.readBytes())
        val healthyLater = PlainOutbox(File(root, "later-outbox"), durability = FileDurability { host.syncDirectory(it) })
        assertEquals("queued", put(healthyLater, "2".repeat(32), "Later.md").state)
        val failuresBefore = failedCalls.size
        assertEquals("STORAGE", assertThrows(Refusal::class.java) { put(failed) }.code)
        assertTrue("AS604_DURABILITY_FAILURE_NOT_DISABLED", failedCalls.size > failuresBefore)
        assertEquals(1, healthy.drain(verbs, { true }).verified)
        assertArrayEquals(BODY, store.values.getValue("notes/Note.md").bytes)
        assertTrue(healthyCalls.all { it.toPath().startsWith(File(root, "outbox").toPath()) })
        assertTrue(failedCalls.all { it.toPath().startsWith(failedRoot.toPath()) })
    }

    @Test fun queuedOriginalAndConditionSurviveNewProcessOwner() {
        put(queue(), ifRev = "before")
        val restarted = queue()
        val row = restarted.rows(destination).single()
        assertEquals("queued", row.state); assertEquals("before", row.ifRev)
        assertArrayEquals(BODY, restarted.readBody(destination, row.operationId).body.readBytes())
        assertEquals(0, store.puts)
    }
    @Test fun conflictKeepsOriginalAndNeverAutomaticallyRetriesIt() {
        store.values["notes/Note.md"] = PlainRead("someone else's words".toByteArray(), "new")
        val q = queue(); put(q, ifRev = "old")
        assertEquals(1, q.drain(verbs, { true }).held)
        val held = q.rows(destination).single(); assertEquals("held", held.state)
        assertArrayEquals(BODY, q.readBody(destination, held.operationId).body.readBytes())
        val calls = store.gets + store.puts
        queue().drain(verbs, { true })
        assertEquals(calls, store.gets + store.puts)
        assertEquals("someone else's words", String(store.values.getValue("notes/Note.md").bytes))
    }
    @Test fun changedDestinationHoldsOriginalAndBlocksLaterWritesWithoutRetry() {
        val q = queue(); put(q)
        var reads = 0
        val changed = object : PlainStore by store {
            override fun get(area: String, name: String): PlainRead? {
                reads++; throw Refusal("AUTHORITY", "The connected destination changed.")
            }
        }
        val guarded = PlainVerbs(destinations) { changed }
        val result = q.drain(guarded, { true })
        assertEquals("AS604_AUTHORITY_HELD", 1, result.held); assertFalse(result.retry)
        assertEquals("AUTHORITY", q.rows(destination).single().code)
        assertArrayEquals(BODY, q.readBody(destination, "1".repeat(32)).body.readBytes())
        stage(q, "2".repeat(32), 0, 1, "Later.md")
        assertEquals("BUSY", assertThrows(Refusal::class.java) { q.commitBatch(destination, "e".repeat(32), listOf("2".repeat(32))) }.code)
        val before = reads
        val next = queue().drain(guarded, { true })
        assertEquals(0, next.verified); assertFalse(next.retry)
        assertEquals(before, reads); assertEquals(0, store.puts + store.removes)
        assertEquals(listOf("held", "staged"), queue().rows(destination).map { it.state })
    }
    @Test fun revokedEntitlementReadsNoQueuedContentOrRemoteData() {
        val q = queue(); put(q)
        val receipt = File(root, "outbox/receipts/" + "1".repeat(32)).apply { writeText("damaged fixture") }
        val failure = assertThrows(Refusal::class.java) { q.drain(verbs, { false }) }
        assertEquals("PRO_REQUIRED", failure.code); assertEquals(0, store.gets + store.puts)
        assertEquals("damaged fixture", receipt.readText())
    }
    @Test fun lostUploadAcknowledgementReadsBackWithoutAnotherPut() {
        val q = queue(); put(q)
        store.afterPut = { throw java.io.IOException("reply lost after the provider committed") }
        assertTrue(q.drain(verbs, { true }).retry)
        assertEquals("queued", q.rows(destination).single().state)
        store.afterPut = {}
        assertEquals(1, queue().drain(verbs, { true }).verified)
        assertEquals(1, store.puts)
        assertArrayEquals(BODY, queue().readBody(destination, "1".repeat(32)).body.readBytes())
    }
    @Test fun revocationDuringUploadKeepsOutcomeForLaterReadback() {
        val q = queue(); put(q); var entitled = true
        store.afterPut = { entitled = false }
        assertEquals("PRO_REQUIRED", assertThrows(Refusal::class.java) { q.drain(verbs, { entitled }) }.code)
        assertEquals("queued", q.rows(destination).single().state)
        entitled = true; store.afterPut = {}
        assertEquals(1, queue().drain(verbs, { entitled }).verified); assertEquals(1, store.puts)
    }
    @Test fun revocationBetweenProviderRequestsStopsBeforeTheWrite() {
        val q = queue(); put(q)
        var entitled = true; var revokeOnProbe = true; var remote: ByteArray? = null
        val requests = ArrayList<String>()
        val http = PlainHttp(object : Exchange {
            override fun abort() {}
            override fun send(request: Exchange.Request, sink: java.io.OutputStream, maxBytes: Long): Exchange.Response {
                request.admission?.invoke(); requests.add(request.method)
                when (request.method) {
                    "HEAD" -> if (revokeOnProbe) entitled = false
                    "PUT" -> remote = request.bodyBytes!!.copyOf()
                }
                val bytes = if (request.method == "GET") remote ?: ByteArray(0) else ByteArray(0)
                sink.write(bytes)
                return Exchange.Response(if (request.method == "GET" && remote == null) 404 else 200, emptyMap(), bytes.size.toLong())
            }
        }, "Fixture provider")
        val provider = object : PlainStore {
    override fun markers() = listOf(PlainRead(("a".repeat(32) + "\n").toByteArray(), "marker"))
    override fun markerRows() = listOf(PlainFile(SyncProtocol.PLAIN_MARKER, "marker", 33))

            override fun <T> withAdmission(admission: () -> Unit, action: () -> T) = http.withAdmission(admission, action)
            override fun list(area: String) = emptyList<PlainFile>()
            override fun get(area: String, name: String): PlainRead? = http.send("GET", "https://fixture/Note.md", emptyList()).let {
                if (it.status == 404) null else PlainRead(it.bytes, "r1")
            }
            override fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): String {
                http.send("HEAD", "https://fixture/", emptyList())
                beforeWrite()
                http.send("PUT", "https://fixture/Note.md", emptyList(), bytes)
                return "r1"
            }
            override fun remove(area: String, name: String, ifRev: String, beforeWrite: () -> Unit) = error("not used")
        }
        val steps = PlainVerbs(destinations) { provider }
        assertEquals("PRO_REQUIRED", assertThrows(Refusal::class.java) { q.drain(steps, { entitled }) }.code)
        assertEquals(listOf("GET", "HEAD"), requests); assertNull(remote)
        assertEquals("queued", q.rows(destination).single().state)
        assertArrayEquals(BODY, q.readBody(destination, "1".repeat(32)).body.readBytes())
        entitled = true; revokeOnProbe = false
        assertEquals(1, q.drain(steps, { entitled }).verified)
        assertEquals(1, requests.count { it == "PUT" }); assertArrayEquals(BODY, remote)
    }
    @Test fun revokedOwnerStopsEveryProviderBeforeCredentialOrRefreshAccess() {
        var entitled = true; var secrets = 0; var requests = 0
        val exchange = object : Exchange {
            override fun abort() {}
            override fun send(request: Exchange.Request, sink: java.io.OutputStream, maxBytes: Long): Exchange.Response {
                requests++; error("A revoked owner must not reach the exchange")
            }
        }
        val bearer = { secrets++; "fixture-access-token" }
        val providers = listOf(
            DropboxPlainStore("Notes", bearer, exchange),
            WebDavPlainStore("https://fixture.test/dav/", "Notes", { secrets++; WebDavCredential.of("fixture", "fixture") }, exchange),
            S3PlainStore("https://s3.fixture.test", "bucket", "us-east-1", "Notes", { secrets++; S3Key("fixture", "fixture") }, exchange),
            OneDrivePlainStore("Notes", bearer, exchange),
            DrivePlainStore("Notes", bearer, exchange),
        )
        for (provider in providers) {
            entitled = true
            val refusal = assertThrows(Refusal::class.java) {
                provider.withAdmission({ if (!entitled) throw Refusal("PRO_REQUIRED", "fixture revoked") }) {
                    entitled = false
                    provider.list("notes")
                }
            }
            assertEquals(provider.javaClass.simpleName, "PRO_REQUIRED", refusal.code)
            assertEquals(provider.javaClass.simpleName, 0, secrets); assertEquals(0, requests)
        }
    }
    @Test fun acknowledgementTombstonePreventsReuploadAfterAnIpcReplyIsLost() {
        val q = queue(); put(q); q.drain(verbs, { true })
        q.acknowledge(destination, "1".repeat(32), SyncPolicy.digest(BODY), "verified")
        val restarted = queue(); assertEquals("acknowledged", put(restarted).state)
        restarted.drain(verbs, { true }); assertEquals(1, store.puts)
        assertEquals("NOT_FOUND", assertThrows(Refusal::class.java) { restarted.readBody(destination, "1".repeat(32)) }.code)
        assertEquals("CONFLICT", assertThrows(Refusal::class.java) { put(restarted, bytes = "different".toByteArray()) }.code)
    }
    @Test fun declaredMediaThenNotesOrderDoesNotDependOnAreaOrRandomIds() {
        val q = queue(); val ids = listOf("f".repeat(32), "0".repeat(32), "1".repeat(32))
        stage(q, ids[0], 0, 3, "Picture.png", "attachments")
        stage(q, ids[1], 1, 3, "First.md")
        stage(q, ids[2], 2, 3, "Second.md")
        q.commitBatch(destination, "e".repeat(32), ids)
        assertEquals(3, q.drain(verbs, { true }).verified)
        assertEquals("AS604_BATCH_CORE_ORDER", listOf("attachments/Picture.png", "notes/First.md", "notes/Second.md"), store.order)
    }
    @Test fun aWorkerBatchYieldsAfterOneFileAndKeepsTheNextFileQueued() {
        val q = queue()
        stage(q, "1".repeat(32), 0, 2, "First.md")
        stage(q, "2".repeat(32), 1, 2, "Second.md")
        q.commitBatch(destination, "e".repeat(32), listOf("1".repeat(32), "2".repeat(32)))
        assertEquals(1, q.drain(verbs, { true }, maxFiles = 1).verified)
        assertEquals(listOf("verified", "queued"), q.rows(destination).map { it.state })
        assertEquals(1, q.drain(verbs, { true }, maxFiles = 1).verified)
        assertEquals(listOf("notes/First.md", "notes/Second.md"), store.order)
    }
    @Test fun keptOriginalDoesNotUnlockTheRemainingOldBatch() {
        val q = queue()
        store.values["notes/Note.md"] = PlainRead("other".toByteArray(), "new")
        stage(q, "f".repeat(32), 0, 2, ifRev = "old")
        val second = "second local edit".toByteArray()
        stage(q, "0".repeat(32), 1, 2, bytes = second, ifRev = "new")
        q.commitBatch(destination, "e".repeat(32), listOf("f".repeat(32), "0".repeat(32)))
        q.drain(verbs, { true }); assertEquals(1, store.puts)
        assertEquals(listOf("held", "queued"), q.rows(destination).map { it.state })
        assertEquals("CONFLICT", assertThrows(Refusal::class.java) { q.acknowledge(destination, "f".repeat(32), SyncPolicy.digest(BODY), "verified") }.code)
        q.acknowledge(destination, "f".repeat(32), SyncPolicy.digest(BODY), "kept")
        assertEquals("AS604_BATCH_KEPT_BARRIER", 0, queue().drain(verbs, { true }).verified)
        assertEquals("other", String(store.values.getValue("notes/Note.md").bytes))
        q.retire(destination, "0".repeat(32), SyncPolicy.digest(second))
        q.acknowledge(destination, "0".repeat(32), SyncPolicy.digest(second), "kept")
        put(q, "2".repeat(32), bytes = second, ifRev = "new")
        assertEquals(1, q.drain(verbs, { true }).verified)
        assertEquals("second local edit", String(store.values.getValue("notes/Note.md").bytes))
    }
    @Test fun publicationGapRecoversReservedReceiptAndSelectedDestination() {
        val q = queue(FileDurability { dir ->
            Durable.JVM.syncDirectory(dir)
            if (dir == File(root, "outbox/jobs") && File(dir, "1".repeat(32)).isDirectory) throw Refusal("STORAGE", "stop after body publication")
        })
        assertEquals("STORAGE", assertThrows(Refusal::class.java) { put(q) }.code)
        val restarted = queue()
        assertEquals(destination, restarted.destination())
        assertEquals("staged", restarted.rows(destination).single().state)
        assertEquals("AS604_BATCH_BEFORE_COMMIT", 0, restarted.drain(verbs, { true }).verified)
        restarted.commitBatch(destination, "1".repeat(32), listOf("1".repeat(32)))
        assertEquals(1, restarted.drain(verbs, { true }).verified)
    }
    @Test fun explicitPauseSurvivesRestartAndKeepsEveryByte() {
        val q = queue(); put(q); q.pause()
        val restarted = queue(); assertEquals(0, restarted.drain(verbs, { true }).verified); assertEquals(0, store.gets)
        assertArrayEquals(BODY, restarted.readBody(destination, "1".repeat(32)).body.readBytes())
        restarted.resume(destination); assertEquals(1, restarted.drain(verbs, { true }).verified)
    }
    @Test fun concurrentDrainsCannotUploadOrAcknowledgeOneJobTwice() {
        val q = queue(); put(q); val start = CountDownLatch(1); val failures = java.util.concurrent.ConcurrentLinkedQueue<Throwable>()
        val threads = List(2) { Thread { try { start.await(); q.drain(verbs, { true }) } catch (error: Throwable) { failures.add(error) } }.apply { start() } }
        start.countDown(); threads.forEach { it.join(5000); assertFalse(it.isAlive) }
        assertTrue(failures.isEmpty()); assertEquals(1, store.puts); assertEquals("verified", q.rows(destination).single().state)
    }
    @Test fun incompleteDescriptorNeverPublishesAQueuedJob() {
        val q = queue()
        assertEquals("DIGEST", assertThrows(Refusal::class.java) {
            q.enqueue("1".repeat(32), destination, "notes", "Note.md", "put", BODY.size.toLong(), SyncPolicy.digest(BODY), true, null, byteArrayOf(1).inputStream()) {}
        }.code)
        assertFalse("AS604_RESERVED_SLOT_LEAK", File(root, "outbox/receipts/" + "1".repeat(32)).exists())
        assertTrue(q.rows(destination).isEmpty()); assertEquals(0, q.drain(verbs, { true }).verified)
    }
    @Test fun retirementBeforeAdmissionIsDurableAndNeverRebindsOrRevives() {
        val q = queue(); val id = "1".repeat(32); val hash = SyncPolicy.digest(BODY)
        q.retire(destination, id, hash)
        val restarted = queue()
        assertEquals("RETIRED", assertThrows(Refusal::class.java) { put(restarted) }.code)
        assertEquals("CONFLICT", assertThrows(Refusal::class.java) { restarted.retire(destination, id, "0".repeat(64)) }.code)
        restarted.acknowledge(destination, id, hash, "kept")
        assertEquals("RETIRED", assertThrows(Refusal::class.java) { put(queue()) }.code)
        assertTrue(restarted.rows(destination).isEmpty()); assertEquals(0, store.puts)
    }
    @Test fun retiredOriginalSurvivesPauseResumeAndKeepsItsReplayFenceAfterAcknowledgement() {
        val q = queue(); put(q); val id = "1".repeat(32); val hash = SyncPolicy.digest(BODY)
        q.pause(); q.retire(destination, id, hash)
        val restarted = queue(); restarted.resume(destination)
        assertEquals(0, restarted.drain(verbs, { true }).verified)
        assertEquals("retired", restarted.rows(destination).single().state)
        assertArrayEquals(BODY, restarted.readBody(destination, id).body.readBytes())
        restarted.acknowledge(destination, id, hash, "kept")
        assertEquals("RETIRED", assertThrows(Refusal::class.java) { put(queue()) }.code)
        assertEquals(0, store.puts)
    }
    @Test fun retirementCancelsAndWaitsForAnInflightTransferBeforeAcknowledging() {
        val q = queue(); put(q)
        val started = CountDownLatch(1); val release = CountDownLatch(1); val cancelled = CountDownLatch(1); val done = CountDownLatch(1)
        val failures = java.util.concurrent.ConcurrentLinkedQueue<Throwable>()
        store.beforePut = { started.countDown(); release.await(); throw Refusal("PAUSED", "fixture socket cancelled") }
        val worker = Thread { try { q.drain(verbs, { true }) } catch (error: Refusal) { if (error.code != "PAUSED") failures.add(error) } }.apply { start() }
        assertTrue(started.await(5, java.util.concurrent.TimeUnit.SECONDS))
        val retiring = Thread {
            try { q.retire(destination, "1".repeat(32), SyncPolicy.digest(BODY)) { cancelled.countDown() } }
            catch (error: Throwable) { failures.add(error) } finally { done.countDown() }
        }.apply { start() }
        try {
            assertTrue(cancelled.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertEquals(1L, done.count)
        } finally { release.countDown() }
        retiring.join(5000); worker.join(5000)
        assertFalse(retiring.isAlive); assertFalse(worker.isAlive); assertTrue(failures.isEmpty())
        assertEquals("retired", queue().rows(destination).single().state); assertEquals(0, store.puts)
    }
    @Test fun retirementWinsAgainstAdmissionAlreadyReadingItsDescriptor() {
        val id = "1".repeat(32); val hash = SyncPolicy.digest(BODY)
        val reading = CountDownLatch(1); val release = CountDownLatch(1); val fenced = CountDownLatch(1); val retired = CountDownLatch(1)
        val failures = java.util.concurrent.ConcurrentLinkedQueue<Throwable>()
        val q = queue(FileDurability { directory ->
            Durable.JVM.syncDirectory(directory); if (directory == File(root, "outbox/retired")) fenced.countDown()
        })
        val input = object : java.io.ByteArrayInputStream(BODY) {
            override fun read(bytes: ByteArray, offset: Int, length: Int): Int {
                reading.countDown(); check(release.await(5, java.util.concurrent.TimeUnit.SECONDS))
                return super.read(bytes, offset, length)
            }
        }
        val admitting = Thread {
            try {
                q.enqueue(id, destination, "notes", "Note.md", "put", BODY.size.toLong(), hash, true, null, input) {}
                failures.add(AssertionError("Retired descriptor was admitted"))
            } catch (error: Refusal) { if (error.code != "RETIRED") failures.add(error) }
        }.apply { start() }
        var retiring: Thread? = null
        try {
            assertTrue(reading.await(5, java.util.concurrent.TimeUnit.SECONDS))
            retiring = Thread { try { q.retire(destination, id, hash) } catch (error: Throwable) { failures.add(error) } finally { retired.countDown() } }.apply { start() }
            assertTrue(fenced.await(5, java.util.concurrent.TimeUnit.SECONDS))
            assertEquals(1L, retired.count)
        } finally {
            release.countDown(); admitting.join(5000); retiring?.join(5000)
        }
        assertFalse(admitting.isAlive); assertFalse(retiring!!.isAlive); assertTrue(failures.isEmpty())
        assertTrue(queue().rows(destination).isEmpty())
        assertEquals("RETIRED", assertThrows(Refusal::class.java) { put(queue()) }.code)
        assertEquals(0, store.puts)
    }

    @Test fun refusedAdmissionAndQuotaReleaseUnpublishedReservations() {
        val q = queue(); val id = "1".repeat(32); val receipt = File(root, "outbox/receipts/" + id)
        assertEquals("PAUSED", assertThrows(Refusal::class.java) {
            q.enqueue(id, destination, "notes", "Note.md", "put", BODY.size.toLong(), SyncPolicy.digest(BODY), true, null, BODY.inputStream()) {
                if (receipt.isFile) throw Refusal("PAUSED", "Canceled before publication")
            }
        }.code)
        assertFalse(receipt.exists())
        val small = PlainOutbox(File(root, "small"), 1)
        assertEquals("STORAGE", assertThrows(Refusal::class.java) { put(small) }.code)
        assertFalse(File(root, "small/receipts/" + id).exists())
        assertEquals("queued", put(q).state)
    }
    @Test fun failedEnqueueKeepsAcknowledgedFencesAndPublishedBytes() {
        val q = queue(); val acknowledged = "a".repeat(32); val queued = "b".repeat(32)
        put(q, acknowledged); q.drain(verbs, { true })
        q.acknowledge(destination, acknowledged, SyncPolicy.digest(BODY), "verified")
        val fence = File(root, "outbox/receipts/" + acknowledged).readBytes()
        put(q, queued, "Second.md")
        assertEquals("DIGEST", assertThrows(Refusal::class.java) {
            q.enqueue("c".repeat(32), destination, "notes", "Broken.md", "put", BODY.size.toLong(),
                SyncPolicy.digest(BODY), true, null, byteArrayOf(1).inputStream()) {}
        }.code)
        assertArrayEquals(fence, File(root, "outbox/receipts/" + acknowledged).readBytes())
        assertArrayEquals(BODY, q.readBody(destination, queued).body.readBytes())
        assertEquals("acknowledged", put(queue(), acknowledged).state)
        assertEquals(1, queue().drain(verbs, { true }).verified)
        assertEquals(2, store.puts)
    }
    @Test fun unreadablePublishedDirectoryCannotEraseItsReservedReceipt() {
        val jobs = File(root, "outbox/jobs"); val saved = File(root, "saved-jobs")
        val receipt = File(root, "outbox/receipts/" + "1".repeat(32)); var reserved: ByteArray? = null
        val q = queue(FileDurability { directory ->
            Durable.JVM.syncDirectory(directory)
            if (directory == jobs && File(jobs, "1".repeat(32)).isDirectory) {
                reserved = receipt.readBytes()
                Files.move(jobs.toPath(), saved.toPath())
                jobs.writeText("not a directory")
                throw Refusal("STORAGE", "Interrupted after publication")
            }
        })
        assertEquals("STORAGE", assertThrows(Refusal::class.java) { put(q) }.code)
        assertTrue("AS604_UNREADABLE_JOB_ENUMERATION", receipt.isFile)
        assertEquals("STORAGE", assertThrows(Refusal::class.java) { q.rows(destination) }.code)
        assertArrayEquals(reserved, receipt.readBytes())
        assertTrue(jobs.delete()); Files.move(saved.toPath(), jobs.toPath())
        assertEquals("staged", q.rows(destination).single().state)
        assertArrayEquals(BODY, q.readBody(destination, "1".repeat(32)).body.readBytes())
        assertEquals(0, q.drain(verbs, { true }).verified)
        q.commitBatch(destination, "1".repeat(32), listOf("1".repeat(32)))
        assertEquals(1, q.drain(verbs, { true }).verified)
    }
    @Test fun corruptPublishedBodyCannotEraseItsReservedReceipt() {
        val receipt = File(root, "outbox/receipts/" + "1".repeat(32)); var reserved: ByteArray? = null
        val q = queue(FileDurability { directory ->
            Durable.JVM.syncDirectory(directory)
            val body = File(root, "outbox/jobs/" + "1".repeat(32) + "/body")
            if (directory == File(root, "outbox/jobs") && body.isFile) {
                reserved = receipt.readBytes(); body.appendText("corrupted fixture")
                throw Refusal("STORAGE", "Interrupted after publication")
            }
        })
        assertEquals("STORAGE", assertThrows(Refusal::class.java) { put(q) }.code)
        assertEquals("STORAGE", assertThrows(Refusal::class.java) { q.rows(destination) }.code)
        assertArrayEquals(reserved, receipt.readBytes())
    }
    @Test fun lostCreateCannotReviveAFileDeletedOrRenamedElsewhere() {
        for (rename in listOf(false, true)) {
            val at = File(root, if (rename) "renamed" else "deleted"); val q = PlainOutbox(at)
            val before = store.puts
            put(q)
            store.afterPut = { throw java.io.IOException("Reply lost after commit") }
            assertTrue(q.drain(verbs, { true }).retry)
            val moved = store.values.remove("notes/Note.md")!!
            if (rename) store.values["notes/Renamed.md"] = moved
            store.afterPut = {}
            val restarted = PlainOutbox(at)
            assertEquals("AS604_UNKNOWN_SUCCESS_REPLAY", 1, restarted.drain(verbs, { true }).held)
            assertEquals("UNCONFIRMED", restarted.rows(destination).single().code)
            assertEquals(before + 1, store.puts); assertNull(store.values["notes/Note.md"])
            assertArrayEquals(BODY, restarted.readBody(destination, "1".repeat(32)).body.readBytes())
            if (rename) assertArrayEquals(BODY, store.values.getValue("notes/Renamed.md").bytes)
        }
    }
    @Test fun uncertainAttachmentNeverReplacesAnotherRevision() {
        val q = queue()
        put(q, name = "Photo.png", area = "attachments")
        store.afterPut = { throw java.io.IOException("Reply lost after commit") }
        assertTrue(q.drain(verbs, { true }).retry)
        val other = byteArrayOf(0, -1, 13, 10)
        store.values["attachments/Photo.png"] = PlainRead(other, "other")
        store.afterPut = {}
        assertEquals(1, queue().drain(verbs, { true }).held)
        assertEquals("UNCONFIRMED", queue().rows(destination).single().code)
        assertEquals(1, store.puts); assertArrayEquals(other, store.values.getValue("attachments/Photo.png").bytes)
    }
    @Test fun removalSurvivesRestartAndAcknowledgmentWithoutDeletingAReplacement() {
        store.values["notes/Note.md"] = PlainRead(BODY, "before")
        put(queue(), ifRev = "before", op = "remove")
        val restarted = queue()
        assertEquals("remove", restarted.rows(destination).single().op)
        assertEquals(1, restarted.drain(verbs, { true }).verified)
        val receipt = restarted.rows(destination).single()
        assertNull(receipt.rev); assertEquals(1, store.removes); assertEquals(0, store.puts)
        assertNull(store.values["notes/Note.md"])
        assertArrayEquals(BODY, restarted.readBody(destination, receipt.operationId).body.readBytes())
        restarted.acknowledge(destination, receipt.operationId, receipt.sha256, "verified")
        val later = "later words".toByteArray(); store.values["notes/Note.md"] = PlainRead(later, "later")
        assertEquals("acknowledged", put(queue(), ifRev = "before", op = "remove").state)
        queue().drain(verbs, { true })
        assertEquals(1, store.removes); assertArrayEquals(later, store.values.getValue("notes/Note.md").bytes)
    }
    @Test fun removalReplyLostAfterCommitReadsBackAbsenceWithoutAnotherDelete() {
        store.values["notes/Note.md"] = PlainRead(BODY, "before")
        val q = queue(); put(q, ifRev = "before", op = "remove")
        store.afterRemove = { throw java.io.IOException("Removal receipt lost") }
        assertTrue(q.drain(verbs, { true }).retry)
        store.afterRemove = {}
        assertEquals(1, queue().drain(verbs, { true }).verified)
        assertEquals(1, store.removes); assertNull(queue().rows(destination).single().rev)
    }
    @Test fun removalRefusesChangedBytesAndCreationConditions() {
        val q = queue()
        assertEquals("PROTOCOL", assertThrows(Refusal::class.java) { put(q, op = "remove") }.code)
        assertEquals("PROTOCOL", assertThrows(Refusal::class.java) { put(q, op = "rename") }.code)
        val other = "other".toByteArray(); store.values["notes/Note.md"] = PlainRead(other, "before")
        put(q, ifRev = "before", op = "remove")
        assertEquals(1, q.drain(verbs, { true }).held)
        assertEquals("CONFLICT", q.rows(destination).single().code)
        assertEquals(0, store.removes); assertArrayEquals(other, store.values.getValue("notes/Note.md").bytes)
    }

    @Test fun hasWorkTracksRunnableQueuedBatchesOnly() {
        val q = queue()
        assertFalse(q.hasWork())
        stage(q, "1".repeat(32), 0, 2, "First.md")
        stage(q, "2".repeat(32), 1, 2, "Second.md")
        assertFalse("staged private custody is not runnable before commit", q.hasWork())
        q.commitBatch(destination, "e".repeat(32), listOf("1".repeat(32), "2".repeat(32)))
        assertTrue(q.hasWork())
        q.pause()
        assertFalse("explicit pause suspends background work", q.hasWork())
        q.resume(destination)
        assertTrue(q.hasWork())
        assertEquals(1, q.drain(verbs, { true }, maxFiles = 1).verified)
        assertTrue("second file in batch still awaits upload", q.hasWork())
        assertEquals(1, q.drain(verbs, { true }, maxFiles = 1).verified)
        assertFalse("fully verified batch needs no background worker", q.hasWork())
        q.acknowledge(destination, "1".repeat(32), SyncPolicy.digest(BODY), "verified")
        q.acknowledge(destination, "2".repeat(32), SyncPolicy.digest(BODY), "verified")
        assertFalse(q.hasWork())

        store.values["notes/Conflict.md"] = PlainRead("remote".toByteArray(), "r9")
        put(q, "3".repeat(32), "Conflict.md", ifRev = "r0")
        assertTrue(q.hasWork())
        assertEquals(1, q.drain(verbs, { true }).held)
        assertFalse("held conflict original is never retried in background", q.hasWork())
    }

    @Test fun mediaDependenciesFetchOncePerPassForRemoteAndSharedNotes() {
        val pic1 = byteArrayOf(1, 2, 3, 4); val pic2 = byteArrayOf(5, 6, 7, 8, 9)
        store.values["attachments/pic1.jxl"] = PlainRead(pic1, "r1")
        store.values["attachments/pic2.jxl"] = PlainRead(pic2, "r2")
        val deps = listOf(
            PlainOutbox.Dependency("attachments", "pic1.jxl", SyncPolicy.digest(pic1), pic1.size.toLong()),
            PlainOutbox.Dependency("attachments", "pic2.jxl", SyncPolicy.digest(pic2), pic2.size.toLong()),
        )
        val q = queue()
        stage(q, "1".repeat(32), 0, 2, "First.md", dependencies = deps)
        stage(q, "2".repeat(32), 1, 2, "Second.md", dependencies = deps)
        q.commitBatch(destination, "e".repeat(32), listOf("1".repeat(32), "2".repeat(32)))
        assertEquals(2, q.drain(verbs, { true }).verified)
        assertEquals(1, store.getKeys.count { it == "attachments/pic1.jxl" })
        assertEquals(1, store.getKeys.count { it == "attachments/pic2.jxl" })
    }

    @Test fun uploadedMediaReadbackIsSharedBetweenSpoolAndOutboxAcrossWorkerSteps() {
        val pic1 = byteArrayOf(10, 20, 30, 40); val pic2 = byteArrayOf(50, 60, 70, 80, 90)
        val deps = listOf(
            PlainOutbox.Dependency("attachments", "pic1.jxl", SyncPolicy.digest(pic1), pic1.size.toLong()),
            PlainOutbox.Dependency("attachments", "pic2.jxl", SyncPolicy.digest(pic2), pic2.size.toLong()),
        )
        val ids = listOf("1".repeat(32), "2".repeat(32), "3".repeat(32))
        val q = queue()
        stage(q, ids[0], 0, 3, "pic1.jxl", "attachments", bytes = pic1)
        stage(q, ids[1], 1, 3, "pic2.jxl", "attachments", bytes = pic2)
        stage(q, ids[2], 2, 3, "Note.md", "notes", dependencies = deps)
        q.commitBatch(destination, "e".repeat(32), ids)

        verbs.beginPoll()
        repeat(3) { assertEquals(1, q.drain(verbs, { true }, maxFiles = 1).verified) }
        assertEquals(listOf("attachments/pic1.jxl", "attachments/pic2.jxl", "notes/Note.md"), store.order)
        assertEquals(2, store.getKeys.count { it == "attachments/pic1.jxl" })
        assertEquals(2, store.getKeys.count { it == "attachments/pic2.jxl" })
    }

    @Test fun storeWithInlinePutReadbackIsNotDownloadedTwiceBySpool() {
        val cfDestination = destinations.approve("cloudflare", "c".repeat(32), "Notes", true, true, "a".repeat(32))
        val workspace = "12345678-1234-1234-1234-123456789abc"
        val files = LinkedHashMap<String, Pair<ByteArray, String>>(mapOf(
            "Notes/.rapier-sync" to (("a".repeat(32) + "\n").toByteArray() to "m1")
        ))
        var seq = 1L
        val getPaths = ArrayList<String>()
        val exchange = object : Exchange {
            override fun abort() {}
            override fun send(request: Exchange.Request, sink: java.io.OutputStream, maxBytes: Long): Exchange.Response {
                request.admission?.invoke()
                val raw = java.net.URI(request.url).rawQuery.orEmpty().split('&').filter { it.isNotEmpty() }.associate {
                    java.net.URLDecoder.decode(it.substringBefore('='), "UTF-8") to java.net.URLDecoder.decode(it.substringAfter('=', ""), "UTF-8")
                }
                val wsHeader = mapOf("X-Rapier-Workspace" to workspace)
                if (raw.containsKey("prefix")) {
                    val arr = org.json.JSONArray()
                    for ((p, v) in files) if (p.startsWith(raw.getValue("prefix")))
                        arr.put(org.json.JSONObject().put("path", p).put("bytes", v.first.size).put("etag", v.second))
                    val out = org.json.JSONObject().put("files", arr).put("complete", true).put("seq", seq).toString().toByteArray()
                    sink.write(out)
                    return Exchange.Response(200, wsHeader, out.size.toLong())
                }
                val path = raw.getValue("path")
                return when (request.method) {
                    "GET" -> {
                        getPaths.add(path)
                        val row = files[path] ?: return Exchange.Response(404, wsHeader, 0)
                        sink.write(row.first)
                        Exchange.Response(200, wsHeader + ("ETag" to "\"${row.second}\""), row.first.size.toLong())
                    }
                    "PUT" -> {
                        val tag = "r${++seq}"
                        files[path] = request.bodyBytes!!.copyOf() to tag
                        Exchange.Response(200, wsHeader + ("ETag" to "\"$tag\""), 0)
                    }
                    else -> error("unexpected ${request.method}")
                }
            }
        }
        val cfStore = CloudflarePlainStore("https://rapier-sync.fixture.workers.dev", "Notes", workspace, { "fixture" }, exchange)
        val cfVerbs = PlainVerbs(destinations) { cfStore }
        val pic = byteArrayOf(7, 8, 9, 10)
        val dep = PlainOutbox.Dependency("attachments", "pic.jxl", SyncPolicy.digest(pic), pic.size.toLong())
        val q = PlainOutbox(File(root, "cf-outbox"))
        val ids = listOf("1".repeat(32), "2".repeat(32))
        q.stage(ids[0], cfDestination, "attachments", "pic.jxl", "put", pic.size.toLong(), SyncPolicy.digest(pic),
            true, null, "e".repeat(32), 0, 2, emptyList(), pic.inputStream()) {}
        q.stage(ids[1], cfDestination, "notes", "Note.md", "put", BODY.size.toLong(), SyncPolicy.digest(BODY),
            true, null, "e".repeat(32), 1, 2, listOf(dep), BODY.inputStream()) {}
        q.commitBatch(cfDestination, "e".repeat(32), ids)

        cfVerbs.beginPoll()
        assertEquals(2, q.drain(cfVerbs, { true }).verified)
        assertEquals(2, getPaths.count { it == "Notes/attachments/pic.jxl" })
        assertEquals(2, getPaths.count { it == "Notes/Note.md" })
    }

    @Test fun singlePassSpoolReadAndDirectJobLookupPreserveIntegrityChecks() {
        val spool = PlainSpool(File(root, "direct-spool"))
        val ids = List(20) { index -> (index + 1).toString(16).padStart(32, '0') }
        val jobs = ids.mapIndexed { index, id ->
            val text = "Note-$index\n".toByteArray()
            spool.stageNamed(destination, "notes", "Note-$index.md", text.size.toLong(),
                SyncPolicy.digest(text), true, null, text.inputStream(), id, "put")
        }
        assertArrayEquals("Note-7\n".toByteArray(), spool.retainedBytes(jobs[7]))
        assertEquals(jobs[7], spool.job(ids[7]))
        assertNull(spool.job("f".repeat(32)))

        File(root, "direct-spool/${ids[0]}/body").writeBytes("tampered".toByteArray())
        assertEquals(jobs[7], spool.job(ids[7]))
        assertEquals("STORAGE", assertThrows(Refusal::class.java) { spool.job(ids[0]) }.code)
        assertEquals("STORAGE", assertThrows(Refusal::class.java) { spool.retainedBytes(jobs[0]) }.code)
    }

    private class MemoryStore : PlainStore {
    override fun markers() = listOf(PlainRead(("a".repeat(32) + "\n").toByteArray(), "marker"))
    override fun markerRows() = listOf(PlainFile(SyncProtocol.PLAIN_MARKER, "marker", 33))

        val values = HashMap<String, PlainRead>(); val order = ArrayList<String>(); val getKeys = ArrayList<String>()
        var puts = 0; var gets = 0; var removes = 0; var afterRemove: () -> Unit = {}; var afterPut: () -> Unit = {}; var beforePut: () -> Unit = {}
        override fun list(area: String) = emptyList<PlainFile>()
        override fun get(area: String, name: String): PlainRead? { gets++; getKeys.add("$area/$name"); return values["$area/$name"] }
        override fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): String {
            beforePut()
            puts++; val key = "$area/$name"; val old = values[key]
            if (condition is PlainCondition.IfAbsent && old != null || condition is PlainCondition.IfRev && old?.rev != condition.rev) throw PlainConflict()
            beforeWrite()
            order.add(key); val revision = "r$puts"; values[key] = PlainRead(bytes.copyOf(), revision); afterPut(); return revision
        }
        override fun remove(area: String, name: String, ifRev: String, beforeWrite: () -> Unit): Boolean {
            val key = "$area/$name"; val current = values[key] ?: return false
            if (current.rev != ifRev) throw PlainConflict()
            beforeWrite(); removes++; values.remove(key); afterRemove(); return true
        }
    }
    companion object { val BODY = "\ufeff# Kept note\r\nα 😀 offline words\r\n".toByteArray() }
}
