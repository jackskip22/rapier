package app.rapier.sync

import java.io.File
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.*
import org.junit.Test

class PlainMarkerTest {
    private val root = Files.createTempDirectory("rapier-marker-test-").toFile()
    private val destinations = PlainDestinations(File(root, "places"))
    private val store = Remote()
    private fun approve() = PlainPlaces.approve(destinations, "webdav", "https://fixture.test/", "Notes", true, store)
    private fun verbs() = PlainVerbs(PlainDestinations(File(root, "places"))) { store }
    private fun authority(action: () -> Unit) = assertEquals("AUTHORITY", assertThrows(Refusal::class.java, action).code)
    @After fun cleanup() { root.deleteRecursively() }

    @Test fun firstConnectionCreatesOneConditionalMarkerAndReadsItBack() {
        val id = approve()
        val bytes = store.files["notes/.rapier-sync"]?.bytes
        assertNotNull("AS604_MARKER_FIRST_CONNECT", bytes)
        assertTrue(String(bytes!!, Charsets.UTF_8).matches(Regex("[a-f0-9]{32}\\n")))
        assertEquals(listOf("notes/.rapier-sync"), store.mutations)
        assertTrue(store.markerReads >= 2)
        assertTrue(destinations.resolve(id).id == id)
        val before = store.mutations.toList()
        assertEquals(id, approve())
        assertEquals(before, store.mutations)
    }

    @Test fun aRacingFirstConnectionAdoptsTheConditionalWinner() {
        store.race = "1".repeat(32)
        val id = approve()
        assertEquals("AS604_MARKER_RACE_WINNER", "1".repeat(32) + "\n", String(store.files.getValue("notes/.rapier-sync").bytes))
        assertEquals(id, approve())
        assertTrue(store.mutations.isEmpty())
        assertEquals("1".repeat(32), verbs().status().single().substringAfterLast('/'))
    }

    @Test fun missingChangedAndMalformedBindingsHoldBeforeAnyOtherProviderAction() {
        store.marker("a".repeat(32) + "\n"); val id = approve()
        for (replacement in listOf(null, "b".repeat(32) + "\n", "a".repeat(32), "A".repeat(32) + "\n", "a".repeat(32) + "\n\n")) {
            store.marker(replacement); store.actions.clear(); store.mutations.clear()
            for (action in listOf<() -> Unit>(
                { verbs().list(id, "notes") }, { verbs().get(id, "notes", "Note.md") },
                { verbs().put(id, "notes", "Note.md", BODY, BODY.size.toLong(), SyncPolicy.digest(BODY), true, null) },
                { verbs().remove(id, "notes", "Note.md", "before") }, { approve() }
            )) authority(action)
            assertTrue("AS604_MARKER_CHANGED_NO_OTHER_IO", store.actions.all { it == "marker-read" })
            assertTrue(store.mutations.isEmpty())
            assertEquals(replacement, store.files["notes/.rapier-sync"]?.bytes?.let { String(it) })
        }
    }

    @Test fun theMarkerIsNeverListedReadOrMutatedThroughThePublicVerbs() {
        store.marker("a".repeat(32) + "\n"); val id = approve(); val verbs = verbs()
        store.files["notes/Note.md"] = PlainRead(BODY, "before")
        assertEquals(listOf("Note.md"), verbs.list(id, "notes").map { it.name })
        val before = store.actions.toList()
        authority { verbs.get(id, "notes", ".rapier-sync") }
        authority { verbs.put(id, "notes", ".rapier-sync", BODY, BODY.size.toLong(), SyncPolicy.digest(BODY), true, null) }
        authority { verbs.remove(id, "notes", ".rapier-sync", "before") }
        assertEquals(before, store.actions)
    }

    @Test fun markerChangeBetweenProviderStepsStopsTheConditionalWrite() {
        store.marker("a".repeat(32) + "\n"); val id = approve(); store.mutations.clear()
        store.beforeMutation = { store.marker("b".repeat(32) + "\n") }
        authority { verbs().put(id, "notes", "Note.md", BODY, BODY.size.toLong(), SyncPolicy.digest(BODY), true, null) }
        assertTrue("AS604_MARKER_BEFORE_MUTATION", store.mutations.isEmpty())
        assertNull(store.files["notes/Note.md"])
    }

    @Test fun restartKeepsTheOldMarkerAndTheQueuedOriginalAfterRemoteReplacement() {
        store.marker("a".repeat(32) + "\n"); val id = approve()
        val at = File(root, "outbox"); val operation = "f".repeat(32); val hash = SyncPolicy.digest(BODY)
        PlainOutbox(at).enqueue(operation, id, "notes", "Note.md", "put", BODY.size.toLong(), hash, true, null, BODY.inputStream()) {}
        store.marker("b".repeat(32) + "\n"); store.mutations.clear()
        val restarted = PlainOutbox(at); val result = restarted.drain(verbs(), { true })
        assertEquals("AS604_MARKER_CLOSED_PAGE_HOLD", 1, result.held)
        assertFalse(result.retry); assertEquals("AUTHORITY", restarted.rows(id).single().code)
        assertArrayEquals(BODY, restarted.readBody(id, operation).body.readBytes())
        assertTrue(store.mutations.isEmpty()); assertNull(store.files["notes/Note.md"])
        val before = store.actions.toList(); PlainOutbox(at).drain(verbs(), { true }); assertEquals(before, store.actions)
    }

    private class Remote : PlainStore {
        val files = linkedMapOf<String, PlainRead>()
        val actions = arrayListOf<String>(); val mutations = arrayListOf<String>()
        var markerReads = 0; var race: String? = null; var beforeMutation: () -> Unit = {}
        fun marker(text: String?) { if (text == null) files.remove("notes/.rapier-sync") else files["notes/.rapier-sync"] = PlainRead(text.toByteArray(), "marker-rev") }
        override fun connect() { actions.add("capability-probe") }
        override fun list(area: String): List<PlainFile> { actions.add("list"); return files.filterKeys { it.startsWith("$area/") }.map { (path, value) -> PlainFile(path.substringAfter('/'), value.rev, value.bytes.size.toLong()) } }
        override fun get(area: String, name: String): PlainRead? {
            if (area == "notes" && name == ".rapier-sync") { markerReads++; actions.add("marker-read") } else actions.add("file-read")
            return files["$area/$name"]
        }
        override fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): String {
            val path = "$area/$name"
            if (path == "notes/.rapier-sync") {
                assertTrue(condition is PlainCondition.IfAbsent)
                race?.let { marker(it + "\n"); race = null; throw PlainConflict() }
            }
            val current = files[path]
            if (condition is PlainCondition.IfAbsent && current != null || condition is PlainCondition.IfRev && current?.rev != condition.rev) throw PlainConflict()
            if (name != ".rapier-sync") beforeMutation()
            beforeWrite(); actions.add("put"); mutations.add(path); files[path] = PlainRead(bytes.copyOf(), "written")
            return "written"
        }
        override fun remove(area: String, name: String, ifRev: String, beforeWrite: () -> Unit): Boolean {
            beforeWrite(); actions.add("remove"); mutations.add("$area/$name"); return files.remove("$area/$name") != null
        }
    }
    companion object { private val BODY = "# Exact\r\nCafé 🍄\n".toByteArray() }
}
