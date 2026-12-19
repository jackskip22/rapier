// SPDX-License-Identifier: AGPL-3.0-only
package app.rapier

import android.app.Application
import android.content.Context
import app.rapier.sync.SettingsDocument
import app.rapier.sync.SettingsJson
import app.rapier.sync.SettingsOwner
import app.rapier.sync.SettingsSync
import java.io.File
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class AndroidSettingsSyncTest {

    private fun locateVectorsFile(): File {
        val candidates = listOf(
            File("../../tools/sync-vectors/settings-sync-vectors.json"),
            File("../../../tools/sync-vectors/settings-sync-vectors.json"),
            File("../tools/sync-vectors/settings-sync-vectors.json"),
            File("repo/tools/sync-vectors/settings-sync-vectors.json"),
        )
        return candidates.firstOrNull { it.isFile }
            ?: error("Could not locate settings-sync-vectors.json from ${File(".").absolutePath}")
    }

    @Test
    fun everyTravellingAndroidPreferenceSyncsWhileDeviceOnlySettingsNeverTravel() {
        val app = RuntimeEnvironment.getApplication()
        val prefs = app.getSharedPreferences(RapierSettingsSync.PREFERENCES_STORE, Context.MODE_PRIVATE)
        prefs.edit()
            .putString("theme", "sepia")
            .putString("accent", "#12a594")
            .putString("font", "serif")
            .putString("defaultDocumentFont", "mono")
            .putString("lineWidth", "wide")
            .putString("focus", "paragraph")
            .putBoolean("typewriter", true)
            .putBoolean("spellcheck", false)
            .putBoolean("smartTypography", true)
            .putBoolean("codeLineNumbers", true)
            .putBoolean("showFrontmatter", true)
            .putBoolean("soundEffects", true)
            .putBoolean("voiceCommands", false)
            .putBoolean("rememberSyncDevice", true)
            .putString("notesSort", "created")
            .putBoolean("readOnly", true)
            .putString("fontSize", "xl")
            .commit()

        app.getSharedPreferences("RapierLauncherIcon", Context.MODE_PRIVATE).edit().putString("launcher_icon", "ink").commit()
        app.getSharedPreferences("RapierBilling", Context.MODE_PRIVATE).edit().putBoolean("pro_lifetime_entitled", true).commit()
        app.getSharedPreferences("RapierReviewAccess", Context.MODE_PRIVATE).edit().putBoolean("enabled", true).commit()

        var clock = 1759654800000L
        val syncA = RapierSettingsSync(app) { clock }
        syncA.recordWaterPalettes("""[{"id":"own-1","name":"Ochre Wash","entries":[{"id":"e-1","name":"Ochre","pigment":"ochre"},{"id":"e-2","name":"Ultramarine","pigment":"ultramarine"}]}]""")

        val exported = syncA.exportSettingsBytes()
        val exportedText = String(exported, Charsets.UTF_8)
        assertFalse("readOnly must never enter .rapier-settings.json", exportedText.contains("readOnly"))
        assertFalse("fontSize must never enter .rapier-settings.json", exportedText.contains("fontSize"))
        assertFalse("launcher_icon must never enter .rapier-settings.json", exportedText.contains("launcher_icon"))
        assertFalse("pro_lifetime_entitled must never enter .rapier-settings.json", exportedText.contains("pro_lifetime_entitled"))
        assertFalse("ledger must never enter .rapier-settings.json", exportedText.contains("\"ledger\""))

        prefs.edit().clear()
            .putBoolean("readOnly", false)
            .putString("fontSize", "sm")
            .commit()
        File(app.filesDir, "rapier-personal-shelf.json").delete()

        clock = 1759741200000L
        val syncB = RapierSettingsSync(app) { clock }
        syncB.importSettingsBytes(exported)

        assertEquals("sepia", prefs.getString("theme", null))
        assertEquals("#12a594", prefs.getString("accent", null))
        assertEquals("serif", prefs.getString("font", null))
        assertEquals("mono", prefs.getString("defaultDocumentFont", null))
        assertEquals("wide", prefs.getString("lineWidth", null))
        assertEquals("paragraph", prefs.getString("focus", null))
        assertTrue(prefs.getBoolean("typewriter", false))
        assertFalse(prefs.getBoolean("spellcheck", true))
        assertTrue(prefs.getBoolean("smartTypography", false))
        assertTrue(prefs.getBoolean("codeLineNumbers", false))
        assertTrue(prefs.getBoolean("showFrontmatter", false))
        assertTrue(prefs.getBoolean("soundEffects", false))
        assertFalse(prefs.getBoolean("voiceCommands", true))
        assertTrue(prefs.getBoolean("rememberSyncDevice", false))
        assertEquals("created", prefs.getString("notesSort", null))

        assertFalse(prefs.getBoolean("readOnly", true))
        assertEquals("sm", prefs.getString("fontSize", null))
        assertTrue(WaterPalettes(java.io.File(app.filesDir, WaterPalettes.FILE_NAME)).read().toString().contains("Ochre Wash"))
    }

    @Test
    fun offlineLaterChoiceWinsReplacedChoiceStaysInLocalLedgerAndRestoreWinsEverywhere() {
        val app = RuntimeEnvironment.getApplication()
        val prefs = app.getSharedPreferences(RapierSettingsSync.PREFERENCES_STORE, Context.MODE_PRIVATE)
        prefs.edit().clear().commit()
        File(app.filesDir, "rapier-personal-shelf.json").delete()

        val mon = 1759654800000L
        val tue = mon + 86_400_000L
        val wed = tue + 86_400_000L
        var phoneClock = mon

        val phone = RapierSettingsSync(app) { phoneClock }
        phone.recordPreferenceChange("theme", "dark")
        val phoneBaseline = phone.exportSettingsBytes()

        val laptop = SettingsOwner(writer = "e".repeat(32), now = { tue })
        laptop.set("preference/theme", SettingsJson.Str("light"))
        laptop.set("preference/androidOfferShown", SettingsJson.Bool(true))
        laptop.set(
            "web/readerLayout",
            SettingsJson.Obj(mapOf("columns" to SettingsJson.IntNum(2L), "label" to SettingsJson.Str("café"))),
        )
        val fromWeb = laptop.encode()

        phoneClock = wed
        val mergedOnPhone = phone.importSettingsBytes(fromWeb, phoneBaseline)
        assertEquals("light", prefs.getString("theme", null))

        val decodedMerged = SettingsSync.decode(mergedOnPhone)
        assertEquals(SettingsJson.Bool(true), decodedMerged.records["preference/androidOfferShown"]?.value)
        assertNotNull(decodedMerged.records["web/readerLayout"])

        val kept = phone.ledger().single { it.key == "preference/theme" }
        assertEquals(SettingsJson.Str("dark"), kept.value)

        val restoredBytes = phone.restore(kept)
        assertEquals("dark", prefs.getString("theme", null))
        assertTrue(phone.ledger().none { it.key == "preference/theme" })

        laptop.commit(SettingsSync.decode(restoredBytes), laptop.snapshot())
        assertEquals(SettingsJson.Str("dark"), laptop.values("preference/")["theme"])
        assertEquals(SettingsJson.Str("light"), laptop.ledger().single { it.key == "preference/theme" }.value)
    }

    @Test
    fun pluginWishTravelsAndDeletingDeclinesLocallyWithoutRemovingWish() {
        val app = RuntimeEnvironment.getApplication()
        File(app.filesDir, "rapier-personal-shelf.json").delete()
        val phone = RapierSettingsSync(app) { 1759654800000L }

        val web = SettingsOwner(writer = "a".repeat(32), now = { 1759654800000L })
        web.set("plugin/math", SettingsJson.Bool(true))
        web.set("plugin/mermaid", SettingsJson.Bool(true))

        phone.importSettingsBytes(web.encode())
        assertTrue(phone.isPluginWished("math"))
        assertTrue(phone.isPluginWished("mermaid"))

        phone.declinePluginLocally("mermaid")
        assertFalse(phone.isPluginWished("mermaid"))
        assertTrue(phone.isPluginWished("math"))

        val afterDecline = SettingsSync.decode(phone.exportSettingsBytes())
        assertEquals(SettingsJson.Bool(true), afterDecline.records["plugin/mermaid"]?.value)
        assertEquals(SettingsJson.Bool(true), afterDecline.records["plugin/math"]?.value)
    }

    @Test
    fun sharedVectorFileAgreesByteForByteWithAppModule() {
        val vectors = SettingsSync.parseJson(locateVectorsFile().readBytes()) as SettingsJson.Obj
        val cases = (vectors.entries["mergeAndCodecCases"] as SettingsJson.Arr).items
        val crossPlatform = cases.map { it as SettingsJson.Obj }
            .single { (it.entries["id"] as SettingsJson.Str).value == "v07-single-side-keys-preserved" }
        val expectedJson = (crossPlatform.entries["expectedJson"] as SettingsJson.Str).value
        val expectedSha256 = (crossPlatform.entries["expectedSha256"] as SettingsJson.Str).value

        val decoded = SettingsSync.decode(expectedJson.toByteArray(Charsets.UTF_8))
        val reEncoded = SettingsSync.encode(decoded)
        assertEquals(expectedJson, String(reEncoded, Charsets.UTF_8))
        assertEquals(expectedSha256, SettingsSync.sha256Hex(reEncoded))
    }
}
