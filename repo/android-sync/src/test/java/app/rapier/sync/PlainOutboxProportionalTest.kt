package app.rapier.sync

import java.io.File
import java.nio.file.Files
import java.util.Random
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PlainOutboxProportionalTest {
    private val root = Files.createTempDirectory("rapier-outbox-proportional-").toFile()
    private val destinations = PlainDestinations(File(root, "places"))
    private val destination = destinations.approve("webdav", "fixture", "Notes", true, true, "a".repeat(32))
    private val store = FastMemoryStore()
    private val verbs = PlainVerbs(destinations) { store }

    @After fun cleanup() { root.deleteRecursively() }

    private fun hexId(prefix: Int, index: Int): String = "%08x%024x".format(prefix, index)

    @Test fun stagingCohortDoesNotRehashPriorSpooledBodiesPerFile() {
        val outbox = PlainOutbox(File(root, "outbox"), durability = FileDurability {})
        val chunk = ByteArray(512 * 1024).also { Random(20261206L).nextBytes(it) }
        val hash = SyncPolicy.digest(chunk)

        val warmBatch = hexId(0x10, 0)
        val warmIds = (0 until 12).map { i ->
            val id = hexId(0x11, i)
            outbox.stage(id, destination, "attachments", "warm-$i.bin", "put",
                chunk.size.toLong(), hash, true, null, warmBatch, i, 12, emptyList(), chunk.inputStream()) {}
            id
        }
        outbox.commitBatch(destination, warmBatch, warmIds)
        assertEquals(12, outbox.drain(verbs, { true }).verified)
        for (id in warmIds) outbox.acknowledge(destination, id, hash, "verified")

        val total = 96
        val batchId = hexId(0x20, 0)
        var earlyWindowNanos = 0L
        var lateWindowNanos = 0L
        val ids = ArrayList<String>(total)
        for (i in 0 until total) {
            val id = hexId(0x21, i)
            ids.add(id)
            val t0 = System.nanoTime()
            val row = outbox.stage(id, destination, "attachments", "item-$i.bin", "put",
                chunk.size.toLong(), hash, true, null, batchId, i, total, emptyList(), chunk.inputStream()) {}
            val elapsed = System.nanoTime() - t0
            assertEquals("staged", row.state)
            if (i in 0 until 8) earlyWindowNanos += elapsed
            if (i in (total - 8) until total) lateWindowNanos += elapsed
        }
        outbox.commitBatch(destination, batchId, ids)

        assertTrue(
            "Expected late 8-file staging window (${lateWindowNanos / 1_000_000} ms) to stay proportional to early window (${earlyWindowNanos / 1_000_000} ms)",
            lateWindowNanos < earlyWindowNanos * 5L
        )
    }

    @Test fun singleNoteSaveCycleStaysProportionalAfterThousandAcknowledgedOperations() {
        val outbox = PlainOutbox(File(root, "history-outbox"), durability = FileDurability {})

        fun runSingleEditCycle(seq: Int) {
            val body = ("# Note\nRevision $seq\n").toByteArray(Charsets.UTF_8)
            val hash = SyncPolicy.digest(body)
            val opId = hexId(0x30, seq)
            val prev = store.values["notes/Active.md"]?.rev
            outbox.enqueue(opId, destination, "notes", "Active.md", "put",
                body.size.toLong(), hash, prev == null, prev, body.inputStream()) {}
            assertEquals(1, outbox.drain(verbs, { true }).verified)
            assertEquals(1, outbox.snapshot(destination).rows.size)
            outbox.acknowledge(destination, opId, hash, "verified")
            assertTrue(outbox.snapshot(destination).rows.isEmpty())
        }

        for (seq in 1..24) runSingleEditCycle(seq)

        val window = 12
        val earlyStart = System.nanoTime()
        for (seq in 25 until 25 + window) runSingleEditCycle(seq)
        val earlyNanos = System.nanoTime() - earlyStart

        for (seq in (25 + window)..1024) runSingleEditCycle(seq)

        val lateStart = System.nanoTime()
        for (seq in 1025 until 1025 + window) runSingleEditCycle(seq)
        val lateNanos = System.nanoTime() - lateStart

        assertTrue(
            "Expected 12 single-note edit cycles after 1,024 acknowledged ops (${lateNanos / 1_000_000} ms) to stay proportional to early cycles (${earlyNanos / 1_000_000} ms)",
            lateNanos < earlyNanos * 6L
        )
    }

    @Test fun aSpentDailyAllowanceStopsTheDrainWithoutRetryAndKeepsTheFileQueued() {
        val outbox = PlainOutbox(File(root, "daily-outbox"), durability = FileDurability {})
        val body = "one note".toByteArray(); val hash = SyncPolicy.digest(body); val batch = hexId(0x30, 0); val id = hexId(0x31, 0)
        outbox.stage(id, destination, "attachments", "held.bin", "put", body.size.toLong(), hash, true, null, batch, 0, 1, emptyList(), body.inputStream()) {}
        outbox.commitBatch(destination, batch, listOf(id))
        store.refusePut = "DAILY_LIMIT"
        val limited = outbox.drain(verbs, { true })
        assertEquals(false, limited.retry)
        assertEquals(0, limited.verified + limited.held)
        assertTrue("the file stays queued for the next day", outbox.hasWork())
        store.refusePut = null
        assertEquals(1, outbox.drain(verbs, { true }).verified)
    }

    private class FastMemoryStore : PlainStore {
        val values = HashMap<String, PlainRead>()
        var refusePut: String? = null
        private var revSeq = 0
        override fun markers() = listOf(PlainRead(("a".repeat(32) + "\n").toByteArray(), "marker"))
        override fun markerRows() = listOf(PlainFile(SyncProtocol.PLAIN_MARKER, "marker", 33))
        override fun list(area: String) = emptyList<PlainFile>()
        override fun get(area: String, name: String): PlainRead? = values["$area/$name"]
        override fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): String {
            val key = "$area/$name"
            val old = values[key]
            if (condition is PlainCondition.IfAbsent && old != null || condition is PlainCondition.IfRev && old?.rev != condition.rev)
                throw PlainConflict()
            refusePut?.let { throw Refusal(it, "fixture") }
            beforeWrite()
            val rev = "r${++revSeq}"
            values[key] = PlainRead(bytes.copyOf(), rev)
            return rev
        }
        override fun remove(area: String, name: String, ifRev: String, beforeWrite: () -> Unit): Boolean {
            val key = "$area/$name"
            val current = values[key] ?: return false
            if (current.rev != ifRev) throw PlainConflict()
            beforeWrite()
            values.remove(key)
            return true
        }
    }
}
