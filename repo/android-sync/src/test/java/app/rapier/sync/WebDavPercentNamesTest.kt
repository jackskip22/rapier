package app.rapier.sync

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class WebDavPercentNamesTest {
    @Test fun aListedHrefReadsBackTheExactNameWithItsPercentSigns() {
        for ((href, name) in listOf("/dav/Notes/Sales%20up%2050%25.md" to "Sales up 50%.md", "/dav/Notes/100%25Beef.md" to "100%Beef.md",
            "/dav/Notes/Caf%25C3%25A9.md" to "Caf%C3%A9.md")) {
            assertEquals(href, listOf("dav", "Notes", name), WebDavPaths.segments(href))
        }
    }

    @Test fun aListedHrefStillRefusesWhatCannotBeOneName() {
        for (href in listOf("/dav/Notes/a%2Fb.md", "/dav/Notes/%2E%2E", "/dav/Notes/x%00.md", "/dav/Notes/bad%zz.md")) {
            assertThrows(href, Refusal::class.java) { WebDavPaths.segments(href) }
        }
    }

    @Test fun theTypedServerAddressKeepsItsStrictCheck() {
        assertEquals(listOf("dav", "Rapier Notes"), WebDavPaths.segments("/dav/Rapier%20Notes/", typed = true))
        for (path in listOf("/dav/100%25Beef/", "/remote.php/dav/files/ana%2541/")) {
            assertThrows(path, Refusal::class.java) { WebDavPaths.segments(path, typed = true) }
        }
    }
}
