package app.rapier.sync

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class SecretBox(private val directory: File, private val durability: FileDurability = androidFileDurability) {
    companion object { internal val monitor = Any() }
    private val alias = "rapier-sync-credential-wrap-v1"
    private fun syncDirectory() = durability.syncDirectory(directory)
    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(alias, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setRandomizedEncryptionRequired(true).build())
        }.generateKey()
    }
    private fun file(name: String): AtomicFile {
        if (!Regex("[a-z][a-z0-9-]{0,63}").matches(name)) throw Refusal("AUTHORITY", "Invalid secret slot.")
        if (!directory.isDirectory && !directory.mkdirs()) throw Refusal("STORAGE", "Credential storage is unavailable.")
        return AtomicFile(File(directory, name))
    }
    fun write(name: String, bytes: ByteArray) = synchronized(monitor) {
        if (bytes.size > 64 * 1024) throw Refusal("SIZE", "Credential state is too large.")
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()); updateAAD(name.toByteArray()) }
        val sealed = cipher.doFinal(bytes); val file = file(name); val output = file.startWrite()
        try { output.write(byteArrayOf(1)); output.write(cipher.iv); output.write(sealed); output.fd.sync(); file.finishWrite(output) }
        catch (e: Exception) { file.failWrite(output); throw Refusal("STORAGE", "Credential state was not committed.") }
        try { syncDirectory() } catch (_: Exception) { throw Refusal("STORAGE", "Credential durability was not confirmed.") }
    }
    fun read(name: String): ByteArray? = synchronized(monitor) {
        val file = file(name)
        val backup = File(directory, "$name.bak")
        if (!file.baseFile.exists() && !backup.exists()) return null
        try {
            val bytes = file.openRead().use { input ->
                if (input.channel.size() !in 29..(64 * 1024 + 29)) throw Refusal("CREDENTIAL", "Credential state is damaged; reconnect.")
                input.readBytes()
            }
            if (bytes.size !in 29..(64 * 1024 + 29) || bytes[0] != 1.toByte()) throw Refusal("CREDENTIAL", "Unknown credential format.")
            val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply {
                init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes.copyOfRange(1, 13))); updateAAD(name.toByteArray())
            }
            return cipher.doFinal(bytes.copyOfRange(13, bytes.size))
        } catch (_: Exception) { throw Refusal("CREDENTIAL", "The device cannot unlock its saved provider credentials; reconnect.") }
    }
    fun remove(name: String) = synchronized(monitor) {
        val saved = file(name)
        saved.delete()
        if (listOf(saved.baseFile, File(directory, "$name.bak"), File(directory, "$name.new")).any { it.exists() }) {
            throw Refusal("STORAGE", "The device did not confirm credential removal.")
        }
        syncDirectory()
    }

    fun slot(name: String): CredentialSlot = object : CredentialSlot {
        override val monitor: Any get() = SecretBox.monitor
        override fun read() = this@SecretBox.read(name)
        override fun write(bytes: ByteArray) = this@SecretBox.write(name, bytes)
        override fun remove() = this@SecretBox.remove(name)
    }
}
