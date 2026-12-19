package app.rapier

import android.app.backup.BackupAgent
import android.app.backup.BackupDataInput
import android.app.backup.BackupDataOutput
import android.app.backup.FullBackupDataOutput
import android.os.Build
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.util.Log
import java.io.File
import java.io.FileInputStream
import java.io.FilterInputStream
import java.io.IOException

class RapierBackupAgent : BackupAgent() {
    private val backup by lazy { RapierAndroidBackup(this) }
    private var restoreSession: String? = null
    private var restoreFailed = false

    override fun onBackup(oldState: ParcelFileDescriptor?, data: BackupDataOutput?, newState: ParcelFileDescriptor?) = Unit
    override fun onRestore(data: BackupDataInput?, appVersionCode: Int, newState: ParcelFileDescriptor?) = Unit

    override fun onFullBackup(data: FullBackupDataOutput) {
        notesStartup(this).awaitReady(Looper.myLooper() != Looper.getMainLooper())
        AndroidBackupGate.enter()
        try { onFullBackupWhileBusy(data) }
        finally { AndroidBackupGate.leave() }
    }

    private fun onFullBackupWhileBusy(data: FullBackupDataOutput) {
        val flags = if (Build.VERSION.SDK_INT >= 28) data.transportFlags else 0
        if (!AndroidBackupFiles.encryptedOrTransfer(Build.VERSION.SDK_INT, flags)) {
            backup.record("encryption-required")
            throw IOException("Android backup requires client-side encryption")
        }
        val transfer = AndroidBackupFiles.transfer(Build.VERSION.SDK_INT, flags)
        val export = File(filesDir, "android-backup")
        try {
            val settings = backup.settings().toString().toByteArray(Charsets.UTF_8)
            val palettes = backup.snapshotWaterPalettes()
            val paletteSize = palettes?.size?.toLong() ?: 0
            val paletteDigest = palettes?.let { AndroidBackupFiles.sha(it) } ?: AndroidBackupFiles.ZERO_DIGEST
            val inventory = backup.files.inventory()
            val plan = AndroidBackupFiles.select(inventory, data.quota, transfer, settings.size.toLong(), paletteSize)
            if (plan.tooLarge) {
                backup.record("too-large", plan.quota, plan)
                throw IOException("All Notes text, history and saved palettes must fit before Android cloud backup can run")
            }
            val proved = plan.files.map(backup.files::prove)
            val manifest = AndroidBackupFiles.manifest(proved, plan.omitted, settings.size.toLong(), AndroidBackupFiles.sha(settings),
                waterPalettesSize = paletteSize, waterPalettesDigest = paletteDigest)
            require(!java.nio.file.Files.isSymbolicLink(export.toPath())) { "The backup export directory is invalid" }
            AndroidBackupFiles.writeAtomic(File(export, "settings.json"), settings)
            AndroidBackupFiles.writeAtomic(File(export, "manifest.json"), manifest)
            if (palettes != null) AndroidBackupFiles.writeAtomic(File(filesDir, AndroidBackupFiles.PALETTES_PATH), palettes)
            for (entry in proved) {
                fullBackupFile(backup.files.source(entry), data)
                backup.files.source(entry)
            }
            check(backup.files.inventory() == inventory) { "Notes changed during Android backup" }
            if (palettes != null) {
                val source = File(filesDir, AndroidBackupFiles.PALETTES_PATH)
                check(source.readBytes().contentEquals(palettes)) { "Saved palettes changed during Android backup" }
                fullBackupFile(source, data)
                check(source.readBytes().contentEquals(palettes)) { "Saved palettes changed during Android backup" }
            }
            fullBackupFile(File(export, "settings.json"), data)
            fullBackupFile(File(export, "manifest.json"), data)
            backup.record(if (transfer) "transfer-prepared" else if (plan.omitted.isEmpty()) "prepared" else "limited", plan.quota, plan)
        } catch (error: Exception) {
            if (error.message == "pending-write") backup.record("pending-write")
            throw IOException(error.message ?: "Android backup did not complete", error)
        } finally {
            File(export, "settings.json").delete()
            File(export, "manifest.json").delete()
            File(filesDir, AndroidBackupFiles.PALETTES_PATH).delete()
        }
    }

    override fun onQuotaExceeded(backupDataBytes: Long, quotaBytes: Long) {
        backup.record("quota-exceeded", quotaBytes)
    }

    override fun onRestoreFile(data: ParcelFileDescriptor, size: Long, destination: File, type: Int, mode: Long, mtime: Long) {
        if (type == TYPE_DIRECTORY && size == 0L) return
        var consumed = 0L
        val input = object : FilterInputStream(FileInputStream(data.fileDescriptor)) {
            override fun read(bytes: ByteArray, start: Int, length: Int): Int = super.read(bytes, start, length).also { if (it > 0) consumed += it }
            override fun read(): Int = super.read().also { if (it >= 0) consumed++ }
        }
        try {
            if (!restoreFailed) {
                val session = restoreSession ?: backup.files.startRestore().also { restoreSession = it }
                val path = try { destination.canonicalFile.relativeTo(filesDir.canonicalFile).invariantSeparatorsPath } catch (_: Exception) { "" }
                backup.files.receive(session, if (type == TYPE_FILE) path else "", size, input)
            }
        } catch (error: Exception) {
            restoreFailed = true
            Log.w("RapierBackup", "Android restore staging was refused (${error.javaClass.simpleName})")
        } finally {
            try {
                val discard = ByteArray(NativeNotesStore.CHUNK)
                while (consumed < size) if (input.read(discard, 0, minOf(size - consumed, discard.size.toLong()).toInt()) < 0) break
            } catch (_: IOException) { restoreFailed = true }
            try { input.close() } catch (_: IOException) { restoreFailed = true }
        }
    }

    override fun onRestoreFinished() {
        val session = restoreSession ?: run { restoreFailed = false; return }
        try {
            if (!restoreFailed && backup.files.finishRestore(session)) {
                val incoming = backup.files.pending()
                for (i in 0 until incoming.length()) {
                    val row = incoming.getJSONObject(i)
                    if (row.getString("id") == session) {
                        backup.restoreSettings(row.getJSONObject("settings"))
                        backup.restoreWaterPalettes(session)
                    }
                }
            }
        } catch (error: Exception) {
            Log.w("RapierBackup", "Restored files were retained (${error.javaClass.simpleName})")
        } finally {
            runCatching { backup.files.close() }
            restoreSession = null; restoreFailed = false
        }
    }
}
