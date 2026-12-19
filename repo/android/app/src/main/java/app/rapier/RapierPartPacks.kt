package app.rapier

import android.app.Activity
import android.util.Log
import com.google.android.play.core.assetpacks.AssetPackException
import com.google.android.play.core.assetpacks.AssetPackManager
import com.google.android.play.core.assetpacks.AssetPackManagerFactory
import com.google.android.play.core.assetpacks.AssetPackState
import com.google.android.play.core.assetpacks.AssetPackStateUpdateListener
import com.google.android.play.core.assetpacks.model.AssetPackErrorCode
import com.google.android.play.core.assetpacks.model.AssetPackStatus
import java.io.File
import org.json.JSONObject

internal object PartPacks {
    class Pack(val part: String, val name: String, val noun: String) {
        val file = "rapier-$part.txt"
        val path = "/assets/${PartPacks.DIRECTORY}/$file"
    }

    val PACKS = listOf(
        Pack("drawing", "rapierdrawing", "Draw"),
        Pack("notes", "rapiernotes", "Notes"),
        Pack("document", "rapierdocument", "the Document layout"),
        Pack("presets", "rapierpresets", "the Gallery"),
        Pack("jxlcomplete", "rapierjxlcomplete", "JPEG XL Complete"),
    )

    val COMPLETE_COMPANIONS = listOf(
        Pack("jxlexample", "rapierjxlcomplete", "JPEG XL Complete"),
        Pack("jxlclip", "rapierjxlcomplete", "JPEG XL Complete"),
        Pack("jxlbig", "rapierjxlcomplete", "JPEG XL Complete"),
        Pack("mediabunny", "rapierjxlcomplete", "JPEG XL Complete"),
        Pack("jxlglitch", "rapierjxlcomplete", "JPEG XL Complete"),
        Pack("jxlmax", "rapierjxlcomplete", "JPEG XL Complete"),
    )

    val MEMBERS = if (BuildConfig.NATIVE_APP == "watercolor") emptyList() else PACKS + COMPLETE_COMPANIONS

    const val DIRECTORY = "parts"

    fun forPart(id: String): Pack? = MEMBERS.firstOrNull { it.part == id }
    fun forPath(path: String?): Pack? = MEMBERS.firstOrNull { it.path == path }

    fun carried(assets: android.content.res.AssetManager, pack: Pack): Boolean =
        runCatching { assets.open("$DIRECTORY/${pack.file}").use { it.read() >= 0 } }.getOrDefault(false)

    fun stalled(status: Int, errorCode: Int): Boolean = errorCode != AssetPackErrorCode.NO_ERROR &&
        status in setOf(AssetPackStatus.UNKNOWN, AssetPackStatus.NOT_INSTALLED, AssetPackStatus.PENDING)

    fun file(assetsPath: String?, pack: Pack): File? =
        assetsPath?.let { File(File(it, DIRECTORY), pack.file) }?.takeIf { it.isFile && it.length() > 0L }

    fun failure(errorCode: Int, pack: Pack): String =
        PluginPack.failure(errorCode, pack.noun, "try again", appName = BuildConfig.APP_DISPLAY_NAME)

    fun progress(downloaded: Long, total: Long): Double = if (total <= 0L) 0.0 else (downloaded.toDouble() / total).coerceIn(0.0, 1.0)

    fun event(part: String, status: Int, downloaded: Long, total: Long): JSONObject? {
        val phase = when (status) {
            AssetPackStatus.UNKNOWN, AssetPackStatus.NOT_INSTALLED, AssetPackStatus.PENDING -> "waiting"
            AssetPackStatus.DOWNLOADING -> "downloading"
            AssetPackStatus.WAITING_FOR_WIFI, AssetPackStatus.REQUIRES_USER_CONFIRMATION -> "confirming"
            AssetPackStatus.TRANSFERRING -> "installing"
            else -> return null
        }
        return JSONObject().put("id", part).put("phase", phase).put("downloaded", downloaded).put("total", total)
            .put("progress", if (status == AssetPackStatus.TRANSFERRING) 1.0 else progress(downloaded, total))
    }
}

internal class RapierPartPacks(
    private val activity: MainActivity,
    managerFactory: () -> AssetPackManager = { AssetPackManagerFactory.getInstance(activity.applicationContext) },
    private val isCarried: (PartPacks.Pack) -> Boolean = { PartPacks.carried(activity.assets, it) },
    private val packAssetsPath: ((String) -> String?)? = null,
    private val eventSink: (String, JSONObject) -> Unit = { name, detail -> activity.postHostEvent(name, detail) },
) {
    private val manager: AssetPackManager by lazy(managerFactory)
    private data class PendingAsk(val pack: PartPacks.Pack, val done: (Result<JSONObject>) -> Unit)
    private var listening = false
    private val confirming = mutableSetOf<String>()
    private val waiting = mutableMapOf<String, MutableList<PendingAsk>>()
    private val listener = AssetPackStateUpdateListener { state ->
        if (PartPacks.MEMBERS.any { it.name == state.name() }) {
            activity.runOnUiThread { changed(state.name(), state) }
        }
    }
    @Volatile private var destroyed = false

    private fun assetsPath(packName: String): String? =
        if (packAssetsPath != null) packAssetsPath.invoke(packName)
        else try { manager.getPackLocation(packName)?.assetsPath() } catch (_: Throwable) { null }

    fun file(path: String?): File? = PartPacks.forPath(path)
        ?.takeUnless(isCarried)
        ?.let { PartPacks.file(assetsPath(it.name), it) }

    private fun ready(pack: PartPacks.Pack) = JSONObject().put("id", pack.part).put("status", "ready")

    fun ensure(id: String, done: (Result<JSONObject>) -> Unit) {
        val pack = requireNotNull(PartPacks.forPart(id)) { "unknown part: refused" }
        check(!destroyed) { "${BuildConfig.APP_DISPLAY_NAME} closed" }
        if (isCarried(pack) || PartPacks.file(assetsPath(pack.name), pack) != null) {
            done(Result.success(ready(pack))); return
        }
        val asks = waiting.getOrPut(pack.name) { mutableListOf() }
        asks += PendingAsk(pack, done)
        if (asks.size > 1) return
        confirming -= pack.name
        try {
            if (!listening) {
                manager.registerListener(listener)
                listening = true
            }
            if (waiting[pack.name] !== asks) return
            step(pack.name, AssetPackStatus.PENDING, 0L, 0L)
            manager.fetch(listOf(pack.name))
                .addOnSuccessListener { states ->
                    if (waiting[pack.name] === asks) states.packStates()[pack.name]?.let { changed(pack.name, it) }
                }
                .addOnFailureListener { error -> playFailure(pack.name, asks, error) }
        } catch (error: Exception) {
            playFailure(pack.name, asks, error)
        }
    }

    private fun playFailure(packName: String, asks: List<PendingAsk>, error: Exception) {
        Log.w("RapierPacks", "Google Play refused $packName", error)
        if (waiting[packName] === asks) settleFailure(packName, (error as? AssetPackException)?.errorCode ?: 0)
    }

    private fun changed(packName: String, state: AssetPackState) =
        onPackState(packName, state.status(), state.errorCode(), state.bytesDownloaded(), state.totalBytesToDownload())

    internal fun onPackState(
        packName: String,
        status: Int,
        errorCode: Int = AssetPackErrorCode.NO_ERROR,
        bytesDownloaded: Long = 0L,
        totalBytesToDownload: Long = 0L,
    ) {
        if (destroyed) return
        val asks = waiting[packName] ?: return
        when (status) {
            AssetPackStatus.COMPLETED -> {
                val pending = waiting.remove(packName).orEmpty()
                val root = assetsPath(packName)
                for (ask in pending) {
                    val ok = PartPacks.file(root, ask.pack) != null
                    ask.done(if (ok) Result.success(ready(ask.pack))
                        else Result.failure(IllegalStateException("Google Play's copy of ${ask.pack.noun} is incomplete. Try again.")))
                }
            }
            AssetPackStatus.FAILED -> {
                Log.w("RapierPacks", "Google Play failed $packName with $errorCode")
                settleFailure(packName, errorCode)
            }
            AssetPackStatus.CANCELED -> settleMessage(packName, "Google Play's download was canceled. Try again.")
            AssetPackStatus.WAITING_FOR_WIFI, AssetPackStatus.REQUIRES_USER_CONFIRMATION -> if (confirming.add(packName)) {
                step(packName, status, bytesDownloaded, totalBytesToDownload)
                try {
                    manager.showConfirmationDialog(activity).addOnSuccessListener { result ->
                        if (waiting[packName] === asks && result != Activity.RESULT_OK)
                            settleMessage(packName, "Google Play's download was declined. Try again to ask again.")
                    }.addOnFailureListener { error -> playFailure(packName, asks, error) }
                } catch (error: Exception) {
                    playFailure(packName, asks, error)
                }
            }
            AssetPackStatus.DOWNLOADING, AssetPackStatus.TRANSFERRING -> step(packName, status, bytesDownloaded, totalBytesToDownload)
            else -> if (PartPacks.stalled(status, errorCode)) settleFailure(packName, errorCode)
                else step(packName, status, bytesDownloaded, totalBytesToDownload)
        }
    }

    private fun step(packName: String, status: Int, downloaded: Long, total: Long) {
        if (destroyed) return
        for (part in waiting[packName].orEmpty().map { it.pack.part }.distinct()) {
            PartPacks.event(part, status, downloaded, total)?.let { eventSink("parts.changed", it) }
        }
    }

    private fun settleFailure(packName: String, errorCode: Int) {
        val pending = waiting.remove(packName).orEmpty()
        for (ask in pending) ask.done(Result.failure(IllegalStateException(PartPacks.failure(errorCode, ask.pack))))
    }

    private fun settleMessage(packName: String, message: String) {
        val pending = waiting.remove(packName).orEmpty()
        val result: Result<JSONObject> = Result.failure(IllegalStateException(message))
        for (ask in pending) ask.done(result)
    }

    fun destroy() {
        destroyed = true
        if (listening) try { manager.unregisterListener(listener) } catch (_: Throwable) {}
        val pending = waiting.values.flatten()
        waiting.clear()
        val failure: Result<JSONObject> = Result.failure(IllegalStateException("${BuildConfig.APP_DISPLAY_NAME} closed before Google Play finished"))
        pending.forEach { it.done(failure) }
    }
}
