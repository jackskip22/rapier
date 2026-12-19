package app.rapier

object NativeTransport {
    const val VERSION = 1
    const val BINARY_LANE = false
    const val HEADER_LIMIT = 64 * 1024
    const val CONTROL_LIMIT = 512 * 1024
    private const val PREFIX = 8
    private val MAGIC = byteArrayOf(0x52, 0x50, 0x52, 0x31)

    fun jsonBounded(text: String, maxChars: Int = HEADER_LIMIT): Boolean {
        if (text.length > maxChars) return false
        var depth = 0
        var quoted = false
        var escaped = false
        for (char in text) {
            if (quoted) {
                if (escaped) escaped = false
                else if (char == '\\') escaped = true
                else if (char == '"') quoted = false
            } else when (char) {
                '"' -> quoted = true
                '{', '[' -> { if (++depth > 128) return false }
                '}', ']' -> depth--
            }
        }
        return true
    }

    class Opened(val header: String, val bytes: ByteArray, val payloadOffset: Int) {
        val payloadLength: Int get() = bytes.size - payloadOffset
        fun payload(): ByteArray = bytes.copyOfRange(payloadOffset, bytes.size)
    }

    fun frame(header: String, payload: ByteArray, from: Int = 0, to: Int = payload.size): ByteArray {
        require(from in 0..to && to <= payload.size) { "the payload range is outside the bytes" }
        return frame(header, to - from) { out, at -> payload.copyInto(out, at, from, to) }
    }

    fun frame(header: String, payloadLength: Int, fill: (ByteArray, Int) -> Unit): ByteArray {
        val head = header.toByteArray(Charsets.UTF_8)
        require(head.size <= HEADER_LIMIT) { "the frame header is too large" }
        require(payloadLength >= 0) { "the payload length is negative" }
        val out = ByteArray(PREFIX + head.size + payloadLength)
        MAGIC.copyInto(out, 0)
        val length = head.size
        out[4] = (length and 0xff).toByte(); out[5] = ((length ushr 8) and 0xff).toByte()
        out[6] = ((length ushr 16) and 0xff).toByte(); out[7] = ((length ushr 24) and 0xff).toByte()
        head.copyInto(out, PREFIX)
        fill(out, PREFIX + head.size)
        return out
    }

    fun textForm(bytes: ByteArray): String = java.util.Base64.getEncoder().encodeToString(bytes)

    fun textBytes(text: String, limit: Int): ByteArray? {
        if (text.length > (limit + 2) / 3 * 4) return null
        return try { java.util.Base64.getDecoder().decode(text) } catch (_: IllegalArgumentException) { null }?.takeIf { it.size <= limit }
    }

    fun open(bytes: ByteArray): Opened? {
        if (bytes.size < PREFIX) return null
        for (at in MAGIC.indices) if (bytes[at] != MAGIC[at]) return null
        val length = (bytes[4].toLong() and 0xff) or ((bytes[5].toLong() and 0xff) shl 8) or
            ((bytes[6].toLong() and 0xff) shl 16) or ((bytes[7].toLong() and 0xff) shl 24)
        if (length > HEADER_LIMIT || PREFIX + length > bytes.size) return null
        val end = PREFIX + length.toInt()
        val header = try {
            Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(bytes, PREFIX, length.toInt())).toString()
        } catch (_: java.nio.charset.CharacterCodingException) { return null }
        if (!jsonBounded(header)) return null
        return Opened(header, bytes, end)
    }

    fun stale(generation: String?, current: String?): Boolean =
        generation != null && current != null && generation != current
}
