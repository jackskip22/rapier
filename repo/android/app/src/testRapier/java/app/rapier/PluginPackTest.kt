package app.rapier

import java.io.File
import java.io.RandomAccessFile
import java.nio.file.Files
import org.junit.Assert.*
import org.junit.Test

class PluginPackTest {
    @Test fun generatedCatalogueRetainsAllPackResources() {
        assertTrue(PluginPack.FILES.isNotEmpty())
        assertTrue(PluginPack.FILES.values.all { it > 0L })
        assertTrue(PluginPack.PLUGINS.containsAll(listOf("math", "mermaid", "pdf", "ocr", "letters", "templates", "elements", "lettersets", "font")))
        assertEquals(PluginPack.FILES.keys, PluginPack.PACK_OF.keys)
        assertEquals(PluginPack.PACKS.map { it.name }.toSet(), PluginPack.PACK_OF.values.toSet())
        assertEquals(PluginPack.FILES.values.sum(), PluginPack.PACKS.sumOf { it.deviceBytes })
    }

    @Test fun eachPlugInTravelsInTheOwnersGroup() {
        val pack = { plugin: String -> PluginPack.PACKS.filter { plugin in it.plugins }.map { it.name } }
        assertEquals(listOf("rapierplugins"), pack("math"))
        assertEquals(listOf("rapierplugins"), pack("mermaid"))
        assertEquals(listOf("rapierdocument"), pack("pdf"))
        assertEquals(listOf("rapierdocument"), pack("font"))
        assertEquals(listOf("rapierocr"), pack("ocr"))
        assertEquals(listOf("rapierborders"), pack("templates"))
        assertEquals(listOf("rapierletters"), pack("lettersets"))
        assertEquals(listOf("rapierletters"), pack("letters"))
        assertEquals(listOf("borders", "letters", "elements"), PluginPack.PACKS.map { it.group }.filter { it in setOf("borders", "letters", "elements") }.distinct())
        assertFalse(PluginPack.PACKS.any { it.name == "rapierpresets" })
        assertEquals(listOf("rapierelementsac", "rapierelementsdn", "rapierelementsoz"), pack("elements"))
        val family = { id: String -> id.removePrefix("rapier-elements-").removePrefix("elements-") }
        PluginPack.FILES.keys.filter { PluginPack.pluginOf(it) == "elements" }.forEach { id ->
            val expected = when (family(id).first()) { in 'a'..'c' -> "rapierelementsac"; in 'd'..'n' -> "rapierelementsdn"; else -> "rapierelementsoz" }
            assertEquals(id, expected, PluginPack.packFor(id).name)
        }
        val elements = PluginPack.PACKS.first { it.name == "rapierelementsdn" }
        assertEquals(PluginPack.PACKS.filter { it.group == "elements" }, PluginPack.group(elements))
        assertEquals("\u2022 Google Play removes Elements.", PluginPack.words(elements, "delete"))
        assertEquals(PluginPack.group(elements).sumOf { it.deviceBytes } * 2 / 5, PluginPack.transferEstimate(elements))
        assertEquals(listOf(elements), PluginPack.group(elements).filter { it === elements })
        PluginPack.PACKS.filter { it.group != "elements" }.forEach { assertEquals(listOf(it), PluginPack.group(it)) }
        assertEquals("rapierdocument", PluginPack.packFor(PluginPack.PDF_KEY).name)
        PluginPack.FILES.keys.forEach { assertEquals(PluginPack.PACK_OF.getValue(it), PluginPack.packFor(it).name) }
        val ocr = PluginPack.PACKS.first { it.name == "rapierocr" }
        assertEquals("\u2022 Google Play removes text in pictures.", PluginPack.words(ocr, "delete"))
        assertTrue(PluginPack.words(ocr, "prompt", 9_700_000L).startsWith("\u2022 9.7 MB from Google Play, once.\n\u2022 Text in pictures.\n"))
        val document = PluginPack.PACKS.first { it.name == "rapierdocument" }
        assertEquals("\u2022 Google Play removes PDF import, font subsetting and the Document layout together.", PluginPack.words(document, "delete"))
        assertEquals("Google Play could not bring page borders. Tap retry.", PluginPack.words(PluginPack.PACKS.first { it.name == "rapierborders" }, "error"))
        assertEquals("\u2022 Google Play removes letter sets.", PluginPack.words(PluginPack.PACKS.first { it.name == "rapierletters" }, "delete"))
    }

    @Test fun everyGeneratedFileIsRequiredAndAdmittedByItsOwnKeyInItsOwnPack() {
        for (pack in PluginPack.PACKS) {
            val assets = Files.createTempDirectory("rapier-native-pack-").toFile()
            try {
                val folder = File(assets, PluginPack.DIRECTORY).apply { mkdir() }
                assertFalse(PluginPack.complete(assets.path, pack))
                pack.files.forEach { (id, bytes) ->
                    RandomAccessFile(File(folder, id), "rw").use { it.setLength(bytes) }
                    assertEquals(id, PluginPack.admit(id))
                    assertEquals(id, PluginPack.idForPath(PluginPack.PATH + id))
                    assertNotNull(PluginPack.file(assets.path, id))
                }
                assertTrue(PluginPack.complete(assets.path, pack))
                PluginPack.PACKS.filter { it !== pack }.forEach { assertFalse(PluginPack.complete(assets.path, it)) }
                assertEquals("ready", PluginPack.status(PluginPack.COMPLETED, PluginPack.complete(assets.path, pack)))
                val (id, bytes) = pack.files.entries.first()
                val file = File(folder, id)
                assertTrue(file.delete())
                assertFalse(PluginPack.complete(assets.path, pack))
                assertEquals("error", PluginPack.status(PluginPack.COMPLETED, PluginPack.complete(assets.path, pack)))
                RandomAccessFile(file, "rw").use { it.setLength(bytes - 1L) }
                assertNull(PluginPack.file(assets.path, id))
                assertEquals("error", PluginPack.status(PluginPack.COMPLETED, PluginPack.complete(assets.path, pack), true))
                RandomAccessFile(file, "rw").use { it.setLength(bytes) }
                assertTrue(PluginPack.complete(assets.path, pack))
                assertEquals("ready", PluginPack.status(PluginPack.COMPLETED, true, true))
            } finally { assets.deleteRecursively() }
        }
    }

    @Test fun unknownAndNestedPathsCannotReadPackFiles() {
        listOf("not-a-plugin", "../rapier-math", "rapier-math/other", "rapier-math?x=1").forEach { id ->
            assertFalse(PluginPack.known(id))
            assertNull(PluginPack.idForPath(PluginPack.PATH + id))
            assertThrows(IllegalArgumentException::class.java) { PluginPack.admit(id) }
        }
        assertNull(PluginPack.idForPath(null))
        assertNull(PluginPack.file(null, PluginPack.FILES.keys.first()))
        assertEquals(PluginPack.PDF_KEY, PluginPack.admit(PluginPack.PDF_KEY))
    }

    @Test fun completedButInvalidIsErrorAndOtherPlayStatesKeepTheirMeaning() {
        assertEquals("error", PluginPack.status(PluginPack.COMPLETED, false))
        assertEquals("error", PluginPack.status(PluginPack.COMPLETED, false, true))
        assertEquals("ready", PluginPack.status(PluginPack.COMPLETED, true))
        assertEquals("error", PluginPack.status(PluginPack.FAILED, false))
        listOf(PluginPack.PENDING, PluginPack.DOWNLOADING, PluginPack.TRANSFERRING,
            PluginPack.WAITING_FOR_WIFI, PluginPack.REQUIRES_USER_CONFIRMATION).forEach {
            assertEquals("downloading", PluginPack.status(it, false))
        }
        assertEquals("absent", PluginPack.status(PluginPack.NOT_INSTALLED, false))
        assertEquals("absent", PluginPack.status(null, false))
        assertEquals("error", PluginPack.status(PluginPack.CANCELED, false, true))
    }
}
