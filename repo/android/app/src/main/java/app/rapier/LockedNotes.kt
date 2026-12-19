package app.rapier

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.io.FileOutputStream
import java.security.KeyStore
import java.security.SecureRandom
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal object LockedNotes {
    const val CREDENTIAL_REQUEST = 0x524c
    const val TOKEN = "locked-note-session"
    const val RESUME = "locked-note-move"
    private const val ALIAS = "rapier.locked-notes"
    fun directory(context: Context) = File(context.noBackupFilesDir, "locked-notes")
    private fun container(context: Context, id: String): File {
        require(id.matches(Regex("[A-Za-z0-9-]{1,64}")))
        val root = directory(context).canonicalFile
        return File(root, "$id.locked").also { require(it.canonicalFile.parentFile == root && it.isFile) }
    }
    fun list(context: Context): List<String> = directory(context).listFiles().orEmpty()
        .filter { it.extension == "locked" && runCatching { container(context, it.nameWithoutExtension) }.isSuccess }
        .map { it.nameWithoutExtension }.sorted()
    fun open(context: Context, id: String, key: ByteArray): LockedNoteFiles {
        val files = LockedNoteFiles(container(context, id), key)
        try { files.prepare(); return files } catch (error: Exception) { files.close(); throw error }
    }
    fun ready(context: Context, id: String): Boolean {
        val file = container(context, id)
        val marker = File(file.parentFile, "$id.ready")
        return marker.isFile && marker.length() == 0L && marker.canonicalFile.parentFile == file.parentFile
    }
    fun hideProjection(context: Context, identity: String, noteId: String) {
        require(identity.matches(Regex("[A-Za-z0-9-]+")) && widgetNoteId(noteId))
        val root = directory(context).apply { mkdirs() }
        val target = File(root, "$identity.hidden")
        val stage = File(root, "$identity.hidden.new")
        FileOutputStream(stage).use { it.write(LockedNoteFiles.hash(noteId.toByteArray()).toByteArray()); it.fd.sync() }
        java.nio.file.Files.move(stage.toPath(), target.toPath(), java.nio.file.StandardCopyOption.ATOMIC_MOVE, java.nio.file.StandardCopyOption.REPLACE_EXISTING)
        NoteFiles.syncDirectory(root)
    }
    fun projectionHidden(context: Context, noteId: String): Boolean {
        val hash = LockedNoteFiles.hash(noteId.toByteArray())
        return directory(context).listFiles().orEmpty().any { it.extension == "hidden" && it.readText() == hash }
    }
    private fun master(create: Boolean): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (store.containsAlias(ALIAS)) return store.getKey(ALIAS, null) as SecretKey
        check(create) { "Your phone can no longer open these notes. There is no recovery." }
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).setUserAuthenticationRequired(true)
        if (Build.VERSION.SDK_INT >= 30) spec.setUserAuthenticationParameters(30, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
        else { @Suppress("DEPRECATION") spec.setUserAuthenticationValidityDurationSeconds(30) }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply { init(spec.build()) }.generateKey()
    }
    fun prepare(context: Context) {
        check(context.getSystemService(KeyguardManager::class.java).isDeviceSecure) { "Set a phone screen lock first" }
        val keyFile = File(directory(context), "key")
        master(!keyFile.exists())
    }
    fun key(context: Context): ByteArray {
        val root = directory(context); root.mkdirs()
        val target = File(root, "key")
        val master = master(!target.exists())
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        val aad = "rapier-device-only-key:1".toByteArray()
        if (target.exists()) {
            val bytes = target.readBytes(); require(bytes.size == 60) { "The device key is unreadable. There is no recovery." }
            cipher.init(Cipher.DECRYPT_MODE, master, GCMParameterSpec(128, bytes.copyOfRange(0, 12))); cipher.updateAAD(aad)
            return cipher.doFinal(bytes, 12, bytes.size - 12)
        }
        check(root.listFiles().orEmpty().none { it.extension == "locked" }) { "The device key is missing. There is no recovery." }
        val key = ByteArray(32).also(SecureRandom()::nextBytes)
        try {
            cipher.init(Cipher.ENCRYPT_MODE, master); cipher.updateAAD(aad)
            val bytes = cipher.iv + cipher.doFinal(key)
            val stage = File(root, "key.new")
            FileOutputStream(stage).use { it.write(bytes); it.fd.sync() }
            java.nio.file.Files.move(stage.toPath(), target.toPath(), java.nio.file.StandardCopyOption.ATOMIC_MOVE)
            NoteFiles.syncDirectory(root); return key
        } catch (error: Exception) { key.fill(0); throw error }
    }
    fun authenticate(activity: Activity, credential: ((Result<ByteArray>) -> Unit) -> Unit, reply: (Result<ByteArray>) -> Unit): CancellationSignal? {
        var answered = false
        fun answer(value: Result<ByteArray>) {
            if (answered) { value.getOrNull()?.fill(0); return }
            answered = true
            if (activity.isFinishing || activity.isDestroyed) {
                value.getOrNull()?.fill(0); reply(Result.failure(IllegalStateException("notes_locked")))
            } else reply(value)
        }
        try { prepare(activity) } catch (error: Exception) { answer(Result.failure(error)); return null }
        if (Build.VERSION.SDK_INT < 30) { credential(::answer); return null }
        val signal = CancellationSignal()
        BiometricPrompt.Builder(activity).setTitle("Unlock notes")
            .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL)
            .build().authenticate(signal, activity.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    if (!answered && !activity.isFinishing && !activity.isDestroyed && !signal.isCanceled) answer(runCatching { key(activity) })
                }
                override fun onAuthenticationError(code: Int, message: CharSequence) { answer(Result.failure(IllegalStateException(message.toString()))) }
            })
        return signal
    }
    private val sessions = mutableMapOf<String, LockedNoteFiles>()
    @Synchronized fun offer(files: LockedNoteFiles): String = UUID.randomUUID().toString().also { sessions[it] = files }
    @Synchronized fun take(token: String?): LockedNoteFiles? = sessions.remove(token)
    @Synchronized fun revokePending() { sessions.values.forEach { it.close() }; sessions.clear() }
    fun openEditor(context: Context, files: LockedNoteFiles) {
        val token = offer(files)
        try { context.startActivity(Intent(context, LockedNoteEditorActivity::class.java).putExtra(TOKEN, token)) }
        catch (error: Exception) { take(token)?.close(); throw error }
    }
}
