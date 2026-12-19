package app.rapier

import com.google.android.play.core.assetpacks.model.AssetPackErrorCode
import com.google.android.play.core.assetpacks.model.AssetPackStatus
import java.io.File
import java.nio.file.Files
import org.junit.Assert.*
import org.junit.Test

class PartPacksTest {
    @Test fun completeHasItsOwnPackAndStillImagesDoNot() {
        val pack = requireNotNull(PartPacks.forPart("jxlcomplete"))
        assertEquals("rapierjxlcomplete", pack.name)
        assertEquals("rapier-jxlcomplete.txt", pack.file)
        assertEquals("/assets/parts/rapier-jxlcomplete.txt", pack.path)
        assertSame(pack, PartPacks.forPath(pack.path))
        assertNull(PartPacks.forPart("jxl"))
        assertNull(PartPacks.forPart("widget"))
        assertEquals(listOf("drawing", "notes", "document", "presets", "jxlcomplete"), PartPacks.PACKS.map { it.part })
        assertEquals(PartPacks.PACKS.size, PartPacks.PACKS.map { it.name }.toSet().size)
    }

    @Test fun mediabunnyAndConverterCompanionsRideInsideJxlCompletePack() {
        for (id in listOf("jxlexample", "jxlclip", "jxlbig", "mediabunny", "jxlglitch", "jxlmax")) {
            val member = requireNotNull(PartPacks.forPart(id))
            assertEquals("rapierjxlcomplete", member.name)
            assertEquals("rapier-$id.txt", member.file)
            assertEquals("/assets/parts/rapier-$id.txt", member.path)
            assertSame(member, PartPacks.forPath(member.path))
        }
        assertEquals(
            listOf("drawing", "notes", "document", "presets", "jxlcomplete", "jxlexample", "jxlclip", "jxlbig", "mediabunny", "jxlglitch", "jxlmax"),
            PartPacks.MEMBERS.map { it.part },
        )
        assertEquals(
            setOf("rapierdrawing", "rapiernotes", "rapierdocument", "rapierpresets", "rapierjxlcomplete"),
            PartPacks.MEMBERS.map { it.name }.toSet(),
        )
    }

    @Test fun completeAcceptsOnlyItsExactLocalPath() {
        listOf(null, "/assets/parts/../rapier-jxlcomplete.txt", "/assets/parts/rapier-jxlcomplete.txt/extra",
            "/assets/parts/rapier-jxlcomplete.txt?x=1", "/assets/rapier-jxlcomplete.txt",
            "/assets/parts/rapier-jxl.txt").forEach { assertNull(PartPacks.forPath(it)) }
        assertNull(PartPacks.forPart("../jxlcomplete"))
    }

    @Test fun completeMustArriveBeforeItCanBeReadAndCanBeReadOfflineAfterward() {
        for (id in listOf("jxlcomplete", "mediabunny")) {
            val pack = requireNotNull(PartPacks.forPart(id))
            val assets = Files.createTempDirectory("rapier-$id-pack-").toFile()
            try {
                assertNull(PartPacks.file(null, pack))
                assertNull(PartPacks.file(assets.path, pack))
                val folder = File(assets, PartPacks.DIRECTORY).apply { mkdir() }
                val file = File(folder, pack.file)
                file.writeBytes(byteArrayOf())
                assertNull(PartPacks.file(assets.path, pack))
                file.writeText("pinned bytes verified by the page")
                assertEquals(file, PartPacks.file(assets.path, pack))
                assertTrue(file.delete())
                assertNull(PartPacks.file(assets.path, pack))
            } finally { assets.deleteRecursively() }
        }
    }

    @Test fun aStateWithAnErrorEndsTheAskAndSaysWhy() {
        for (status in listOf(AssetPackStatus.UNKNOWN, AssetPackStatus.NOT_INSTALLED, AssetPackStatus.PENDING)) {
            assertTrue(PartPacks.stalled(status, AssetPackErrorCode.APP_UNAVAILABLE))
            assertFalse(PartPacks.stalled(status, AssetPackErrorCode.NO_ERROR))
        }
        for (status in listOf(AssetPackStatus.DOWNLOADING, AssetPackStatus.TRANSFERRING, AssetPackStatus.COMPLETED,
            AssetPackStatus.WAITING_FOR_WIFI, AssetPackStatus.REQUIRES_USER_CONFIRMATION)) assertFalse(PartPacks.stalled(status, AssetPackErrorCode.APP_UNAVAILABLE))
        val complete = requireNotNull(PartPacks.forPart("jxlcomplete"))
        assertEquals("Google Play brings JPEG XL Complete only to Rapier installed from Google Play.", PartPacks.failure(AssetPackErrorCode.APP_UNAVAILABLE, complete))
    }
}
