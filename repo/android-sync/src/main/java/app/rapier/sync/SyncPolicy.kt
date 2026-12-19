package app.rapier.sync

import java.net.URI
import java.security.MessageDigest

object SyncPolicy {
    const val PROTOCOL = 1
    const val MAIN_PACKAGE = "app.rapier"
    const val COMPANION_PACKAGE = "app.rapier.sync"
    const val PERMISSION = "$COMPANION_PACKAGE.permission.SYNC"
    const val API_ORIGIN = "https://api.cloudflare.com"
    const val MAX_FILE_BYTES = 150_000_000L
    val opaqueId = Regex("[a-f0-9]{32}")
    fun digest(bytes: ByteArray): String = hex(MessageDigest.getInstance("SHA-256").digest(bytes))
    internal const val HEX = "0123456789abcdef"
    fun hex(bytes: ByteArray): String = buildString(bytes.size * 2) { for (b in bytes) { append(HEX[(b.toInt() shr 4) and 15]); append(HEX[b.toInt() and 15]) } }
    fun byteCount(value: Long): Long {
        if (value < 0 || value > MAX_FILE_BYTES) throw Refusal("TOO_LARGE", "Keep the original locally; this REST transfer cannot accept the complete object.")
        return value
    }
    fun mainPackageFor(ownApplicationId: String): String {
        if (!ownApplicationId.startsWith(COMPANION_PACKAGE)) {
            throw SecurityException("Rapier Sync is not installed under its own package name")
        }
        val suffix = ownApplicationId.substring(COMPANION_PACKAGE.length)
        if (!buildSuffix.matches(suffix)) throw SecurityException("Unrecognized Rapier Sync build suffix")
        return MAIN_PACKAGE + suffix
    }

    fun permissionFor(ownApplicationId: String): String {
        mainPackageFor(ownApplicationId)
        return "$ownApplicationId.permission.SYNC"
    }

    private val buildSuffix = Regex("(?:\\.debug|\\.alpha)?")
    private val certificateDigest = Regex("[a-f0-9]{64}")

    fun admit(expectedCaller: String, callerPackages: Set<String>, callerCertificates: List<String>, ownCertificates: List<String>) {
        if (callerPackages != setOf(expectedCaller)) throw SecurityException("Untrusted sync caller")
        val caller = callerCertificates.map { it.lowercase() }
        val own = ownCertificates.map { it.lowercase() }
        if (caller.isEmpty() || own.isEmpty()) throw SecurityException("Untrusted sync caller: unsigned")
        if (caller.size != 1 || own.size != 1) throw SecurityException("Untrusted sync caller: more than one current signer")
        if (!certificateDigest.matches(caller[0]) || !certificateDigest.matches(own[0])) {
            throw SecurityException("Untrusted sync caller: unreadable signing certificate")
        }
        if (caller[0] != own[0]) throw SecurityException("Untrusted sync caller: signing certificate does not match")
    }
}

class Refusal(val code: String, message: String) : Exception(message)

sealed interface Destination { val id: String; val custody: String }

sealed interface OAuthDestination : Destination {
    val account: String
    val folderId: String
    fun withId(id: String): OAuthDestination
}

data class DropboxDestination(override val id: String, override val account: String, override val folderId: String, override val custody: String) : OAuthDestination {
    init {
        if (!SyncPolicy.opaqueId.matches(id) || !SyncPolicy.opaqueId.matches(custody) ||
            !Regex("dbid:[A-Za-z0-9_-]{1,128}").matches(account) || !Regex("id:[A-Za-z0-9_-]{1,128}").matches(folderId)) {
            throw Refusal("CONFIG", "The Dropbox destination has not been configured safely.")
        }
    }
    override fun withId(id: String) = copy(id = id)
}

data class DriveDestination(override val id: String, override val account: String, override val folderId: String, override val custody: String) : OAuthDestination {
    init {
        if (!SyncPolicy.opaqueId.matches(id) || !SyncPolicy.opaqueId.matches(custody) ||
            !Regex("google:[A-Za-z0-9_-]{1,255}").matches(account) || !Regex("[A-Za-z0-9_-]{1,256}").matches(folderId)) {
            throw Refusal("CONFIG", "The Google Drive destination has not been configured safely.")
        }
    }
    override fun withId(id: String) = copy(id = id)
}

data class OneDriveDestination(override val id: String, override val account: String, override val folderId: String, override val custody: String) : OAuthDestination {
    init {
        if (!SyncPolicy.opaqueId.matches(id) || !SyncPolicy.opaqueId.matches(custody) ||
            !Regex("microsoft:[A-Za-z0-9_-]{1,255}").matches(account) || !Regex("[A-Za-z0-9_.!-]{1,256}").matches(folderId)) {
            throw Refusal("CONFIG", "The OneDrive destination has not been configured safely.")
        }
    }
    override fun withId(id: String) = copy(id = id)
}

object WebDavPaths {
    fun segments(rawPath: String, typed: Boolean = false): List<String> {
        if (!rawPath.startsWith('/') || rawPath.any { it == '\\' || it <= ' ' || it == '\u007f' || it == '?' || it == '#' }) throw Refusal("AUTHORITY", "The destination path is not unambiguous.")
        val raw = rawPath.split('/').drop(1).let { if (it.lastOrNull() == "") it.dropLast(1) else it }
        return raw.map { part ->
            val decoded = try { decode(part) } catch (_: Exception) { throw Refusal("AUTHORITY", "The destination path has invalid encoding.") }
            if (decoded.isEmpty() || decoded == "." || decoded == ".." || decoded.any { it == '/' || it == '\\' || it < ' ' || it == '\u007f' } ||
                typed && Regex("%[0-9a-fA-F]{2}").containsMatchIn(decoded)) throw Refusal("AUTHORITY", "The destination path contains an ambiguous segment.")
            decoded
        }
    }
    private fun decode(part: String): String {
        val out = java.io.ByteArrayOutputStream(); var i = 0
        while (i < part.length) {
            val c = part[i]
            if (c == '%') {
                val hex = if (i + 2 < part.length) part.substring(i + 1, i + 3) else ""
                if (!Regex("[0-9a-fA-F]{2}").matches(hex)) throw IllegalArgumentException()
                out.write(hex.toInt(16)); i += 3
            } else { out.write(c.toString().toByteArray(Charsets.UTF_8)); i++ }
        }
        return Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(out.toByteArray())).toString()
    }
    fun lanHost(host: String): Boolean {
        val h = host.removePrefix("[").removeSuffix("]").lowercase()
        if (h == "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || (!h.contains('.') && !h.contains(':'))) return true
        if (h.contains(':')) return h == "::" || h == "::1" || Regex("^(?:f[cd]|fe[89ab])").containsMatchIn(h) || h.startsWith("::ffff:")
        val parts = h.split('.').map { it.toIntOrNull() ?: return false }
        if (parts.size != 4 || parts.any { it !in 0..255 }) return false
        val (a, b) = parts
        return a == 0 || a == 10 || a == 127 || a == 169 && b == 254 || a == 172 && b in 16..31 || a == 192 && b == 168 ||
            a == 100 && b in 64..127 || a >= 224
    }
}

data class R2Destination(override val id: String, val account: String, val bucket: String, override val custody: String, val jurisdiction: String = "default") : Destination {
    init {
        if (!SyncPolicy.opaqueId.matches(id) || !SyncPolicy.opaqueId.matches(account) || !SyncPolicy.opaqueId.matches(custody) ||
            !Regex("[a-z0-9][a-z0-9-]{1,61}[a-z0-9]").matches(bucket) ||
            jurisdiction !in setOf("default", "eu", "us", "fedramp", "fedramp-high")) throw Refusal("CONFIG", "The destination has not been configured safely.")
    }
}
