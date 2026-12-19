// SPDX-License-Identifier: AGPL-3.0-only
package app.rapier

import android.content.Context
import android.content.SharedPreferences
import app.rapier.sync.SettingsDocument
import app.rapier.sync.SettingsJson
import app.rapier.sync.SettingsLedgerEntry
import app.rapier.sync.SettingsOver
import app.rapier.sync.SettingsOwner
import app.rapier.sync.SettingsRecord
import app.rapier.sync.SettingsSync
import java.io.File
import java.util.TreeMap
import java.util.UUID

class RapierSettingsSync(
    private val context: Context,
    private val now: () -> Long = { System.currentTimeMillis() },
) {
    companion object {
        const val PREFERENCES_STORE = "RapierPreferences"
        const val WATER_PALETTES_KEY = "android/waterPalettes"
        private const val LOCAL_STATE_FILE = "rapier-personal-shelf.json"

        val DEVICE_ONLY_PREFERENCES: Set<String> = setOf("readOnly", "fontSize")

        private val ENUM_PREFERENCES: Map<String, Set<String>> = mapOf(
            "theme" to setOf("system", "light", "dark", "sepia"),
            "font" to setOf("sans", "serif", "mono"),
            "lineWidth" to setOf("narrow", "comfortable", "wide", "full"),
            "focus" to setOf("off", "sentence", "paragraph"),
            "notesSort" to setOf("edited", "created", "title"),
        )

        private val BOOLEAN_PREFERENCES: Set<String> = setOf(
            "typewriter",
            "spellcheck",
            "smartTypography",
            "codeLineNumbers",
            "showFrontmatter",
            "soundEffects",
            "voiceCommands",
            "rememberSyncDevice",
        )

        private val ACCENT_PATTERN = Regex("^(?:default|#[0-9a-fA-F]{6})$")
        private val DEFAULT_DOC_FONT_PATTERN = Regex("^(?:|serif|mono|hand|f[0-9a-f]{24})$")

        val TRAVELLING_PREFERENCES: Set<String> =
            ENUM_PREFERENCES.keys + BOOLEAN_PREFERENCES + setOf("accent", "defaultDocumentFont")

        fun isValidPreferenceValue(name: String, json: SettingsJson): Boolean = when {
            DEVICE_ONLY_PREFERENCES.contains(name) -> false
            ENUM_PREFERENCES.containsKey(name) -> json is SettingsJson.Str && ENUM_PREFERENCES.getValue(name).contains(json.value)
            BOOLEAN_PREFERENCES.contains(name) -> json is SettingsJson.Bool
            name == "accent" -> json is SettingsJson.Str && ACCENT_PATTERN.matches(json.value)
            name == "defaultDocumentFont" -> json is SettingsJson.Null ||
                (json is SettingsJson.Str && DEFAULT_DOC_FONT_PATTERN.matches(json.value))
            else -> false
        }
    }

    private val prefs: SharedPreferences =
        context.getSharedPreferences(PREFERENCES_STORE, Context.MODE_PRIVATE)
    private val stateFile = File(context.filesDir, LOCAL_STATE_FILE)
    private var applying = false

    val owner: SettingsOwner = loadOwner()

    init {
        captureChosenLocalSettings()
    }

    private fun loadOwner(): SettingsOwner {
        if (!stateFile.isFile) {
            return SettingsOwner(
                writer = UUID.randomUUID().toString().replace("-", ""),
                now = now,
                onApply = ::applyToAndroid,
            )
        }
        return try {
            val root = SettingsSync.parseJson(stateFile.readBytes(), "personal_invalid") as SettingsJson.Obj
            val writer = (root.entries["writer"] as? SettingsJson.Str)?.value
                ?: UUID.randomUUID().toString().replace("-", "")
            val recordsObj = root.entries["records"] as? SettingsJson.Obj ?: SettingsJson.Obj(emptyMap())
            val records = SettingsSync.parseRecordsMap(recordsObj, "personal_invalid")
            val blobsObj = root.entries["blobs"] as? SettingsJson.Obj ?: SettingsJson.Obj(emptyMap())
            val blobs = TreeMap<String, SettingsJson.Obj>(Comparator { a, b -> a.compareTo(b) })
            for ((k, v) in blobsObj.entries) {
                if (v is SettingsJson.Obj) blobs[k] = v
            }
            val declined = ((root.entries["declinedPlugins"] as? SettingsJson.Arr)?.items ?: emptyList())
                .mapNotNull { (it as? SettingsJson.Str)?.value }
                .toSet()
            val ledger = ((root.entries["ledger"] as? SettingsJson.Arr)?.items ?: emptyList())
                .mapNotNull { item ->
                    val obj = item as? SettingsJson.Obj ?: return@mapNotNull null
                    val key = (obj.entries["key"] as? SettingsJson.Str)?.value ?: return@mapNotNull null
                    val value = obj.entries["value"] ?: return@mapNotNull null
                    val by = (obj.entries["by"] as? SettingsJson.Str)?.value ?: return@mapNotNull null
                    val n = (obj.entries["n"] as? SettingsJson.IntNum)?.value ?: return@mapNotNull null
                    val at = (obj.entries["at"] as? SettingsJson.IntNum)?.value ?: return@mapNotNull null
                    val overObj = obj.entries["over"] as? SettingsJson.Obj ?: return@mapNotNull null
                    val overBy = (overObj.entries["by"] as? SettingsJson.Str)?.value ?: return@mapNotNull null
                    val overN = (overObj.entries["n"] as? SettingsJson.IntNum)?.value ?: return@mapNotNull null
                    SettingsLedgerEntry(key = key, value = value, by = by, n = n, at = at, over = SettingsOver(overBy, overN))
                }
            SettingsOwner(
                writer = writer,
                initialRecords = records,
                initialBlobs = blobs,
                initialLedger = ledger,
                initialDeclinedPlugins = declined,
                now = now,
                onApply = ::applyToAndroid,
            )
        } catch (_: Exception) {
            SettingsOwner(
                writer = UUID.randomUUID().toString().replace("-", ""),
                now = now,
                onApply = ::applyToAndroid,
            )
        }
    }

    @Synchronized
    private fun persistLocalState() {
        val snap = owner.snapshot()
        val recordsObj = TreeMap<String, SettingsJson>(Comparator { a, b -> a.compareTo(b) })
        for ((k, r) in snap.records) {
            recordsObj[k] = SettingsJson.Obj(
                mapOf(
                    "by" to SettingsJson.Str(r.by),
                    "n" to SettingsJson.IntNum(r.n),
                    "value" to r.value,
                )
            )
        }
        val blobsObj = TreeMap<String, SettingsJson>(Comparator { a, b -> a.compareTo(b) })
        for ((k, b) in snap.blobs) blobsObj[k] = b
        val ledgerArr = SettingsJson.Arr(
            owner.ledger().map { entry ->
                SettingsJson.Obj(
                    mapOf(
                        "at" to SettingsJson.IntNum(entry.at),
                        "by" to SettingsJson.Str(entry.by),
                        "key" to SettingsJson.Str(entry.key),
                        "n" to SettingsJson.IntNum(entry.n),
                        "over" to SettingsJson.Obj(
                            mapOf(
                                "by" to SettingsJson.Str(entry.over.by),
                                "n" to SettingsJson.IntNum(entry.over.n),
                            )
                        ),
                        "value" to entry.value,
                    )
                )
            }
        )
        val declinedArr = SettingsJson.Arr(owner.declinedPlugins().sorted().map { SettingsJson.Str(it) })
        val root = SettingsJson.Obj(
            mapOf(
                "blobs" to SettingsJson.Obj(blobsObj),
                "declinedPlugins" to declinedArr,
                "ledger" to ledgerArr,
                "records" to SettingsJson.Obj(recordsObj),
                "writer" to SettingsJson.Str(owner.writer),
            )
        )
        val tmp = File(stateFile.parentFile, "$LOCAL_STATE_FILE.tmp")
        tmp.writeBytes(SettingsSync.canonicalJson(root).toByteArray(Charsets.UTF_8))
        if (!tmp.renameTo(stateFile)) {
            stateFile.writeBytes(tmp.readBytes())
            tmp.delete()
        }
    }

    @Synchronized
    fun captureChosenLocalSettings() {
        if (applying) return
        val all = prefs.all
        for (name in TRAVELLING_PREFERENCES) {
            if (!all.containsKey(name)) continue
            val jsonValue: SettingsJson = when (val raw = all[name]) {
                is Boolean -> SettingsJson.Bool(raw)
                is String -> SettingsJson.Str(raw)
                else -> continue
            }
            if (!isValidPreferenceValue(name, jsonValue)) continue
            owner.set("preference/$name", jsonValue)
        }
        val waterJsonText = readWaterJson()
        if (waterJsonText.isNotBlank() && waterJsonText != "[]") {
            try {
                val parsed = SettingsSync.parseJsonText(waterJsonText, "personal_invalid")
                owner.set(WATER_PALETTES_KEY, parsed)
            } catch (_: Exception) {
            }
        }
        persistLocalState()
    }

    private fun waterStore() = WaterPalettes(File(context.filesDir, WaterPalettes.FILE_NAME))
    private fun readWaterJson(): String = waterStore().read().getJSONArray("palettes").toString()
    private fun writeWaterJson(rawJson: String) {
        val store = waterStore()
        store.write(store.read().getString("revision"), org.json.JSONArray(rawJson))
    }

    @Synchronized
    fun recordPreferenceChange(name: String, rawValue: Any?) {
        if (applying || DEVICE_ONLY_PREFERENCES.contains(name) || !TRAVELLING_PREFERENCES.contains(name)) return
        val jsonValue: SettingsJson = when (rawValue) {
            null -> SettingsJson.Null
            is Boolean -> SettingsJson.Bool(rawValue)
            is String -> SettingsJson.Str(rawValue)
            else -> return
        }
        if (!isValidPreferenceValue(name, jsonValue)) return
        val edit = prefs.edit()
        when (jsonValue) {
            is SettingsJson.Null -> edit.remove(name)
            is SettingsJson.Bool -> edit.putBoolean(name, jsonValue.value)
            is SettingsJson.Str -> edit.putString(name, jsonValue.value)
            else -> return
        }
        edit.commit()
        owner.set("preference/$name", jsonValue)
        persistLocalState()
    }

    @Synchronized
    fun recordWaterPalettes(rawJson: String) {
        if (applying) return
        writeWaterJson(rawJson)
        val normalized = readWaterJson()
        val parsed = SettingsSync.parseJsonText(normalized, "personal_invalid")
        owner.set(WATER_PALETTES_KEY, parsed)
        persistLocalState()
    }

    @Synchronized
    fun recordPluginInstalled(pluginId: String) {
        owner.set("plugin/$pluginId", SettingsJson.Bool(true))
        persistLocalState()
    }

    @Synchronized
    fun declinePluginLocally(pluginId: String) {
        owner.declinePlugin(pluginId)
        persistLocalState()
    }

    fun isPluginWished(pluginId: String): Boolean = owner.isPluginWished(pluginId)

    @Synchronized
    fun exportSettingsBytes(): ByteArray {
        captureChosenLocalSettings()
        return owner.encode()
    }

    @Synchronized
    fun importSettingsBytes(remoteBytes: ByteArray, baselineBytes: ByteArray? = null): ByteArray {
        captureChosenLocalSettings()
        val remoteDoc = SettingsSync.decode(remoteBytes)
        val baselineDoc = baselineBytes?.let(SettingsSync::decode)
        owner.commit(remoteDoc, baselineDoc)
        persistLocalState()
        return owner.encode()
    }

    @Synchronized
    fun ledger(): List<SettingsLedgerEntry> = owner.ledger()

    @Synchronized
    fun restore(entry: SettingsLedgerEntry): ByteArray {
        owner.restore(entry)
        persistLocalState()
        return owner.encode()
    }

    private fun applyToAndroid(doc: SettingsDocument) {
        applying = true
        try {
            val edit = prefs.edit()
            var mutatedPrefs = false
            for ((key, row) in doc.records) {
                if (key.startsWith("preference/")) {
                    val name = key.removePrefix("preference/")
                    if (DEVICE_ONLY_PREFERENCES.contains(name) || !isValidPreferenceValue(name, row.value)) continue
                    if (name == "defaultDocumentFont" && row.value is SettingsJson.Str && row.value.value.startsWith("f")) {
                        val fontRecord = doc.records["font/${row.value.value}"]
                        val content = ((fontRecord?.value as? SettingsJson.Obj)?.entries?.get("content") as? SettingsJson.Str)?.value
                        if (content == null || !doc.blobs.containsKey(content)) continue
                    }
                    when (val v = row.value) {
                        is SettingsJson.Null -> {
                            if (prefs.contains(name)) {
                                edit.remove(name)
                                mutatedPrefs = true
                            }
                        }
                        is SettingsJson.Bool -> {
                            if (!prefs.contains(name) || prefs.getBoolean(name, !v.value) != v.value) {
                                edit.putBoolean(name, v.value)
                                mutatedPrefs = true
                            }
                        }
                        is SettingsJson.Str -> {
                            if (prefs.getString(name, null) != v.value) {
                                edit.putString(name, v.value)
                                mutatedPrefs = true
                            }
                        }
                        else -> {}
                    }
                } else if (key == WATER_PALETTES_KEY && row.value !is SettingsJson.Null) {
                    val encoded = SettingsSync.canonicalJson(row.value)
                    val current = try { SettingsSync.canonicalJson(SettingsSync.parseJsonText(readWaterJson(), "personal_invalid")) } catch (_: Exception) { "" }
                    if (current != encoded) writeWaterJson(encoded)
                }
            }
            if (mutatedPrefs) edit.commit()
        } finally {
            applying = false
        }
    }
}
