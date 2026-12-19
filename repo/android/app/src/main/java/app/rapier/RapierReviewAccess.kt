package app.rapier

import java.security.MessageDigest

internal object RapierReviewAccess {
    private const val CODE_DIGEST = BuildConfig.REVIEW_CODE_DIGEST

    private fun normalise(code: String): String =
        code.uppercase().filter { it in '0'..'9' || it in 'A'..'Z' }

    fun matches(code: String): Boolean {
        if (code.length > MAX_CODE_CHARS) return false
        val offered = normalise(code)
        if (offered.isEmpty()) return false
        val digest = MessageDigest.getInstance("SHA-256").digest(offered.toByteArray(Charsets.US_ASCII))
        return MessageDigest.isEqual(digest, hexToBytes(CODE_DIGEST))
    }

    private fun hexToBytes(hex: String): ByteArray =
        ByteArray(hex.length / 2) { ((hex[it * 2].digitToInt(16) shl 4) or hex[it * 2 + 1].digitToInt(16)).toByte() }

    const val MAX_CODE_CHARS = 64
}
