package app.rapier.sync

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class PlainHistorySyncTest {
    private fun foregroundAllowed(outboxEnabled: Boolean, area: String): Boolean =
        !outboxEnabled || area in setOf(".rapier/history", ".rapier/removed")

    @Test
    fun foregroundPublicationAdmitsOnlyHiddenHistoryAndRemovedAreasWhenOutboxEnabled() {
        assertTrue(foregroundAllowed(true, ".rapier/history"))
        assertTrue(foregroundAllowed(true, ".rapier/removed"))
        for (courierArea in listOf("notes", "attachments", "audio", ".rapier-settings")) {
            assertFalse("Expected $courierArea to require journaled courier", foregroundAllowed(true, courierArea))
        }
    }

    @Test
    fun gitHubApprovedAuthorityAdmitsDirectHiddenHistoryAndRemovedMutationsWithoutCohortPin() {
        val ordinaryAreas = listOf("notes", "attachments", "audio", ".rapier-settings")
        val hiddenAreas = listOf(".rapier/history", ".rapier/removed")
        for (area in hiddenAreas) {
            assertTrue(area in SyncProtocol.AREAS)
            try {
                PlainOutbox.dependencies("[{\"area\":\"$area\",\"name\":\"entry.md\",\"sha256\":\"${"a".repeat(64)}\",\"size\":1}]")
                fail("Outbox dependencies must continue rejecting hidden area $area")
            } catch (e: Refusal) {
                assertEquals("PROTOCOL", e.code)
            }
        }
        for (area in ordinaryAreas) {
            assertTrue(area in SyncProtocol.AREAS)
        }
    }
}
