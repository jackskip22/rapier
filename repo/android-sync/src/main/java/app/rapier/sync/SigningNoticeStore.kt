package app.rapier.sync

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal interface SigningSeal {
    fun seal(bytes: ByteArray): ByteArray
    fun open(bytes: ByteArray): ByteArray
}

internal class KeystoreSigningSeal : SigningSeal {
    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (store.containsAlias(ALIAS)) return store.getKey(ALIAS, null) as SecretKey
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply { init(spec) }.generateKey()
    }
    override fun seal(bytes: ByteArray): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()); updateAAD(AAD) }
        return cipher.iv + cipher.doFinal(bytes)
    }
    override fun open(bytes: ByteArray): ByteArray {
        require(bytes.size > 28) { "The signing notice list is unreadable" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            .apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes.copyOfRange(0, 12))); updateAAD(AAD) }
        return cipher.doFinal(bytes, 12, bytes.size - 12)
    }
    private companion object {
        const val ALIAS = "rapier-sync-signing-notice"
        val AAD = "rapier-sync-signing-notice:1".toByteArray()
    }
}

internal data class PendingSigning(val id: String, val provider: String, val origin: String, val token: String, val filename: String, val expiresAt: Long)

internal class SigningNoticeStore(private val file: File, private val seal: SigningSeal) {
    @Synchronized fun list(): List<PendingSigning> = read().first
    @Synchronized fun notified(): Set<String> = read().second
    @Synchronized fun replace(entries: List<PendingSigning>) {
        val kept = read().second.filter { id -> entries.any { it.id == id } }.toSet()
        write(entries.take(MAX), kept)
    }
    @Synchronized fun remove(id: String) { val (entries, done) = read(); write(entries.filter { it.id != id }, done - id) }
    @Synchronized fun markNotified(id: String) { val (entries, done) = read(); write(entries, done + id) }
    @Synchronized fun clear() { file.delete() }
    private fun read(): Pair<List<PendingSigning>, Set<String>> {
        if (!file.exists()) return emptyList<PendingSigning>() to emptySet()
        return try {
            val root = JSONObject(String(seal.open(file.readBytes()), Charsets.UTF_8))
            val rows = root.getJSONArray("links")
            val entries = List(rows.length()) { i -> rows.getJSONObject(i).let { PendingSigning(it.getString("id"), it.getString("provider"), it.getString("origin"), it.getString("token"), it.optString("filename"), it.getLong("expiresAt")) } }
            val done = root.getJSONArray("notified"); entries to List(done.length()) { done.getString(it) }.toSet()
        } catch (_: Exception) { file.delete(); emptyList<PendingSigning>() to emptySet() }
    }
    private fun write(entries: List<PendingSigning>, notified: Set<String>) {
        if (entries.isEmpty()) { file.delete(); return }
        val rows = JSONArray(); for (e in entries) rows.put(JSONObject().put("id", e.id).put("provider", e.provider).put("origin", e.origin).put("token", e.token).put("filename", e.filename).put("expiresAt", e.expiresAt))
        val body = JSONObject().put("links", rows).put("notified", JSONArray(notified.toList())).toString().toByteArray(Charsets.UTF_8)
        file.parentFile?.mkdirs()
        val stage = File(file.parentFile, file.name + ".new")
        stage.writeBytes(seal.seal(body)); check(stage.renameTo(file)) { "The signing notice list could not be saved" }
    }
    companion object {
        const val MAX = 20
        fun open(context: Context) = SigningNoticeStore(File(context.noBackupFilesDir, "signing-notice.bin"), KeystoreSigningSeal())
    }
}
