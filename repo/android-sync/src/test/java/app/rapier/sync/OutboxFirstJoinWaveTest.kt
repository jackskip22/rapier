package app.rapier.sync

import java.io.File
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OutboxFirstJoinWaveTest {
    private val root = Files.createTempDirectory("rapier-first-join-wave-").toFile()
    private val destinations = PlainDestinations(File(root, "places"))
    private val destination = destinations.approve("webdav", "fixture", "Notes", true, true, "a".repeat(32))
    private val store = CountingFirstJoinStore()
    private val verbs = PlainVerbs(destinations) { store }

    @After fun cleanup() { root.deleteRecursively() }

    private fun hexId(prefix: Int, index: Int): String = "%08x%024x".format(prefix, index)

    @Test fun fullCohortDrainSharesOneProviderPollAndMarkerPassAcrossAll512Notes() {
        val outbox = PlainOutbox(File(root, "cohort-outbox"), durability = FileDurability {})
        val batchSize = PlainOutbox.MAX_BATCH_FILES
        val batchId = hexId(0x40, 0)
        val ids = ArrayList<String>(batchSize)

        for (i in 0 until batchSize) {
            val opId = hexId(0x41, i)
            val body = ("# Note $i\nFirst join body $i\n").toByteArray(Charsets.UTF_8)
            ids.add(opId)
            outbox.stage(opId, destination, "notes", "Note-$i.md", "put",
                body.size.toLong(), SyncPolicy.digest(body), true, null, batchId, i, batchSize, emptyList(), body.inputStream()) {}
        }
        assertEquals(batchSize, outbox.commitBatch(destination, batchId, ids))

        val result = outbox.drain(verbs, { true })
        assertEquals(batchSize, result.verified)
        assertEquals(0, result.held)
        assertFalse(result.retry)
        assertEquals(batchSize, store.puts)
        assertEquals(batchSize * 2, store.gets)
        assertEquals(1, store.polls)
        assertTrue("Expected <= 2 marker body reads across 512-note cohort drain, got ${store.markerReads}", store.markerReads <= 2)

        assertEquals("# Note 0\nFirst join body 0\n", String(verbs.get(destination, "notes", "Note-0.md")!!.bytes, Charsets.UTF_8))
        assertEquals(2, store.polls)
    }

    @Test fun twoThousandNoteFirstJoinConvergesAcrossWaveDrainsAndStaysSynced() {
        val outbox = PlainOutbox(File(root, "join-2000-outbox"), durability = FileDurability {})
        val totalNotes = 2_000
        val cohortSize = 500
        val waveSize = 16
        verbs.beginPoll()
        val initialPolls = store.polls

        for (cohort in 0 until (totalNotes / cohortSize)) {
            val batchId = hexId(0x50, cohort)
            val ids = ArrayList<String>(cohortSize)
            val hashes = ArrayList<String>(cohortSize)
            for (i in 0 until cohortSize) {
                val noteIndex = cohort * cohortSize + i
                val opId = hexId(0x51 + cohort, i)
                val body = ("# Joined Note $noteIndex\nShared paragraph $noteIndex\n").toByteArray(Charsets.UTF_8)
                val hash = SyncPolicy.digest(body)
                ids.add(opId)
                hashes.add(hash)
                outbox.stage(opId, destination, "notes", "Joined-$noteIndex.md", "put",
                    body.size.toLong(), hash, true, null, batchId, i, cohortSize, emptyList(), body.inputStream()) {}
            }
            assertEquals(cohortSize, outbox.commitBatch(destination, batchId, ids))

            var cohortVerified = 0
            while (true) {
                val wave = outbox.drain(verbs, { true }, maxFiles = waveSize)
                assertFalse(wave.retry)
                assertEquals(0, wave.held)
                if (wave.verified == 0) break
                assertTrue(wave.verified <= waveSize)
                cohortVerified += wave.verified
            }
            assertEquals(cohortSize, cohortVerified)
            assertEquals(cohortSize, outbox.snapshot(destination).rows.count { it.state == "verified" })

            for (i in 0 until cohortSize) {
                outbox.acknowledge(destination, ids[i], hashes[i], "verified")
            }
            assertTrue(outbox.snapshot(destination).rows.isEmpty())
        }

        assertEquals(totalNotes, store.values.size)
        assertEquals(initialPolls + 1, store.polls)
        assertEquals(0, outbox.drain(verbs, { true }).verified)
    }

    private class CountingFirstJoinStore : PlainStore {
        val values = HashMap<String, PlainRead>()
        var polls = 0
        var markerReads = 0
        var markerListings = 0
        var gets = 0
        var puts = 0

        override fun beginPoll() { polls++ }
        override fun markers(): List<PlainRead> {
            markerReads++
            return listOf(PlainRead(("a".repeat(32) + "\n").toByteArray(), "marker"))
        }
        override fun markerRows(): List<PlainFile> {
            markerListings++
            return listOf(PlainFile(SyncProtocol.PLAIN_MARKER, "marker", 33))
        }
        override fun list(area: String) = emptyList<PlainFile>()
        override fun get(area: String, name: String): PlainRead? {
            gets++
            return values["$area/$name"]
        }
        override fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): String {
            val key = "$area/$name"
            val old = values[key]
            if (condition is PlainCondition.IfAbsent && old != null || condition is PlainCondition.IfRev && old?.rev != condition.rev)
                throw PlainConflict()
            beforeWrite()
            puts++
            val rev = "r$puts"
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
