package app.rapier

import android.app.Activity
import com.google.android.play.core.assetpacks.model.AssetPackStatus
import com.google.android.play.core.assetpacks.AssetPackException
import com.google.android.play.core.assetpacks.AssetPackManager
import com.google.android.play.core.assetpacks.AssetPackManagerFactory
import com.google.android.play.core.assetpacks.AssetPackState
import com.google.android.play.core.assetpacks.AssetPackStateUpdateListener
import java.io.File
import java.util.Locale
import org.json.JSONObject

internal object PluginPack {
    class Pack(val name: String, val noun: String, val carries: List<String>, val group: String = name) {
        val files: Map<String, Long> by lazy { FILES.filterKeys { PACK_OF[it] == name } }
        val plugins: List<String> by lazy { files.keys.map(::pluginOf).distinct() }
        val deviceBytes: Long by lazy { files.values.sum() }
    }

    val PACKS = listOf(
        Pack("rapierplugins", "math and diagrams", listOf("math", "diagrams")),
        Pack("rapierdocument", "PDF import", listOf("PDF import", "font subsetting", "the Document layout")),
        Pack("rapierocr", "text in pictures", listOf("text in pictures")),
        Pack("rapierborders", "page borders", listOf("page borders"), "borders"),
        Pack("rapierletters", "letter sets", listOf("letter sets"), "letters"),
        Pack("rapierelementsac", "Elements", listOf("Elements"), "elements"),
        Pack("rapierelementsdn", "Elements", listOf("Elements"), "elements"),
        Pack("rapierelementsoz", "Elements", listOf("Elements"), "elements"),
    )
    fun group(pack: Pack): List<Pack> = PACKS.filter { it.group == pack.group }
    const val PATH = "/plugins/"
    const val DIRECTORY = "plugins"

    val FILES: Map<String, Long> = RapierPluginFiles.FILES
    val PACK_OF: Map<String, String> = RapierPluginFiles.PACKS
    val PLUGINS: List<String> = FILES.keys.map(::pluginOf).distinct()
    fun pluginOf(id: String): String = id.removePrefix("rapier-").substringBefore('-')

    fun transferEstimate(pack: Pack): Long = group(pack).sumOf { it.deviceBytes } * 2 / 5

    const val UNKNOWN = 0; const val PENDING = 1; const val DOWNLOADING = 2; const val TRANSFERRING = 3; const val COMPLETED = 4
    const val FAILED = 5; const val CANCELED = 6; const val WAITING_FOR_WIFI = 7; const val NOT_INSTALLED = 8
    const val REQUIRES_USER_CONFIRMATION = 9
    const val NETWORK_ERROR = -6; const val INSUFFICIENT_STORAGE = -10; const val API_NOT_AVAILABLE = -5
    const val APP_NOT_OWNED = -13; const val UNRECOGNIZED_INSTALLATION = -15; const val ACCESS_DENIED = -7
    const val APP_UNAVAILABLE = -1; const val PACK_UNAVAILABLE = -2

    const val PDF_KEY = "rapier-pdf"

    fun known(id: String): Boolean = id in FILES

    fun admit(id: String): String {
        require(known(id) || id == PDF_KEY) { "unknown plug-in resource: refused" }
        return id
    }

    fun packFor(id: String): Pack {
        val file = if (id == PDF_KEY) FILES.keys.first { it.startsWith("$PDF_KEY-") } else admit(id)
        return PACKS.first { it.name == PACK_OF[file] }
    }

    fun idForPath(path: String?): String? = path?.takeIf { it.startsWith(PATH) }?.substring(PATH.length)?.takeIf(::known)

    fun file(assetsPath: String?, id: String): File? {
        if (assetsPath == null || !known(id)) return null
        return File(File(assetsPath, DIRECTORY), id).takeIf { it.isFile && it.length() == FILES.getValue(id) }
    }

    fun complete(assetsPath: String?, pack: Pack): Boolean = pack.files.keys.all { file(assetsPath, it) != null }

    fun status(playStatus: Int?, onDevice: Boolean, failed: Boolean = false): String = when {
        onDevice -> "ready"
        failed -> "error"
        playStatus in setOf(PENDING, DOWNLOADING, TRANSFERRING, WAITING_FOR_WIFI, REQUIRES_USER_CONFIRMATION) -> "downloading"
        playStatus == FAILED || playStatus == COMPLETED -> "error"
        else -> "absent"
    }

    fun progress(downloaded: Long, total: Long): Int = if (total <= 0L) 0 else (downloaded * 100L / total).coerceIn(0L, 100L).toInt()

    private fun megabytes(bytes: Long): String = String.format(Locale.ROOT, "%.1f", bytes / 1_000_000.0)

    private fun list(items: List<String>): String = if (items.size < 2) items.joinToString() else items.dropLast(1).joinToString(", ") + " and " + items.last()

    fun words(pack: Pack, phase: String, playBytes: Long = 0L): String = when (phase) {
        "prompt" -> "\u2022 " + (if (playBytes > 0L) megabytes(playBytes) + " MB" else "About " + megabytes(transferEstimate(pack)).removeSuffix(".0") + " MB") +
            " from Google Play, once.\n\u2022 " + list(pack.carries).replaceFirstChar { it.uppercase() } + ".\n\u2022 Works offline."
        "delete" -> "\u2022 Google Play removes " + list(pack.carries) + (if (pack.carries.size > 1) " together." else ".")
        "error" -> "Google Play could not bring ${pack.noun}. Tap retry."
        else -> ""
    }

    fun failure(errorCode: Int, what: String, retry: String = "tap retry", deviceBytes: Long = 0L, appName: String = "Rapier"): String = when (errorCode) {
        NETWORK_ERROR -> "Google Play could not download $what: this device is offline. Connect and $retry."
        INSUFFICIENT_STORAGE -> if (deviceBytes > 0L) "Google Play needs " + megabytes(deviceBytes) + " MB free on this device for $what. Free some space and $retry."
            else "Google Play needs more free space on this device for $what. Free some space and $retry."
        APP_NOT_OWNED, UNRECOGNIZED_INSTALLATION, APP_UNAVAILABLE, PACK_UNAVAILABLE ->
            "Google Play brings $what only to $appName installed from Google Play."
        API_NOT_AVAILABLE, ACCESS_DENIED -> "Google Play on this device cannot bring $what. Update Google Play and $retry."
        else -> "Google Play could not bring $what (code $errorCode). " + retry.replaceFirstChar { it.uppercase() } + "."
    }
    fun failure(errorCode: Int, pack: Pack): String = failure(errorCode, pack.noun, deviceBytes = pack.deviceBytes)
}

internal class RapierPluginPack(private val activity: MainActivity,
    managerFactory: () -> AssetPackManager = { AssetPackManagerFactory.getInstance(activity.applicationContext) }) {
    private val manager: AssetPackManager by lazy(managerFactory)
    private var started = false
    private class Held {
        var play: AssetPackState? = null
        var playBytes = 0L
        var confirming = false
        var failure: String? = null
        val waiting = mutableListOf<(Result<JSONObject>) -> Unit>()
    }
    private val held = PluginPack.PACKS.associate { it.name to Held() }
    private val listener = AssetPackStateUpdateListener { state ->
        PluginPack.PACKS.firstOrNull { it.name == state.name() }?.let { pack -> activity.runOnUiThread { changed(pack, state) } }
    }
    @Volatile private var destroyed = false

    fun start() {
        if (started || destroyed) return
        started = true
        manager.registerListener(listener)
        manager.getPackStates(PluginPack.PACKS.map { it.name }).addOnSuccessListener { states ->
            PluginPack.PACKS.forEach { pack -> states.packStates()[pack.name]?.let { changed(pack, it) } }
        }
    }

    private fun assetsPath(pack: PluginPack.Pack): String? = try { manager.getPackLocation(pack.name)?.assetsPath() } catch (_: Throwable) { null }

    fun file(id: String): File? = if (PluginPack.known(id)) PluginPack.file(assetsPath(PluginPack.packFor(id)), id) else null

    data class PackSnapshot(val play: AssetPackState?, val playBytes: Long, val failure: String?)
    data class Snapshot(val packs: Map<String, PackSnapshot>)
    fun snapshot() = Snapshot(held.mapValues { (_, it) -> PackSnapshot(it.play, it.playBytes, it.failure) })
    private fun snapshot(pack: PluginPack.Pack) = held.getValue(pack.name).let { PackSnapshot(it.play, it.playBytes, it.failure) }

    fun coldState(): JSONObject = JSONObject().put("packs", org.json.JSONArray())

    private fun state(pack: PluginPack.Pack, snapshot: PackSnapshot = snapshot(pack),
        groupBytes: Long = groupPlayBytes(pack, snapshot)): JSONObject {
        val state = snapshot.play
        val progress = if (state == null) 0 else if (state.status() == AssetPackStatus.TRANSFERRING) {
            state.transferProgressPercentage().coerceIn(0, 100)
        } else PluginPack.progress(state.bytesDownloaded(), state.totalBytesToDownload())
        return JSONObject()
            .put("pack", pack.name)
            .put("status", PluginPack.status(state?.status(), PluginPack.complete(assetsPath(pack), pack), snapshot.failure != null))
            .put("progress", progress)
            .put("error", snapshot.failure ?: JSONObject.NULL)
            .put("plugins", pack.plugins.joinToString(","))
            .put("words", JSONObject()
                .put("prompt", PluginPack.words(pack, "prompt", groupBytes))
                .put("delete", PluginPack.words(pack, "delete"))
                .put("error", snapshot.failure ?: PluginPack.words(pack, "error")))
    }

    private fun groupPlayBytes(pack: PluginPack.Pack, snapshot: PackSnapshot): Long {
        val bytes = PluginPack.group(pack).map { if (it === pack) snapshot.playBytes else held.getValue(it.name).playBytes }
        return if (bytes.all { it > 0L }) bytes.sum() else 0L
    }

    fun status(id: String, snapshot: Snapshot): JSONObject {
        val pack = PluginPack.packFor(PluginPack.admit(id))
        val sizes = PluginPack.group(pack).map { snapshot.packs.getValue(it.name).playBytes }
        return state(pack, snapshot.packs.getValue(pack.name), if (sizes.all { it > 0L }) sizes.sum() else 0L)
    }

    fun ensure(id: String, done: (Result<JSONObject>) -> Unit) {
        val pack = PluginPack.packFor(PluginPack.admit(id))
        check(!destroyed) { "Rapier closed" }
        if (PluginPack.complete(assetsPath(pack), pack)) { done(Result.success(state(pack))); return }
        start()
        val slot = held.getValue(pack.name)
        slot.waiting += done
        if (slot.waiting.size > 1) return
        slot.failure = null
        slot.confirming = false
        manager.fetch(listOf(pack.name))
            .addOnSuccessListener { states ->
                if (states.totalBytes() > 0L) slot.playBytes = states.totalBytes()
                states.packStates()[pack.name]?.let { changed(pack, it) }
            }
            .addOnFailureListener { error -> settle(pack, PluginPack.failure((error as? AssetPackException)?.errorCode ?: 0, pack)) }
        publish(pack)
    }

    fun remove(id: String, done: (Result<JSONObject>) -> Unit) {
        val asked = PluginPack.packFor(PluginPack.admit(id))
        fun next(rest: List<PluginPack.Pack>) {
            val pack = rest.firstOrNull() ?: return done(Result.success(state(asked)))
            manager.removePack(pack.name)
                .addOnSuccessListener { held.getValue(pack.name).let { it.play = null; it.failure = null }; publish(pack); next(rest.drop(1)) }
                .addOnFailureListener { error -> done(Result.failure(IllegalStateException(PluginPack.failure((error as? AssetPackException)?.errorCode ?: 0, pack)))) }
        }
        next(PluginPack.group(asked))
    }

    private fun changed(pack: PluginPack.Pack, state: AssetPackState) {
        if (destroyed) return
        val slot = held.getValue(pack.name)
        slot.play = state
        if (state.totalBytesToDownload() > 0L) slot.playBytes = state.totalBytesToDownload()
        when (state.status()) {
            AssetPackStatus.COMPLETED -> settle(pack, if (PluginPack.complete(assetsPath(pack), pack)) null else "Google Play's copy of ${pack.noun} is incomplete. Tap retry.")
            AssetPackStatus.FAILED -> if (slot.waiting.isNotEmpty()) settle(pack, PluginPack.failure(state.errorCode(), pack))
            AssetPackStatus.CANCELED -> if (slot.waiting.isNotEmpty()) settle(pack, "Google Play's download was canceled. Tap retry.")
            AssetPackStatus.WAITING_FOR_WIFI, AssetPackStatus.REQUIRES_USER_CONFIRMATION -> if (!slot.confirming && slot.waiting.isNotEmpty()) {
                slot.confirming = true
                manager.showConfirmationDialog(activity).addOnSuccessListener { result ->
                    if (result != Activity.RESULT_OK) settle(pack, "Google Play's download was declined. Tap retry to ask again.")
                }.addOnFailureListener { error ->
                    settle(pack, PluginPack.failure((error as? AssetPackException)?.errorCode ?: 0, pack))
                }
            }
            AssetPackStatus.UNKNOWN, AssetPackStatus.NOT_INSTALLED, AssetPackStatus.PENDING,
            AssetPackStatus.DOWNLOADING, AssetPackStatus.TRANSFERRING -> Unit
        }
        publish(pack)
    }

    private fun settle(pack: PluginPack.Pack, message: String?) {
        val slot = held.getValue(pack.name)
        slot.failure = message
        val done = slot.waiting.toList()
        slot.waiting.clear()
        val result: Result<JSONObject> = if (message == null) Result.success(state(pack)) else Result.failure(IllegalStateException(message))
        done.forEach { it(result) }
        publish(pack)
    }

    private fun publish(pack: PluginPack.Pack) {
        if (!destroyed) activity.postHostEvent("resources.changed", state(pack))
    }

    fun destroy() {
        destroyed = true
        if (started) try { manager.unregisterListener(listener) } catch (_: Throwable) {}
        val done = held.values.flatMap { it.waiting.toList().also { _ -> it.waiting.clear() } }
        done.forEach { it(Result.failure(IllegalStateException("Rapier closed before Google Play finished"))) }
    }
}
