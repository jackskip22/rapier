// SPDX-License-Identifier: AGPL-3.0-only
package app.rapier.sync

import java.io.File
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.*
import org.junit.Test

class SettingsSyncTest {
    private val root = Files.createTempDirectory("rapier-settings-sync-test-").toFile()

    @After
    fun cleanup() {
        root.deleteRecursively()
    }

    private fun locateVectorsFile(): File {
        val candidates = listOf(
            File("../tools/sync-vectors/settings-sync-vectors.json"),
            File("../../tools/sync-vectors/settings-sync-vectors.json"),
            File("tools/sync-vectors/settings-sync-vectors.json"),
            File("repo/tools/sync-vectors/settings-sync-vectors.json"),
        )
        return candidates.firstOrNull { it.isFile }
            ?: error("Could not locate settings-sync-vectors.json from ${File(".").absolutePath}")
    }

    private fun parseDocFromVectorObj(obj: SettingsJson.Obj): SettingsDocument {
        val recordsObj = obj.entries["records"] as? SettingsJson.Obj ?: SettingsJson.Obj(emptyMap())
        val blobsObj = obj.entries["blobs"] as? SettingsJson.Obj ?: SettingsJson.Obj(emptyMap())
        val records = SettingsSync.parseRecordsMap(recordsObj, "personal_invalid")
        val blobs = blobsObj.entries.mapNotNull { (k, v) -> (v as? SettingsJson.Obj)?.let { k to it } }.toMap()
        return SettingsDocument(version = 1, records = SettingsSync.admit(records), blobs = blobs)
    }

    @Test
    fun sharedVectorsHybridLogicalClock() {
        val vectors = SettingsSync.parseJson(locateVectorsFile().readBytes()) as SettingsJson.Obj
        val clockCases = (vectors.entries["clockCases"] as SettingsJson.Arr).items
        assertTrue(clockCases.isNotEmpty())
        for (item in clockCases) {
            val row = item as SettingsJson.Obj
            val id = (row.entries["id"] as SettingsJson.Str).value
            val seen = (row.entries["seen"] as SettingsJson.Arr).items.map { (it as SettingsJson.IntNum).value }
            val now = (row.entries["now"] as SettingsJson.IntNum).value
            val expectedN = (row.entries["expectedN"] as SettingsJson.IntNum).value
            val maxSeen = seen.maxOrNull() ?: 0L
            assertEquals(id, expectedN, SettingsSync.tick(maxSeen, now))
        }
    }

    @Test
    fun sharedVectorsByteForByteParityAcrossAllRules() {
        val vectors = SettingsSync.parseJson(locateVectorsFile().readBytes()) as SettingsJson.Obj
        val cases = (vectors.entries["mergeAndCodecCases"] as SettingsJson.Arr).items
        assertEquals(7, cases.size)

        for (item in cases) {
            val row = item as SettingsJson.Obj
            when (val id = (row.entries["id"] as SettingsJson.Str).value) {
                "v02-later-choice-wins-over-higher-writer",
                "v03-tie-break-writer-order" -> {
                    val writerLocal = (row.entries["writerLocal"] as SettingsJson.Str).value
                    val localDoc = parseDocFromVectorObj(row.entries["local"] as SettingsJson.Obj)
                    val remoteDoc = parseDocFromVectorObj(row.entries["remote"] as SettingsJson.Obj)
                    val expectedJson = (row.entries["expectedJson"] as SettingsJson.Str).value
                    val expectedSha256 = (row.entries["expectedSha256"] as SettingsJson.Str).value

                    assertEquals(
                        "$id: merge must be commutative",
                        SettingsSync.merge(localDoc.records, remoteDoc.records),
                        SettingsSync.merge(remoteDoc.records, localDoc.records),
                    )
                    val owner = SettingsOwner(
                        writer = writerLocal,
                        initialRecords = localDoc.records,
                        now = { 1759914000000L },
                    )
                    val baseline = owner.snapshot()
                    owner.commit(remoteDoc, baseline)
                    val bytes = owner.encode()
                    assertEquals("$id: canonical JSON", expectedJson, String(bytes, Charsets.UTF_8))
                    assertEquals("$id: SHA-256", expectedSha256, SettingsSync.sha256Hex(bytes))
                    assertFalse(String(bytes, Charsets.UTF_8).contains("\"ledger\""))

                    val expectedLedger = (row.entries["expectedLocalLedger"] as SettingsJson.Arr).items
                    val actualLedger = owner.ledger()
                    assertEquals("$id: ledger count", expectedLedger.size, actualLedger.size)
                    for (i in expectedLedger.indices) {
                        val exp = expectedLedger[i] as SettingsJson.Obj
                        val act = actualLedger[i]
                        assertEquals((exp.entries["key"] as SettingsJson.Str).value, act.key)
                        assertEquals(exp.entries["value"], act.value)
                        assertEquals((exp.entries["by"] as SettingsJson.Str).value, act.by)
                        assertEquals((exp.entries["n"] as SettingsJson.IntNum).value, act.n)
                        val over = exp.entries["over"] as SettingsJson.Obj
                        assertEquals((over.entries["by"] as SettingsJson.Str).value, act.over.by)
                        assertEquals((over.entries["n"] as SettingsJson.IntNum).value, act.over.n)
                    }
                }

                "v04-restore-wins-and-leaves-ledger" -> {
                    val writerLocal = (row.entries["writerLocal"] as SettingsJson.Str).value
                    val nowAtRestore = (row.entries["nowAtRestore"] as SettingsJson.IntNum).value
                    val beforeDoc = parseDocFromVectorObj(row.entries["beforeRestore"] as SettingsJson.Obj)
                    val entryObj = row.entries["restoreEntry"] as SettingsJson.Obj
                    val overObj = entryObj.entries["over"] as SettingsJson.Obj
                    val kept = SettingsLedgerEntry(
                        key = (entryObj.entries["key"] as SettingsJson.Str).value,
                        value = entryObj.entries.getValue("value"),
                        by = (entryObj.entries["by"] as SettingsJson.Str).value,
                        n = (entryObj.entries["n"] as SettingsJson.IntNum).value,
                        at = nowAtRestore - 1000L,
                        over = SettingsOver(
                            by = (overObj.entries["by"] as SettingsJson.Str).value,
                            n = (overObj.entries["n"] as SettingsJson.IntNum).value,
                        ),
                    )
                    val owner = SettingsOwner(
                        writer = writerLocal,
                        initialRecords = beforeDoc.records,
                        initialLedger = listOf(kept),
                        now = { nowAtRestore },
                    )
                    owner.restore(kept)
                    assertTrue("restored choice leaves local ledger", owner.ledger().isEmpty())
                    val bytes = owner.encode()
                    assertEquals((row.entries["expectedJson"] as SettingsJson.Str).value, String(bytes, Charsets.UTF_8))
                    assertEquals((row.entries["expectedSha256"] as SettingsJson.Str).value, SettingsSync.sha256Hex(bytes))
                }

                "v05-device-only-exclusions" -> {
                    val inputObj = row.entries["inputWithDeviceKeys"] as SettingsJson.Obj
                    val expectedJson = (row.entries["expectedJson"] as SettingsJson.Str).value
                    val expectedSha256 = (row.entries["expectedSha256"] as SettingsJson.Str).value

                    val rawBytes = SettingsSync.canonicalJson(inputObj).toByteArray(Charsets.UTF_8)
                    val decoded = SettingsSync.decode(rawBytes)
                    assertFalse(decoded.records.containsKey("preference/readOnly"))
                    assertFalse(decoded.records.containsKey("preference/fontSize"))
                    val encoded = SettingsSync.encode(decoded)
                    assertEquals(expectedJson, String(encoded, Charsets.UTF_8))
                    assertEquals(expectedSha256, SettingsSync.sha256Hex(encoded))

                    val owner = SettingsOwner(writer = "a".repeat(32), now = { 1759654800000L })
                    owner.set("preference/readOnly", SettingsJson.Bool(true))
                    owner.set("preference/fontSize", SettingsJson.Str("xl"))
                    owner.set("preference/theme", SettingsJson.Str("dark"))
                    assertEquals(expectedJson, String(owner.encode(), Charsets.UTF_8))
                }

                "v06-plugin-wish-and-local-decline" -> {
                    val doc = parseDocFromVectorObj(row.entries["doc"] as SettingsJson.Obj)
                    val declined = (row.entries["declinedLocally"] as SettingsJson.Arr).items
                        .map { (it as SettingsJson.Str).value }.toSet()
                    val owner = SettingsOwner(
                        writer = "b".repeat(32),
                        initialRecords = doc.records,
                        initialDeclinedPlugins = declined,
                    )
                    val bytes = owner.encode()
                    assertEquals((row.entries["expectedJson"] as SettingsJson.Str).value, String(bytes, Charsets.UTF_8))
                    assertEquals((row.entries["expectedSha256"] as SettingsJson.Str).value, SettingsSync.sha256Hex(bytes))
                    assertTrue(owner.isPluginWished("math"))
                    assertFalse("declined plug-in must stay declined locally while wish stays on wire", owner.isPluginWished("mermaid"))
                }

                "v07-single-side-keys-preserved" -> {
                    val webDoc = parseDocFromVectorObj(row.entries["webDoc"] as SettingsJson.Obj)
                    val androidDoc = parseDocFromVectorObj(row.entries["androidDoc"] as SettingsJson.Obj)
                    val mergedAB = SettingsSync.merge(webDoc.records, androidDoc.records)
                    val mergedBA = SettingsSync.merge(androidDoc.records, webDoc.records)
                    assertEquals(mergedAB, mergedBA)
                    val bytes = SettingsSync.encode(SettingsDocument(records = mergedAB))
                    val expectedJson = (row.entries["expectedJson"] as SettingsJson.Str).value
                    assertEquals(expectedJson, String(bytes, Charsets.UTF_8))
                    assertEquals((row.entries["expectedSha256"] as SettingsJson.Str).value, SettingsSync.sha256Hex(bytes))
                    val roundTrip = SettingsSync.encode(SettingsSync.decode(bytes))
                    assertEquals(expectedJson, String(roundTrip, Charsets.UTF_8))
                }

                "v08-asset-blob-digest-and-tombstone" -> {
                    val assetKey = (row.entries["assetKey"] as SettingsJson.Str).value
                    val assetBody = row.entries["assetBody"] as SettingsJson.Obj
                    val expectedDigest = (row.entries["assetContentSha256"] as SettingsJson.Str).value
                    val owner = SettingsOwner(writer = "a".repeat(32), now = { 1759654800000L })
                    val actualDigest = owner.putAsset(assetKey, assetBody)
                    assertEquals(expectedDigest, actualDigest)
                    val assetBytes = owner.encode()
                    assertEquals((row.entries["expectedAssetJson"] as SettingsJson.Str).value, String(assetBytes, Charsets.UTF_8))
                    assertEquals((row.entries["expectedAssetSha256"] as SettingsJson.Str).value, SettingsSync.sha256Hex(assetBytes))

                    val tombRemote = parseDocFromVectorObj(row.entries["tombstoneRemote"] as SettingsJson.Obj)
                    owner.commit(tombRemote, owner.snapshot())
                    val tombBytes = owner.encode()
                    assertEquals((row.entries["expectedTombstoneJson"] as SettingsJson.Str).value, String(tombBytes, Charsets.UTF_8))
                    assertEquals((row.entries["expectedTombstoneSha256"] as SettingsJson.Str).value, SettingsSync.sha256Hex(tombBytes))
                }
            }
        }

        val refusals = (vectors.entries["refusalCases"] as SettingsJson.Arr).items
        for (item in refusals) {
            val row = item as SettingsJson.Obj
            val id = (row.entries["id"] as SettingsJson.Str).value
            val rawJson = (row.entries["rawJson"] as SettingsJson.Str).value
            val expectedCode = (row.entries["expectedCode"] as SettingsJson.Str).value
            val thrown = assertThrows(id, SettingsSyncException::class.java) {
                SettingsSync.decode(rawJson.toByteArray(Charsets.UTF_8))
            }
            assertEquals(id, expectedCode, thrown.code)
        }
    }

    @Test
    fun concurrentLocalEditDuringDownloadWinsOverIncomingSnapshot() {
        val mon = 1759654800000L
        val remoteOwner = SettingsOwner(writer = "a".repeat(32), now = { mon })
        val localOwner = SettingsOwner(writer = "b".repeat(32), now = { mon })
        remoteOwner.set("preference/accent", SettingsJson.Str("#12A594"))
        remoteOwner.set("drawing/nib", SettingsJson.Str("8"))
        remoteOwner.set("preference/theme", SettingsJson.Str("dark"))

        val baseline = localOwner.snapshot()
        val remote = remoteOwner.snapshot()
        localOwner.set("preference/theme", SettingsJson.Str("light"))
        localOwner.commit(remote, baseline)

        assertEquals(SettingsJson.Str("light"), localOwner.values("preference/")["theme"])
        assertEquals(SettingsJson.Str("#12A594"), localOwner.values("preference/")["accent"])
        assertTrue(localOwner.snapshot().records.getValue("preference/theme").n > remote.records.getValue("preference/theme").n)
    }

    @Test
    fun plainTransportAdmitsTheSettingsFileAtTheTopAndRefusesNamesOutsideIt() {
        for (area in listOf("notes", "attachments", "audio")) SyncProtocol.plainName(area, ".rapier-settings.json")
        for (name in listOf("../.rapier-settings.json", "a/.rapier-settings.json", "..", "", SyncProtocol.PLAIN_MARKER)) {
            assertThrows(name, ProtocolRefusal::class.java) { SyncProtocol.plainName("notes", name) }
        }
        assertThrows(ProtocolRefusal::class.java) { SyncProtocol.plainName("elsewhere", ".rapier-settings.json") }
        SyncProtocol.plainName(".rapier-settings", "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08")
    }

    @Test
    fun encodeWithAssetsOffloadsOverInlineCapAndDecodesWithVerifiedExternalBlobs() {
        val owner = SettingsOwner(writer = "a".repeat(32), now = { 1765000000000L })
        val smallBrush = SettingsJson.Obj(mapOf("id" to SettingsJson.Str("own/small"), "name" to SettingsJson.Str("Small")))
        val bigFont = SettingsJson.Obj(mapOf("id" to SettingsJson.Str("f" + "1".repeat(24)), "data" to SettingsJson.Str("A".repeat(2500))))
        owner.putAsset("brush/own/small", smallBrush)
        val bigSha = owner.putAsset("font/f" + "1".repeat(24), bigFont)

        val inline = SettingsSync.encodeWithAssets(owner.snapshot(), inlineCap = 10_000)
        assertTrue(inline.assets.isEmpty())
        assertEquals(2, SettingsSync.decode(inline.manifest).blobs.size)

        val packed = SettingsSync.encodeWithAssets(owner.snapshot(), inlineCap = 1024)
        assertTrue("Manifest must fit under inlineCap", packed.manifest.size <= 1024)
        assertEquals(setOf(bigSha), packed.assets.keys)

        assertThrows(SettingsSyncException::class.java) { SettingsSync.decode(packed.manifest) }
        assertThrows(SettingsSyncException::class.java) {
            SettingsSync.decode(packed.manifest, mapOf(bigSha to "{\"tampered\":true}".toByteArray(Charsets.UTF_8)))
        }
        val decoded = SettingsSync.decode(packed.manifest, packed.assets)
        assertEquals(2, decoded.blobs.size)
        assertEquals(bigFont, decoded.blobs[bigSha])
    }

    @Test
    fun ecmaNumberToStringMatchesJavaScriptCanonicalPersonalJson() {
        val cases = listOf(
            0.0 to "0",
            -0.0 to "0",
            0.0005 to "0.0005",
            1e-6 to "0.000001",
            1e-7 to "1e-7",
            1.5e-7 to "1.5e-7",
            1e20 to "100000000000000000000",
            1e21 to "1e+21",
            1.25e21 to "1.25e+21",
            -5e-4 to "-0.0005",
        )
        for ((num, expected) in cases) {
            assertEquals(expected, SettingsSync.canonicalJson(SettingsJson.FloatNum(num)))
        }
    }

    @Test
    fun parseJsonRejectsUtf8BomLikeWebsiteTextDecoder() {
        val withBom = byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte()) +
            "{\"version\":1,\"records\":{}}".toByteArray(Charsets.UTF_8)
        try {
            SettingsSync.decode(withBom)
            org.junit.Assert.fail("Expected UTF-8 BOM prefixed manifest to be rejected as unreadable")
        } catch (e: SettingsSyncException) {
            assertEquals("unreadable", e.code)
        }
    }

    @Test
    fun decodeAssetBlobAdmitsRawJsonInsertionOrderDigestWrittenByWebsite() {
        val rawBytes = "{\"z\":1,\"a\":2}".toByteArray(Charsets.UTF_8)
        val rawSha = SettingsSync.sha256Hex(rawBytes)
        val decoded = SettingsSync.decodeAssetBlob(rawSha, rawBytes)
        assertTrue(SettingsSync.verifyBlobDigest(rawSha, decoded))
    }
}
