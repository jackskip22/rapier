// SPDX-License-Identifier: AGPL-3.0-only
package app.rapier.backupagentwitness

import app.rapier.*
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.File
import java.io.FileDescriptor
import java.io.FilterInputStream
import java.io.IOException
import java.io.RandomAccessFile
import java.nio.file.Files
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

open class Context {
    lateinit var directory: File
    internal var startupOwner = NotesStartupOwner()
    val filesDir get() = File(directory, "files")
    val noBackupFilesDir get() = File(directory, "no_backup")
    private val stores = mutableMapOf<String, SharedPreferences>()
    fun getSharedPreferences(name: String, mode: Int) = stores.getOrPut(name) { SharedPreferences() }
    companion object { const val MODE_PRIVATE = 0 }
}

class SharedPreferences {
    val values = mutableMapOf<String, Any>()
    var commitsSucceed = true
    fun contains(key: String) = values.containsKey(key)
    fun getString(key: String, fallback: String?): String? = if (contains(key)) values[key] as String else fallback
    fun getBoolean(key: String, fallback: Boolean): Boolean = if (contains(key)) values[key] as Boolean else fallback
    fun edit() = Editor()
    inner class Editor {
        private val writes = mutableMapOf<String, Any>()
        fun putString(key: String, value: String) = apply { writes[key] = value }
        fun putBoolean(key: String, value: Boolean) = apply { writes[key] = value }
        fun commit(): Boolean { if (commitsSucceed) values.putAll(writes); return commitsSucceed }
    }
}

internal fun SharedPreferences.safeString(key: String): String? = values[key] as? String
internal fun SharedPreferences.safeBoolean(key: String): Boolean = values[key] as? Boolean ?: false
internal object RapierState {
    const val STORE = "rapier_state"
    const val REVIEW_ACCESS = "play_review_access"
    const val WINDOW_THEME = "window_theme"
    const val LAUNCHER_ICON = "launcher_icon"
    const val PRO_ENTITLED = "pro_lifetime_entitled"
}
internal object RapierLauncherIcon {
    fun keptChoice(context: Context): String? = context.getSharedPreferences(RapierState.STORE, 0).safeString(RapierState.LAUNCHER_ICON)
}
internal fun notesDirectory(context: Context) = File(context.filesDir, "notes")
internal fun notesStartup(context: Context): NotesStartup =
    context.startupOwner.ensure(notesDirectory(context), File(context.noBackupFilesDir, "provider-stage"))
internal class NativeFrame(val op: String, val requestId: String, val generation: String?, val meta: JSONObject,
    val bytes: ByteArray = ByteArray(0), val from: Int = 0, val to: Int = bytes.size)

object Looper {
    private val main = Any()
    fun getMainLooper(): Any = main
    fun myLooper(): Any? = null
}
object Build { object VERSION { var SDK_INT = 37 } }
object Log { val warnings = mutableListOf<String>(); fun w(tag: String, message: String): Int { warnings.add(message); return 0 } }
class BackupDataInput
class BackupDataOutput
class ParcelFileDescriptor(private val source: RandomAccessFile) : Closeable {
    val fileDescriptor: FileDescriptor get() = source.fd
    val position: Long get() = source.filePointer
    fun nextByte(): Int = source.read()
    override fun close() = source.close()
}

internal class FileInputStream(descriptor: FileDescriptor) : java.io.FileInputStream(descriptor) {
    override fun close() = Unit
}

class FullBackupDataOutput(val quota: Long, private val flags: Int, val archive: File) {
    data class Emission(val name: String, val file: File)
    val emitted = mutableListOf<Emission>()
    var afterEmission: ((String, File) -> Unit)? = null
    var flagReads = 0
    val transportFlags: Int get() {
        check(Build.VERSION.SDK_INT >= 28) { "getTransportFlags does not exist before API 28" }
        flagReads++
        return flags
    }
    fun emit(name: String, source: File) {
        val copy = File(archive, emitted.size.toString())
        Files.createDirectories(archive.toPath())
        Files.copy(source.toPath(), copy.toPath())
        emitted.add(Emission(name, copy))
        afterEmission?.invoke(name, source)
    }
}

abstract class BackupAgent : Context() {
    abstract fun onBackup(oldState: ParcelFileDescriptor?, data: BackupDataOutput?, newState: ParcelFileDescriptor?)
    abstract fun onRestore(data: BackupDataInput?, appVersionCode: Int, newState: ParcelFileDescriptor?)
    open fun onFullBackup(data: FullBackupDataOutput) = Unit
    open fun onQuotaExceeded(backupDataBytes: Long, quotaBytes: Long) = Unit
    open fun onRestoreFile(data: ParcelFileDescriptor, size: Long, destination: File, type: Int, mode: Long, mtime: Long) = Unit
    open fun onRestoreFinished() = Unit
    fun fullBackupFile(file: File, data: FullBackupDataOutput) {
        data.emit(file.canonicalFile.relativeTo(filesDir.canonicalFile).invariantSeparatorsPath, file)
    }
    companion object { const val TYPE_FILE = 1; const val TYPE_DIRECTORY = 2; const val TYPE_SYMLINK = 3 }
}

/* PRODUCTION_ANDROID_BACKUP */
/* PRODUCTION_BACKUP_AGENT */

fun main(args: Array<String>) {
    val root = Files.createTempDirectory("rapier-backup-agent-").toFile()
    var checks = 0
    fun expect(value: Boolean, message: String) { check(value) { message }; checks++ }
    fun refuse(message: String, action: () -> Unit) { expect(runCatching(action).isFailure, message) }
    fun agent(name: String): RapierBackupAgent = RapierBackupAgent().also {
        it.directory = File(root, name)
        it.filesDir.mkdirs(); it.noBackupFilesDir.mkdirs(); notesDirectory(it).mkdirs()
    }
    fun write(base: File, name: String, bytes: ByteArray): File = File(base, name).also {
        it.parentFile.mkdirs(); it.writeBytes(bytes)
    }
    fun bytes(text: String) = text.toByteArray(Charsets.UTF_8)
    fun prefs(context: Context) = context.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE)
    fun output(name: String, flags: Int = 1, quota: Long = AndroidBackupFiles.CLOUD_QUOTA) =
        FullBackupDataOutput(quota, flags, File(root, "transport-$name"))
    fun source(data: FullBackupDataOutput, name: String) = data.emitted.single { it.name == name }.file
    fun sessions(context: Context) = RapierAndroidBackup(context).request("pending", JSONObject()).getJSONArray("sessions")
    fun status(context: Context) = RapierAndroidBackup(context).status()
    fun feed(target: RapierBackupAgent, path: String, content: ByteArray, type: Int = BackupAgent.TYPE_FILE,
        size: Long = content.size.toLong()) {
        val stream = File(root, "pipe-${UUID.randomUUID()}")
        stream.outputStream().use { it.write(content); it.write(0x5a) }
        ParcelFileDescriptor(RandomAccessFile(stream, "r")).use { descriptor ->
            target.onRestoreFile(descriptor, size, File(target.filesDir, path), type, 0x1ff, 1700000000000L)
            expect(descriptor.position == size, "The restore callback must consume exactly the declared entry: $path")
            expect(descriptor.nextByte() == 0x5a, "The restore callback consumed the following transport entry: $path")
        }
        stream.delete()
    }
    fun replay(target: RapierBackupAgent, data: FullBackupDataOutput) {
        for (entry in data.emitted) feed(target, entry.name, entry.file.readBytes())
        target.onRestoreFinished()
    }

    try {
        for ((api, flags) in listOf(26 to 3, 27 to 3, 28 to 0, 37 to 4)) {
            Build.VERSION.SDK_INT = api
            val subject = agent("refused-$api-$flags")
            write(notesDirectory(subject), "private.md", bytes("private note"))
            val data = output("refused-$api-$flags", flags)
            refuse("An unencrypted cloud backup was admitted on API $api") { subject.onFullBackup(data) }
            expect(data.emitted.isEmpty(), "Refused backup leaked an entry")
            if (api < 28) expect(data.flagReads == 0, "An old platform called getTransportFlags")
        }
        Build.VERSION.SDK_INT = 28
        val admitted = agent("api28")
        write(notesDirectory(admitted), "accepted.md", bytes("encrypted cloud"))
        val api28 = output("api28")
        admitted.onFullBackup(api28)
        expect(api28.emitted.any { it.name == "notes/accepted.md" }, "API 28 E2E cloud transport lost its authored note")
        val withoutPalettes = JSONObject(source(api28, "android-backup/manifest.json").readText())
        expect(withoutPalettes.getLong("waterPalettesSize") == 0L &&
            withoutPalettes.getString("waterPalettesDigest") == AndroidBackupFiles.ZERO_DIGEST &&
            api28.emitted.none { it.name == AndroidBackupFiles.PALETTES_PATH }, "An absent palette file was not represented exactly")
        Build.VERSION.SDK_INT = 37

        val origin = agent("origin")
        val note = bytes("\uFEFF# Source\r\n\r\nLiteral **source** 📝\r\n")
        val attachment = ByteArray(NativeNotesStore.CHUNK + 37) { ((it * 17 + 9) and 255).toByte() }
        val pigment = """{"coefficients":[0.4200,-0.03125,0.625,0.7,0.2,0.9,-1.0,0.5],"granulation":0.7300,"staining":0.11,"source":"pigment","finish":{"settling":0.8,"sheen":[0.9,0.65,0.2],"iridescence":0.25}}"""
        val paletteDocument = "{\r\n  \"palettes\": [\r\n" + (0 until 2).joinToString(",\r\n") { p ->
            "    {\"id\":\"p$p\",\"name\":\"Garden 🌱 $p\",\"entries\":[\r\n" + (0 until 48).joinToString(",\r\n") { e ->
                """      {"id":"e$e","name":"Blue-green wash 雪 $e","pigment":$pigment}"""
            } + "\r\n    ]}"
        } + "\r\n  ],\r\n  \"version\": 1\r\n}\r\n"
        val paletteBytes = bytes(paletteDocument)
        expect(paletteBytes.size > AndroidBackupFiles.SETTINGS_LIMIT && paletteBytes.size <= WaterPalettes.MAX_BYTES,
            "The palette fixture must exceed the settings limit and remain a valid-sized palette document")
        val textDigest = AndroidBackupFiles.sha(note)
        val files = linkedMapOf(
            "note.md" to note,
            ".memo.md" to bytes("hidden authored Markdown\n"),
            "notes.json" to bytes("{\"version\":1,\"notes\":[]}"),
            "attachments/authored.tmp" to attachment,
            "audio/recording.opus" to byteArrayOf(0, 1, -1, 42),
            "history/texts/$textDigest" to note,
            "history/manifests/note1!1.json" to bytes("{\"fixture\":\"canonical bytes\"}"),
            "imports/kept.json" to bytes("{\"receipt\":\"authored import\"}"),
        )
        for ((name, content) in files) write(notesDirectory(origin), name, content)
        val originPalettes = write(origin.filesDir, WaterPalettes.FILE_NAME, paletteBytes)
        expect(WaterPalettes(originPalettes).snapshot()!!.contentEquals(paletteBytes), "Reading the authored palette normalized its bytes")
        for (name in listOf(".rapier-sync.json", "thumbs/private.webp", "attachments/.rapier-stage-old.tmp"))
            write(notesDirectory(origin), name, bytes("must remain local"))
        for (name in listOf("app_webview/token", "shared_prefs/auth.xml", "resources/plugin.bin"))
            write(origin.directory, name, bytes("credential or cache"))
        write(origin.noBackupFilesDir, "vault-device-key", bytes("device-bound secret"))
        prefs(origin).values.putAll(mapOf(RapierState.REVIEW_ACCESS to true, RapierState.PRO_ENTITLED to true,
            RapierState.WINDOW_THEME to "light", RapierState.LAUNCHER_ICON to "teal", "purchase_token" to "secret"))
        val originBackup = RapierAndroidBackup(origin)
        for (start in listOf("editor", "notes")) expect(
            AndroidBackupFiles.checkedValues(JSONObject().put("rapier:preference:notes-start", start)).getString("rapier:preference:notes-start") == start,
            "notes-start $start was refused")
        expect(runCatching {
            originBackup.request("settings", JSONObject().put("values", JSONObject()
                .put("rapier:preference:theme", "dark").put("rapier:preference:wrap", true)
                .put("rapier:preference:notes-start", "paint")))
        }.isSuccess, "notes-start paint was rejected and the preference snapshot was not saved")
        refuse("an unapproved notes-start value replaced the preference snapshot") {
            originBackup.request("settings", JSONObject().put("values", JSONObject()
                .put("rapier:preference:notes-start", "draw").put("rapier:preference:theme", "light")))
        }
        val keptStart = originBackup.values()
        expect(keptStart.getString("rapier:preference:notes-start") == "paint" &&
            keptStart.getString("rapier:preference:theme") == "dark" && keptStart.getBoolean("rapier:preference:wrap"),
            "Rejecting an unapproved notes-start value replaced the previous preference snapshot")
        val saved = output("roundtrip")
        origin.onFullBackup(saved)
        expect(saved.emitted.map { it.name }.toSet() == files.keys.map { "notes/$it" }.toSet() +
            setOf("android-backup/manifest.json", "android-backup/settings.json", AndroidBackupFiles.PALETTES_PATH), "The agent exported an unapproved path or lost authored bytes")
        expect(saved.emitted.size == files.size + 3, "The agent emitted a duplicate archive path")
        for ((name, content) in files) expect(source(saved, "notes/$name").readBytes().contentEquals(content), "Backup changed $name")
        expect(source(saved, AndroidBackupFiles.PALETTES_PATH).readBytes().contentEquals(paletteBytes), "Backup changed the exact palette bytes")
        val manifest = JSONObject(source(saved, "android-backup/manifest.json").readText())
        expect(manifest.getLong("createdAt") > 0 && manifest.getJSONArray("omitted").length() == 0, "The complete backup receipt is invalid")
        expect(manifest.getLong("waterPalettesSize") == paletteBytes.size.toLong() &&
            manifest.getString("waterPalettesDigest") == AndroidBackupFiles.sha(paletteBytes) &&
            manifest.getJSONArray("files").length() == files.size, "The palette bytes were not bound separately from Notes to the manifest")
        val settingBytes = source(saved, "android-backup/settings.json").readBytes()
        expect(manifest.getLong("settingsSize") == settingBytes.size.toLong() &&
            manifest.getString("settingsDigest") == AndroidBackupFiles.sha(settingBytes), "Backup settings are not bound to their manifest")
        val settingJson = JSONObject(String(settingBytes, Charsets.UTF_8))
        expect(settingJson.getBoolean("reviewAccess") && !settingJson.has(RapierState.PRO_ENTITLED) &&
            !String(settingBytes, Charsets.UTF_8).contains("secret"), "Backup exposed purchase or credential state")
        expect(settingJson.getJSONObject("values").getString("rapier:preference:notes-start") == "paint",
            "The backup snapshot dropped notes-start paint")
        expect(!File(origin.filesDir, "android-backup/manifest.json").exists() &&
            !File(origin.filesDir, "android-backup/settings.json").exists() &&
            !File(origin.filesDir, AndroidBackupFiles.PALETTES_PATH).exists(), "The generated export was retained after backup")
        expect(originPalettes.readBytes().contentEquals(paletteBytes), "Backup cleanup changed the authored palette file")

        val startupBackup = agent("backup-first-startup")
        val orphanBytes = bytes("\uFEFFWords from an interrupted Files writer\r\n日本語 📝\r\n")
        val orphan = write(startupBackup.noBackupFilesDir, "provider-stage/orphan.stage", orphanBytes)
        val recoveryEntered = CountDownLatch(1)
        val restoreEntered = CountDownLatch(1)
        val allowRecovery = CountDownLatch(1)
        val recoveryRuns = AtomicInteger()
        startupBackup.startupOwner = NotesStartupOwner(recover = { staging ->
            recoveryRuns.incrementAndGet(); recoveryEntered.countDown()
            check(allowRecovery.await(10, TimeUnit.SECONDS)) { "The backup recovery hold was not released" }
            staging.recover()
        })
        val startupOutput = output("backup-first-startup")
        val backupDone = CompletableFuture<Unit>()
        val backupThread = Thread({
            runCatching { startupBackup.onFullBackup(startupOutput) }
                .fold({ backupDone.complete(Unit) }, backupDone::completeExceptionally)
        }, "BackupStartupWitness")
        var independentRestoreState: NotesStartup? = null
        var restoreThread: Thread? = null
        try {
            backupThread.start()
            expect(recoveryEntered.await(5, TimeUnit.SECONDS), "Backup did not initialize recovery without a provider")
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            var atAdmission = false
            while (!atAdmission && !backupDone.isDone && System.nanoTime() < deadline) {
                atAdmission = backupThread.state == Thread.State.WAITING && backupThread.stackTrace.any {
                    it.className == "app.rapier.NotesStartup" && it.methodName == "awaitReady"
                }
                if (!atAdmission) Thread.yield()
            }
            expect(atAdmission, "Backup did not wait at real startup admission while recovery was held")
            expect(startupOutput.flagReads == 0 && startupOutput.emitted.isEmpty() &&
                !File(startupBackup.filesDir, "android-backup/manifest.json").exists(),
                "Backup reached inventory/export before startup completion")
            expect(orphan.readBytes().contentEquals(orphanBytes), "Pending startup lost the orphan source")
            expect(notesStartup(startupBackup) === notesStartup(startupBackup) && recoveryRuns.get() == 1,
                "Repeated backup startup initialization scheduled a second recovery")

            val restoreWhileHeld = agent("restore-during-startup")
            restoreWhileHeld.startupOwner = NotesStartupOwner(recover = { staging ->
                restoreEntered.countDown()
                check(allowRecovery.await(10, TimeUnit.SECONDS)) { "The restore recovery hold was not released" }
                staging.recover()
            })
            independentRestoreState = notesStartup(restoreWhileHeld)
            expect(restoreEntered.await(5, TimeUnit.SECONDS), "The independent restore startup was not held")
            val restoreDone = CompletableFuture<Unit>()
            restoreThread = Thread({ runCatching { replay(restoreWhileHeld, saved) }
                .fold({ restoreDone.complete(Unit) }, restoreDone::completeExceptionally) }, "RestoreStartupWitness")
            restoreThread.start()
            restoreDone.get(5, TimeUnit.SECONDS)
            val incoming = sessions(restoreWhileHeld)
            expect(incoming.length() == 1, "Held Notes startup blocked verified restore staging")
            val inboxId = incoming.getJSONObject(0).getString("id")
            expect(File(restoreWhileHeld.noBackupFilesDir, "android-restore/$inboxId/notes/note.md").readBytes().contentEquals(note) &&
                !File(notesDirectory(restoreWhileHeld), "note.md").exists(),
                "Restore during startup changed live Notes or lost exact private bytes")
            expect(prefs(restoreWhileHeld).safeBoolean(RapierState.REVIEW_ACCESS) &&
                File(restoreWhileHeld.filesDir, WaterPalettes.FILE_NAME).readBytes().contentEquals(paletteBytes),
                "Held Notes startup blocked restored settings or palette custody")
        } finally {
            allowRecovery.countDown()
            backupThread.join(5_000)
            restoreThread?.join(5_000)
            independentRestoreState?.awaitReady(true)
        }
        backupDone.get(5, TimeUnit.SECONDS)
        val recoveredName = "notes/Unplaced Files write (kept from Files).md"
        expect(source(startupOutput, recoveredName).readBytes().contentEquals(orphanBytes) && !orphan.exists(),
            "Backup-first startup did not export the exact recovered orphan bytes")
        expect(recoveryRuns.get() == 1 && !AndroidBackupGate.outgoing(),
            "Completed backup reran recovery or retained the outgoing marker")

        val failedStartup = agent("backup-startup-failure")
        val failedBytes = bytes("Keep these staged words after a failed recovery\r\n")
        val failedStage = write(failedStartup.noBackupFilesDir, "provider-stage/failed.stage", failedBytes)
        val failedRuns = AtomicInteger()
        failedStartup.startupOwner = NotesStartupOwner(recover = {
            failedRuns.incrementAndGet(); throw IOException("injected recovery failure")
        })
        val failedOutput = output("backup-startup-failure")
        val failedDone = CompletableFuture<Throwable?>()
        Thread({ failedDone.complete(runCatching { failedStartup.onFullBackup(failedOutput) }.exceptionOrNull()) },
            "FailedBackupStartupWitness").start()
        val startupError = failedDone.get(5, TimeUnit.SECONDS)
        expect(startupError is IOException && failedOutput.flagReads == 0 && failedOutput.emitted.isEmpty(),
            "Failed startup admitted backup inventory or failed to return IOException")
        expect(!AndroidBackupGate.outgoing() && failedStage.readBytes().contentEquals(failedBytes),
            "Failed startup left backup busy or lost the staged source")
        refuse("Failed startup was silently retried") { failedStartup.onFullBackup(failedOutput) }
        expect(failedRuns.get() == 1 && failedStage.readBytes().contentEquals(failedBytes),
            "Same-process reentry repeated failed recovery or changed staged bytes")

        val target = agent("restored")
        val local = bytes("newer local note\r\n")
        write(notesDirectory(target), "note.md", local)
        prefs(target).values.putAll(mapOf(RapierState.REVIEW_ACCESS to false, RapierState.PRO_ENTITLED to false,
            RapierState.WINDOW_THEME to "dark", RapierState.LAUNCHER_ICON to "red", "purchase_token" to "current"))
        val restored = RapierAndroidBackup(target)
        restored.request("settings", JSONObject().put("values", JSONObject().put("rapier:preference:theme", "light")))
        feed(target, "notes", ByteArray(0), BackupAgent.TYPE_DIRECTORY)
        replay(target, saved)
        val targetPalettes = File(target.filesDir, WaterPalettes.FILE_NAME)
        expect(targetPalettes.readBytes().contentEquals(paletteBytes) &&
            WaterPalettes(targetPalettes).read().getString("revision") == AndroidBackupFiles.sha(paletteBytes),
            "Android restore changed palette formatting, labels, order or spectral bytes")
        expect(File(notesDirectory(target), "note.md").readBytes().contentEquals(local), "Android restore overwrote a live note")
        expect(!File(notesDirectory(target), ".memo.md").exists(), "The native callback bypassed the Notes merge owner")
        val incoming = sessions(target)
        expect(incoming.length() == 1 && status(target).getInt("unfinishedRestores") == 0, "The verified restore was not made available to Notes")
        val session = incoming.getJSONObject(0)
        val sessionId = session.getString("id")
        val sessionDigest = session.getString("manifestDigest")
        expect(prefs(target).safeBoolean(RapierState.REVIEW_ACCESS) && !prefs(target).safeBoolean(RapierState.PRO_ENTITLED) &&
            prefs(target).safeString("purchase_token") == "current", "Restored review access changed purchase authority")
        expect(prefs(target).safeString(RapierState.WINDOW_THEME) == "dark" && prefs(target).safeString(RapierState.LAUNCHER_ICON) == "red",
            "Restored settings replaced existing native choices")
        val merged = restored.values()
        expect(merged.getString("rapier:preference:theme") == "light" && merged.getBoolean("rapier:preference:wrap") &&
            merged.getString("rapier:preference:notes-start") == "paint",
            "Settings restore did not preserve current keys and add the missing paint start choice")
        val captured = ByteArrayOutputStream()
        restored.request("read.begin", JSONObject().put("session", sessionId).put("id", "media-read").put("name", "attachments/authored.tmp"))
        var offset = 0
        while (offset < attachment.size) {
            val count = minOf(NativeNotesStore.CHUNK, attachment.size - offset)
            val frame = NativeFrame("notes.backup.read.chunk", "read-$offset", "current",
                JSONObject().put("session", sessionId).put("id", "media-read").put("offset", offset).put("size", count))
            if (offset == 0) {
                val stale = restored.answer(NativeFrame(frame.op, frame.requestId, "old", frame.meta), "current", true) as String
                expect(JSONObject(stale).getJSONObject("meta").getString("refused") == "generation", "A stale page read the restore inbox")
            }
            if (offset == 0) {
                val opened = NativeTransport.open(restored.answer(frame, "current", true) as ByteArray)!!
                expect(JSONObject(opened.header).getJSONObject("meta").getBoolean("ok"), "The binary restore read was refused")
                captured.write(opened.payload())
            } else {
                val text = JSONObject(restored.answer(frame, "current", false) as String)
                captured.write(NativeTransport.textBytes(text.getString("bytes"), NativeNotesStore.CHUNK)!!)
            }
            offset += count
        }
        expect(captured.toByteArray().contentEquals(attachment), "The binary/text restore boundary changed attachment bytes")
        val copy = JSONObject().put("session", sessionId).put("name", "attachments/authored.tmp").put("digest", AndroidBackupFiles.sha(attachment))
        restored.request("copy", copy)
        restored.request("copy", copy)
        expect(File(notesDirectory(target), "attachments/authored.tmp").readBytes().contentEquals(attachment), "Immutable replay lost exact bytes")
        refuse("The native copy bypassed authored note custody") {
            restored.request("copy", JSONObject().put("session", sessionId).put("name", "note.md").put("digest", AndroidBackupFiles.sha(note)))
        }
        refuse("The wrong receipt retired an unmerged restore") {
            restored.request("complete", JSONObject().put("session", sessionId).put("manifestDigest", AndroidBackupFiles.ZERO_DIGEST))
        }
        expect(sessions(target).length() == 1, "A refused acknowledgement lost the restore")
        restored.request("complete", JSONObject().put("session", sessionId).put("manifestDigest", sessionDigest))
        expect(sessions(target).length() == 0 && File(notesDirectory(target), "note.md").readBytes().contentEquals(local),
            "Retiring the acknowledged inbox altered live Notes")
        expect(!File(target.noBackupFilesDir, "android-restore/$sessionId").exists() && targetPalettes.readBytes().contentEquals(paletteBytes),
            "Palette completion did not retire the inbox while keeping the exact published file")
        replay(target, saved)
        val repeated = sessions(target)
        expect(repeated.length() == 1 && targetPalettes.readBytes().contentEquals(paletteBytes), "An identical palette replay was not idempotent")
        val repeatedRow = repeated.getJSONObject(0)
        restored.request("complete", JSONObject().put("session", repeatedRow.getString("id")).put("manifestDigest", repeatedRow.getString("manifestDigest")))
        expect(sessions(target).length() == 0 && targetPalettes.readBytes().contentEquals(paletteBytes), "Identical palette completion changed the kept file")

        val collision = agent("palette-collision")
        val localPaletteBytes = bytes(paletteDocument.replace("Garden 🌱 0", "Local 🌱 0"))
        val localPalettes = write(collision.filesDir, WaterPalettes.FILE_NAME, localPaletteBytes)
        replay(collision, saved)
        val heldPalettes = sessions(collision)
        expect(heldPalettes.length() == 1 && localPalettes.readBytes().contentEquals(localPaletteBytes), "A palette collision lost the source or replaced the local palette")
        val heldPalette = heldPalettes.getJSONObject(0)
        val heldPaletteId = heldPalette.getString("id")
        val heldPalettePath = File(collision.noBackupFilesDir, "android-restore/$heldPaletteId/${AndroidBackupFiles.PALETTES_PATH}")
        expect(heldPalettePath.readBytes().contentEquals(paletteBytes), "A palette collision changed its staged original bytes")
        refuse("Completion discarded a differing restored palette") {
            RapierAndroidBackup(collision).request("complete", JSONObject().put("session", heldPaletteId).put("manifestDigest", heldPalette.getString("manifestDigest")))
        }
        val heldAfterComplete = sessions(collision)
        expect(heldAfterComplete.length() == 1 && heldAfterComplete.getJSONObject(0).getString("id") == heldPaletteId &&
            localPalettes.readBytes().contentEquals(localPaletteBytes) && heldPalettePath.readBytes().contentEquals(paletteBytes),
            "Failed palette completion did not retain both exact files and the same ready inbox")

        val paletteQuota = agent("palette-quota")
        write(notesDirectory(paletteQuota), "note.md", note)
        val notesOnlyQuota = status(paletteQuota).getLong("archiveBytes")
        write(paletteQuota.filesDir, WaterPalettes.FILE_NAME, paletteBytes)
        expect(status(paletteQuota).getLong("archiveBytes") >= notesOnlyQuota + paletteBytes.size,
            "The archive quota did not count the essential palette bytes")
        val paletteInsufficient = output("palette-insufficient", quota = notesOnlyQuota)
        refuse("Cloud backup silently omitted the palette to meet its quota") { paletteQuota.onFullBackup(paletteInsufficient) }
        expect(paletteInsufficient.emitted.isEmpty(), "A palette quota refusal emitted a partial backup")
        val paletteTransfer = output("palette-transfer", flags = 2, quota = 1)
        paletteQuota.onFullBackup(paletteTransfer)
        expect(source(paletteTransfer, AndroidBackupFiles.PALETTES_PATH).readBytes().contentEquals(paletteBytes) &&
            JSONObject(source(paletteTransfer, "android-backup/manifest.json").readText()).getJSONArray("omitted").length() == 0,
            "Device transfer lost a kept palette while Pro was unavailable")

        for (failure in listOf("corrupt", "missing")) {
            val invalidPalette = agent("palette-$failure")
            val keptPalette = write(invalidPalette.filesDir, WaterPalettes.FILE_NAME, localPaletteBytes)
            for (entry in saved.emitted) {
                if (failure == "missing" && entry.name == AndroidBackupFiles.PALETTES_PATH) continue
                val content = entry.file.readBytes()
                if (failure == "corrupt" && entry.name == AndroidBackupFiles.PALETTES_PATH) content[content.lastIndex] = 0x20
                feed(invalidPalette, entry.name, content)
            }
            invalidPalette.onRestoreFinished()
            expect(sessions(invalidPalette).length() == 0 && status(invalidPalette).getInt("unfinishedRestores") == 1 &&
                keptPalette.readBytes().contentEquals(localPaletteBytes), "A $failure palette became ready or changed the local palette")
        }

        val large = agent("large")
        write(notesDirectory(large), "note.md", note)
        val largeMedia = write(notesDirectory(large), "attachments/large.bin", ByteArray(0))
        RandomAccessFile(largeMedia, "rw").use { it.setLength(AndroidBackupFiles.CLOUD_QUOTA + 1024) }
        val cloud = output("large-cloud")
        large.onFullBackup(cloud)
        expect(cloud.emitted.none { it.name == "notes/attachments/large.bin" } &&
            JSONObject(source(cloud, "android-backup/manifest.json").readText()).getJSONArray("omitted").length() == 1,
            "Cloud media omission was not explicit")
        val transfer = output("large-transfer", flags = 2, quota = 1)
        large.onFullBackup(transfer)
        expect(source(transfer, "notes/attachments/large.bin").length() == largeMedia.length() &&
            JSONObject(source(transfer, "android-backup/manifest.json").readText()).getJSONArray("omitted").length() == 0,
            "Device transfer silently reused the cloud cap")
        val insufficient = output("insufficient", quota = 1)
        refuse("An essential-data quota failure looked successful") { large.onFullBackup(insufficient) }
        expect(insufficient.emitted.isEmpty(), "Quota refusal emitted a partial backup")

        val changing = agent("changing")
        write(notesDirectory(changing), "note.md", bytes("before"))
        val changed = output("changing")
        changed.afterEmission = { name, file -> if (name == "notes/note.md") file.writeBytes(bytes("AFTER!")) }
        refuse("Concurrent note mutation was presented as a complete backup") { changing.onFullBackup(changed) }
        expect(changed.emitted.none { it.name == "android-backup/manifest.json" }, "A changed snapshot emitted its final receipt")

        val rejected = agent("rejected")
        write(notesDirectory(rejected), "local.md", local)
        feed(rejected, "../outside.txt", attachment)
        replay(rejected, saved)
        expect(sessions(rejected).length() == 0 && !File(rejected.directory, "outside.txt").exists() &&
            File(notesDirectory(rejected), "local.md").readBytes().contentEquals(local), "A rejected archive escaped staging or changed live Notes")
        val blocked = agent("blocked-inbox")
        write(notesDirectory(blocked), "local.md", local)
        write(blocked.noBackupFilesDir, "android-restore", bytes("a file blocks the inbox directory"))
        feed(blocked, "notes/new.md", attachment)
        feed(blocked, "notes/later.md", note)
        blocked.onRestoreFinished()
        expect(File(notesDirectory(blocked), "local.md").readBytes().contentEquals(local) &&
            !File(notesDirectory(blocked), "new.md").exists(), "A local staging failure affected existing data")
        val metadataFailure = agent("failed-marker")
        write(notesDirectory(metadataFailure), "local.md", local)
        feed(metadataFailure, "notes/first.md", note)
        val held = File(metadataFailure.noBackupFilesDir, "android-restore").listFiles()!!.single()
        File(held, "failed").mkdir()
        feed(metadataFailure, "notes/../escape.md", attachment)
        feed(metadataFailure, "notes/later.md", note)
        metadataFailure.onRestoreFinished()
        expect(sessions(metadataFailure).length() == 0 && File(notesDirectory(metadataFailure), "local.md").readBytes().contentEquals(local),
            "Failure to write the failed-session marker escaped the agent boundary")

        val corrupt = agent("corrupt")
        for (entry in saved.emitted) {
            val value = entry.file.readBytes()
            if (entry.name == "notes/note.md") value[0] = (value[0].toInt() xor 1).toByte()
            feed(corrupt, entry.name, value)
        }
        corrupt.onRestoreFinished()
        expect(sessions(corrupt).length() == 0 && status(corrupt).getInt("unfinishedRestores") == 1,
            "A digest failure became an importable restore")
        val failedSettings = agent("settings-failure")
        prefs(failedSettings).commitsSucceed = false
        replay(failedSettings, saved)
        expect(sessions(failedSettings).length() == 1 && !prefs(failedSettings).safeBoolean(RapierState.REVIEW_ACCESS),
            "A settings commit failure dropped the verified restore source")
        expect(Log.warnings.isNotEmpty(), "Local restore failures were not retained as diagnostic events")
        val receiptDirectory = File(args.single())
        for (entry in saved.emitted) write(receiptDirectory, entry.name, entry.file.readBytes())
        write(receiptDirectory, "pending.json", bytes(session.toString()))
        println(JSONObject().put("androidBackupAgentChecks", checks).put("scope", "JVM custody doubles; no Android SDK or transport run"))
    } finally {
        Build.VERSION.SDK_INT = 37
        root.deleteRecursively()
    }
}
