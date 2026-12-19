package app.rapier

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

internal class RapierAndroidBackup(private val context: Context) {
    val files = AndroidBackupFiles(notesDirectory(context), File(context.noBackupFilesDir, "android-restore"))
    private val preferences get() = context.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE)
    private val valuesFile get() = File(context.noBackupFilesDir, "android-backup-values.json")
    private val statusFile get() = File(context.noBackupFilesDir, "android-backup-status.json")
    private val palettes get() = WaterPalettes(File(context.filesDir, WaterPalettes.FILE_NAME))

    fun snapshotWaterPalettes(): ByteArray? = palettes.snapshot()

    fun restoreWaterPalettes(session: String) { files.waterPalettes(session)?.let { palettes.restore(it) } }

    fun values(): JSONObject = if (valuesFile.exists()) AndroidBackupFiles.checkedValues(JSONObject(valuesFile.readText(Charsets.UTF_8))) else JSONObject()

    fun settings(): JSONObject = AndroidBackupFiles.checkedSettings(JSONObject().put("values", values())
        .put("reviewAccess", preferences.safeBoolean(RapierState.REVIEW_ACCESS)).apply {
            preferences.safeString(RapierState.WINDOW_THEME)?.let { put("windowTheme", it) }
            RapierLauncherIcon.keptChoice(context)?.let { put("launcherIcon", it) }
        })

    fun restoreSettings(settings: JSONObject) {
        val incoming = AndroidBackupFiles.checkedSettings(settings)
        RapierLauncherIcon.keptChoice(context)
        val current = values()
        val offered = incoming.getJSONObject("values")
        for (key in offered.keys()) if (!current.has(key)) current.put(key, offered.get(key))
        AndroidBackupFiles.writeAtomic(valuesFile, current.toString().toByteArray(Charsets.UTF_8))
        val edit = preferences.edit()
        if (incoming.getBoolean("reviewAccess")) edit.putBoolean(RapierState.REVIEW_ACCESS, true)
        for ((source, target) in listOf("windowTheme" to RapierState.WINDOW_THEME, "launcherIcon" to RapierState.LAUNCHER_ICON)) {
            if (incoming.has(source) && !preferences.contains(target)) edit.putString(target, incoming.getString(source))
        }
        check(edit.commit()) { "Android could not keep restored settings" }
    }

    fun record(state: String, quota: Long = AndroidBackupFiles.CLOUD_QUOTA, plan: AndroidBackupPlan? = null) {
        val value = JSONObject().put("state", state).put("quotaBytes", quota.coerceIn(0, AndroidBackupFiles.CLOUD_QUOTA))
        plan?.let { value.put("selectedBytes", it.selectedBytes).put("omittedCount", it.omitted.size).put("totalBytes", it.totalBytes) }
        AndroidBackupFiles.writeAtomic(statusFile, value.toString().toByteArray(Charsets.UTF_8))
    }

    fun busy(): Boolean = AndroidBackupGate.outgoing() || files.unfinished() > 0

    fun status(): JSONObject {
        val previous = runCatching { JSONObject(statusFile.readText(Charsets.UTF_8)) }.getOrElse { JSONObject() }
        val quota = previous.optLong("quotaBytes", AndroidBackupFiles.CLOUD_QUOTA)
        val status = JSONObject().put("quotaBytes", quota).put("lastAttempt", previous.optString("state"))
            .put("pendingRestores", files.pending().length()).put("unfinishedRestores", files.unfinished())
        try {
            val plan = AndroidBackupFiles.select(files.inventory(), quota, false, settings().toString().toByteArray(Charsets.UTF_8).size.toLong(),
                snapshotWaterPalettes()?.size?.toLong() ?: 0)
            status.put("state", if (plan.tooLarge) "too-large" else if (plan.omitted.isEmpty()) "ready" else "limited")
                .put("totalBytes", plan.totalBytes).put("selectedBytes", if (plan.tooLarge) 0 else plan.selectedBytes)
                .put("archiveBytes", plan.archiveBytes).put("omittedCount", plan.omitted.size)
                .put("omittedBytes", plan.omitted.sumOf { it.size }).put("omitted", JSONArray(plan.omitted.map { it.json(false) }))
        } catch (error: Exception) { status.put("state", if (error.message == "pending-write") "pending-write" else "unreadable") }
        return status
    }

    fun request(operation: String, args: JSONObject): JSONObject = when (operation) {
        "status" -> status()
        "pending" -> JSONObject().put("sessions", files.pending())
        "settings.get" -> JSONObject().put("values", values())
        "settings" -> {
            val values = AndroidBackupFiles.checkedValues(args.getJSONObject("values"))
            AndroidBackupFiles.writeAtomic(valuesFile, values.toString().toByteArray(Charsets.UTF_8))
            JSONObject().put("saved", true)
        }
        "read.begin" -> files.beginRead(args.getString("session"), args.getString("id"), args.getString("name"))
        "read.close" -> { files.closeRead(args.getString("session"), args.getString("id")); JSONObject() }
        "copy" -> files.copy(args.getString("session"), args.getString("name"), args.optString("target", args.getString("name")), args.getString("digest"))
        "complete" -> {
            val session = args.getString("session")
            val pending = files.pending()
            val row = (0 until pending.length()).map { pending.getJSONObject(it) }.singleOrNull { it.getString("id") == session }
                ?: error("The Android restore session is not ready")
            restoreSettings(row.getJSONObject("settings"))
            restoreWaterPalettes(session)
            files.complete(session, args.getString("manifestDigest"))
            JSONObject().put("completed", true)
        }
        else -> error("Unknown Android backup operation")
    }

    fun answer(frame: NativeFrame, generation: String, binary: Boolean): Any {
        fun header(meta: JSONObject) = JSONObject().put("v", NativeTransport.VERSION).put("op", frame.op)
            .put("requestId", frame.requestId).put("generation", generation).put("meta", meta)
        return try {
            require(frame.generation == generation) { "The restore frame was refused: generation" }
            require(frame.op == "notes.backup.read.chunk") { "Only restore reads cross as frames" }
            val args = frame.meta
            val size = AndroidBackupFiles.exact(args, "size")
            require(size in 1..NativeNotesStore.CHUNK.toLong()) { "Invalid restore read size" }
            val offset = AndroidBackupFiles.exact(args, "offset")
            val bytes = files.readChunk(args.getString("session"), args.getString("id"), offset, size.toInt())
            val head = header(JSONObject().put("ok", true).put("result", JSONObject().put("offset", offset)))
            if (binary) NativeTransport.frame(head.toString(), bytes.size) { out, start -> bytes.copyInto(out, start) }
            else head.put("bytes", NativeTransport.textForm(bytes)).toString()
        } catch (error: Exception) {
            header(JSONObject().put("ok", false).put("error", (error.message ?: "Restore read failed").take(240)).apply {
                if (frame.generation != generation) put("refused", "generation")
            }).toString()
        }
    }
}
