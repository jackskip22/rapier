package app.rapier

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.file.Files

fun main() {
    val directory = Files.createTempDirectory("rapier-water-palettes-").toFile()
    var checks = 0
    fun expect(value: Boolean, label: String) { check(value) { label }; checks++ }
    fun refused(label: String, action: () -> Any?) {
        val result = runCatching(action)
        expect(result.isFailure, label)
    }
    fun entry(id: String, name: String, pigment: Any) = JSONObject().put("id", id).put("name", name).put("pigment", pigment)
    fun palette(id: String, name: String, entries: List<JSONObject>) = JSONObject().put("id", id).put("name", name).put("entries", JSONArray(entries))
    val mixture = JSONObject().put("coefficients", JSONArray(listOf(.42, -.03125, .625, .7, .2, .9, -1.0, .5)))
        .put("granulation", .73).put("staining", .11).put("source", "pigment")
        .put("finish", JSONObject().put("settling", .8).put("sheen", JSONArray(listOf(.9, .65, .2))).put("iridescence", .25))
    try {
        var granted = false
        val native = RapierWaterPro(directory) { granted }
        val path = File(directory, WaterPalettes.FILE_NAME)
        expect(!native.state().getBoolean("available") && native.state().getJSONArray("features").length() == 0, "Free app exposes no Water add-on")
        for (feature in ProGate.WATER_FEATURES) refused("Free Water $feature is refused") { native.authorize(feature) }
        refused("Free palette read is refused") { native.readPalettes() }
        refused("Free palette write is refused") { native.writePalettes(JSONObject().put("revision", "missing").put("palettes", JSONArray())) }
        expect(!path.exists(), "Free operations created no private palette file")
        granted = true
        for (feature in ProGate.WATER_FEATURES) expect(native.authorize(feature).getBoolean("authorized"), "Pro Water $feature opens")
        refused("Unrecognized feature cannot reach a Pro operation") { native.authorize("other") }
        val original = JSONArray(listOf(
            palette("garden", "Garden 🌱", listOf(entry("leaf", "Blue-green wash", mixture), entry("rose", "Rose", "quinacridone-rose"))),
            palette("earths", "Earths", listOf(entry("umber", "Umber", "burnt-umber")))
        ))
        val first = native.writePalettes(JSONObject().put("revision", "missing").put("palettes", original))
        val firstBytes = path.readBytes()
        val reopened = RapierWaterPro(directory) { true }.readPalettes()
        expect(reopened.toString() == first.toString(), "Reopening changed palette order, labels or spectral data")
        expect(reopened.getJSONArray("palettes").getJSONObject(0).getJSONArray("entries").getJSONObject(0).getJSONObject("pigment").similar(mixture), "Saved mixture lost spectral or specialty finish data")

        val changed = JSONArray(original.toString())
        changed.getJSONObject(0).put("name", "Garden dusk")
        changed.getJSONObject(0).put("entries", JSONArray(listOf(
            changed.getJSONObject(0).getJSONArray("entries").getJSONObject(1),
            changed.getJSONObject(0).getJSONArray("entries").getJSONObject(0)
        )))
        val second = native.writePalettes(JSONObject().put("revision", first.getString("revision")).put("palettes", JSONArray(listOf(changed.getJSONObject(1), changed.getJSONObject(0)))))
        val secondBytes = path.readBytes()
        refused("Stale palette writer cannot overwrite another session") { native.writePalettes(JSONObject().put("revision", first.getString("revision")).put("palettes", original)) }
        expect(path.readBytes().contentEquals(secondBytes), "Stale write changed palette bytes")
        expect(second.getJSONArray("palettes").getJSONObject(1).getString("name") == "Garden dusk", "Rename or reorder was lost")
        expect(second.getJSONArray("palettes").getJSONObject(1).getJSONArray("entries").getJSONObject(0).getString("id") == "rose", "Entry reorder was lost")
        val restored = File(directory, "restored").apply { mkdirs() }
        File(restored, WaterPalettes.FILE_NAME).writeBytes(secondBytes)
        expect(RapierWaterPro(restored) { true }.readPalettes().toString() == second.toString(), "Restored palette file changed colours or order")
        File(directory, ".water-palettes-interrupted.tmp").writeBytes(firstBytes)
        expect(native.readPalettes().toString() == second.toString(), "An interrupted write replaced the committed palettes")

        granted = false
        refused("Revoked Pro cannot read a kept palette") { native.readPalettes() }
        refused("Revoked Pro cannot delete a kept palette") { native.writePalettes(JSONObject().put("revision", second.getString("revision")).put("palettes", JSONArray())) }
        expect(path.readBytes().contentEquals(secondBytes), "Revocation deleted saved art")
        granted = true
        fun rejectDocument(label: String, values: JSONArray) {
            refused(label) { native.writePalettes(JSONObject().put("revision", second.getString("revision")).put("palettes", values)) }
            expect(path.readBytes().contentEquals(secondBytes), "$label changed retained bytes")
        }
        rejectDocument("Duplicate palette identity", JSONArray(listOf(original.getJSONObject(0), original.getJSONObject(0))))
        rejectDocument("Duplicate entry identity", JSONArray(listOf(palette("p", "Duplicate", listOf(entry("x", "One", "ultramarine"), entry("x", "Two", "lamp-black"))))))
        rejectDocument("Invalid surrogate name", JSONArray(listOf(palette("p", "Bad\uD800", emptyList()))))
        rejectDocument("Control character name", JSONArray(listOf(palette("p", "Bad\nname", emptyList()))))
        rejectDocument("Oversized palette count", JSONArray((0..WaterPalettes.MAX_PALETTES).map { palette("p$it", "Palette $it", emptyList()) }))
        rejectDocument("Oversized entry count", JSONArray(listOf(palette("p", "Palette", (0..WaterPalettes.MAX_ENTRIES).map { entry("e$it", "Entry $it", "ultramarine") }))))
        rejectDocument("Invalid spectral coefficient", JSONArray(listOf(palette("p", "Bad mix", listOf(entry("e", "Mix", JSONObject(mixture.toString()).put("coefficients", JSONArray(listOf(1, 2, 3, 4, 5, 6, 7, -1)))))))))
        val invalidFinish = JSONObject(mixture.toString()).put("finish", JSONObject().put("settling", .5)
            .put("sheen", JSONArray(listOf(0, 0, 2))).put("iridescence", .5))
        rejectDocument("Invalid specialty finish", JSONArray(listOf(palette("p", "Bad mix", listOf(entry("e", "Mix", invalidFinish))))))
        val overBytes = JSONArray((0 until 64).map { p -> palette("p$p", "Palette $p", (0 until 64).map { e -> entry("e$e", "Mix $e", mixture) }) })
        rejectDocument("Oversized palette bytes", overBytes)
        val removed = native.writePalettes(JSONObject().put("revision", second.getString("revision")).put("palettes", JSONArray(listOf(second.getJSONArray("palettes").getJSONObject(1)))))
        expect(removed.getJSONArray("palettes").length() == 1 && removed.getJSONArray("palettes").getJSONObject(0).getString("id") == "garden", "Explicit palette deletion removed another palette")

        path.writeBytes(byteArrayOf(0xC3.toByte(), 0x28))
        val corrupt = path.readBytes()
        refused("Malformed UTF-8 refuses opening") { native.readPalettes() }
        refused("Malformed file refuses overwrite") { native.writePalettes(JSONObject().put("revision", "missing").put("palettes", JSONArray())) }
        expect(path.readBytes().contentEquals(corrupt), "Corrupt kept data was silently discarded")
        println("PASS water-palettes native ($checks custody and Pro checks)")
    } finally { directory.deleteRecursively() }
}
