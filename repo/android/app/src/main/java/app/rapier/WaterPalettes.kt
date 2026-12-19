package app.rapier

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.nio.file.StandardOpenOption.READ
import java.security.MessageDigest

internal class WaterPalettes(private val file: File) {
    fun read(): JSONObject = synchronized(lock) { readLocked() }

    fun snapshot(): ByteArray? = synchronized(lock) { savedBytes()?.also { checkedBytes(it) } }

    fun restore(bytes: ByteArray) = synchronized(lock) {
        checkedBytes(bytes)
        val current = savedBytes()
        if (current != null) {
            checkedBytes(current)
            check(current.contentEquals(bytes)) { "Your saved palettes differ. The restored copy was kept in the Android backup." }
        } else keepBytes(bytes)
    }

    fun write(revision: String, palettes: JSONArray): JSONObject = synchronized(lock) {
        val current = readLocked()
        check(current.getString("revision") == revision) { "The palettes changed. Open them again before saving." }
        val document = checked(JSONObject().put("version", 1).put("palettes", palettes))
        val bytes = document.toString().toByteArray(Charsets.UTF_8)
        require(bytes.size <= MAX_BYTES) { "The saved palettes are full. Keep this mix in another palette." }
        keepBytes(bytes)
        response(bytes, document)
    }

    private fun keepBytes(bytes: ByteArray) {
        Files.createDirectories(file.parentFile!!.toPath())
        require(!Files.isSymbolicLink(file.parentFile!!.toPath())) { "The palettes directory is invalid" }
        val stage = File.createTempFile(".water-palettes-", ".tmp", file.parentFile)
        try {
            FileOutputStream(stage).use { it.write(bytes); it.fd.sync() }
            check(stage.readBytes().contentEquals(bytes)) { "The palettes could not be kept" }
            Files.move(stage.toPath(), file.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
            FileChannel.open(file.parentFile!!.toPath(), READ).use { it.force(true) }
        } finally { Files.deleteIfExists(stage.toPath()) }
    }

    private fun readLocked(): JSONObject {
        val bytes = savedBytes() ?: return JSONObject().put("revision", "missing").put("palettes", JSONArray())
        return response(bytes, checkedBytes(bytes))
    }

    private fun savedBytes(): ByteArray? {
        if (!Files.exists(file.toPath(), NOFOLLOW_LINKS)) return null
        require(Files.isRegularFile(file.toPath(), NOFOLLOW_LINKS) && !Files.isSymbolicLink(file.toPath()) && file.length() <= MAX_BYTES) { "The kept palettes are unreadable. Their bytes were kept." }
        return file.inputStream().use { input ->
            val buffer = ByteArray(MAX_BYTES + 1)
            var size = 0
            while (size < buffer.size) {
                val read = input.read(buffer, size, buffer.size - size)
                if (read < 0) break
                if (read > 0) size += read
            }
            require(size <= MAX_BYTES) { "The kept palettes are too large. Their bytes were kept." }
            buffer.copyOf(size)
        }
    }

    private fun response(bytes: ByteArray, value: JSONObject): JSONObject = JSONObject()
        .put("revision", MessageDigest.getInstance("SHA-256").digest(bytes).toHex())
        .put("palettes", value.getJSONArray("palettes"))

    companion object {
        const val FILE_NAME = "water-palettes.json"
        const val MAX_BYTES = 256 * 1024
        const val MAX_PALETTES = 64
        const val MAX_ENTRIES = 64
        private val lock = Any()
        private val id = Regex("[A-Za-z0-9][A-Za-z0-9_-]{0,63}")

        fun checkedBytes(bytes: ByteArray): JSONObject {
            require(bytes.size in 1..MAX_BYTES) { "The saved palettes are too large or empty. Their bytes were kept." }
            return checked(JSONObject(Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(bytes)).toString()))
        }

        fun checked(value: JSONObject): JSONObject {
            keys(value, setOf("version", "palettes"))
            require(value.get("version") is Number && value.getDouble("version") == 1.0) { "Unsupported palette document" }
            val palettes = value.getJSONArray("palettes")
            require(palettes.length() <= MAX_PALETTES) { "There are too many saved palettes" }
            val paletteIds = mutableSetOf<String>()
            for (i in 0 until palettes.length()) {
                val palette = palettes.getJSONObject(i)
                keys(palette, setOf("id", "name", "entries"))
                require(paletteIds.add(identifier(palette, "id"))) { "A saved palette is repeated" }
                name(palette)
                val entries = palette.getJSONArray("entries")
                require(entries.length() <= MAX_ENTRIES) { "The palette is full" }
                val entryIds = mutableSetOf<String>()
                for (j in 0 until entries.length()) {
                    val entry = entries.getJSONObject(j)
                    keys(entry, setOf("id", "name", "pigment"))
                    require(entryIds.add(identifier(entry, "id"))) { "A palette entry is repeated" }
                    name(entry)
                    pigment(entry.get("pigment"))
                }
            }
            require(value.toString().toByteArray(Charsets.UTF_8).size <= MAX_BYTES) { "The saved palettes are full" }
            return value
        }

        private fun pigment(value: Any) {
            if (value is String) { require(id.matches(value)) { "Invalid saved pigment" }; return }
            require(value is JSONObject) { "Invalid saved mixture" }
            keys(value, setOf("coefficients", "granulation", "staining", "source", "finish"))
            val bands = value.getJSONArray("coefficients")
            require(bands.length() == 8) { "The mixture needs eight spectral coefficients" }
            for (i in 0 until bands.length()) {
                val n = number(bands.get(i))
                require(kotlin.math.abs(n) <= 10000 && (i < 7 || n >= 0)) { "Invalid spectral coefficient" }
            }
            for (key in listOf("granulation", "staining")) if (value.has(key)) unit(value.get(key))
            if (value.has("source")) require(value.get("source") in setOf("pigment", "raster")) { "Invalid pigment source" }
            if (value.has("finish")) {
                val finish = value.getJSONObject("finish")
                keys(finish, setOf("settling", "sheen", "iridescence"))
                unit(finish.get("settling")); unit(finish.get("iridescence"))
                val sheen = finish.getJSONArray("sheen")
                require(sheen.length() == 3) { "Invalid pigment sheen" }
                for (i in 0 until 3) unit(sheen.get(i))
            }
        }

        private fun keys(value: JSONObject, allowed: Set<String>) {
            require(value.keys().asSequence().all { it in allowed }) { "Invalid palette field" }
        }

        private fun identifier(value: JSONObject, key: String): String {
            val result = value.get(key)
            require(result is String && id.matches(result)) { "Invalid palette identity" }
            return result
        }

        private fun name(value: JSONObject) {
            val name = value.get("name")
            require(name is String && name == name.trim() && name.codePointCount(0, name.length) in 1..80) { "Palette names need 1 to 80 characters" }
            var index = 0
            while (index < name.length) {
                val char = name[index]
                require(!Character.isISOControl(char) && !Character.isLowSurrogate(char)) { "Invalid palette name" }
                if (Character.isHighSurrogate(char)) {
                    require(index + 1 < name.length && Character.isLowSurrogate(name[index + 1])) { "Invalid palette name" }
                    index++
                }
                index++
            }
        }

        private fun number(value: Any): Double {
            require(value is Number && value.toDouble().isFinite()) { "Invalid pigment number" }
            return value.toDouble()
        }

        private fun unit(value: Any) { require(number(value) in 0.0..1.0) { "Invalid pigment amount" } }
    }
}
