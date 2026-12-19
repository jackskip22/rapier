package app.rapier.sync

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PlainStoresHistoryAreasTest {
    @Test
    fun nestedHistoryAndRemovedAreasSplitIntoTwoSegmentsUnderNotesRoot() {
        for (area in listOf(".rapier/history", ".rapier/removed")) {
            assertTrue(area in SyncProtocol.AREAS)
            val segments = area.split('/')
            assertEquals(2, segments.size)
            assertEquals(".rapier", segments[0])
            assertTrue(segments[1] in setOf("history", "removed"))
        }
    }
}
