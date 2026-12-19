package app.rapier.sync

object SyncProtocol {
    const val MAJOR = 2
    const val MINOR = 6
    const val DESCRIPTOR = "app.rapier.sync.IRapierSync"
    const val ENTITLEMENT_DESCRIPTOR = "app.rapier.sync.IRapierPro"
    const val PRO_ENTITLEMENT = "pro.entitlement"
    val TRANSFER = listOf(PRO_ENTITLEMENT, "plain.files", "retry.explicit")
    const val PLAIN_OUTBOX = "plain.outbox"
    const val PLAIN_BATCH_RETIRE = "plain.batch.retire"
    const val PLAIN_CASE_RENAME = "plain.case.rename"
    const val PLAIN_GITHUB_BATCH = "plain.github.batch"
    const val SIGNING_PENDING = "signing.pending"
    private val capabilityName = Regex("[a-z][a-z0-9.]{0,47}")
    data class Agreement(val major: Int, val minor: Int, val capabilities: List<String>)

    fun requireMajor(major: Int) {
        if (major != MAJOR) throw ProtocolRefusal("PROTOCOL", "Update Rapier and Rapier Sync together. No data was transferred by this request.")
    }

    fun negotiate(major: Int, minor: Int, required: List<String>, outboxEnabled: Boolean = false): Agreement {
        requireMajor(major)
        if (minor !in 0..65535 || required.size > 16 || required.distinct().size != required.size ||
            required.any { !capabilityName.matches(it) }) {
            throw ProtocolRefusal("PROTOCOL", "The sync protocol request is not valid. No data was transferred by this request.")
        }
        val offered = TRANSFER + (if (outboxEnabled && minor >= 3) listOf(PLAIN_OUTBOX) else emptyList()) +
            (if (outboxEnabled && minor >= 4) listOf(PLAIN_BATCH_RETIRE) else emptyList()) +
            (if (minor >= 5) listOf(PLAIN_CASE_RENAME) else emptyList()) +
            (if (outboxEnabled && minor >= 5) listOf(PLAIN_GITHUB_BATCH) else emptyList()) +
            (if (minor >= 6) listOf(SIGNING_PENDING) else emptyList())
        if (required.any { it !in offered }) {
            throw ProtocolRefusal("CAPABILITY", "This Rapier Sync cannot provide a required capability. Update both apps; local notes are unchanged.")
        }
        return Agreement(MAJOR, minOf(minor, MINOR), offered.toList())
    }

    fun accept(major: Int, minor: Int, capabilities: List<String>, required: List<String>): Agreement {
        requireMajor(major)
        if (minor !in 0..MINOR || capabilities.size > 16 || capabilities.distinct().size != capabilities.size ||
            PLAIN_OUTBOX in capabilities && minor < 3 ||
            PLAIN_BATCH_RETIRE in capabilities && (minor < 4 || PLAIN_OUTBOX !in capabilities) ||
            PLAIN_CASE_RENAME in capabilities && minor < 5 ||
            SIGNING_PENDING in capabilities && minor < 6 ||
            PLAIN_GITHUB_BATCH in capabilities && (minor < 5 || PLAIN_OUTBOX !in capabilities || PLAIN_BATCH_RETIRE !in capabilities) ||
            capabilities.any { !capabilityName.matches(it) } || required.any { it !in capabilities }) {
            throw ProtocolRefusal("PROTOCOL", "The companion did not agree to the requested sync protocol. Nothing was transferred.")
        }
        return Agreement(major, minor, capabilities.toList())
    }

    const val PLAIN_FILES = "plain.files"
    val PLAIN_DESTINATION = Regex("([a-f0-9]{32})/(cloudflare|icloud|dropbox|drive|github|onedrive|webdav|s3|r2|workspace)/([a-f0-9]{32})")
    const val PLAIN_MARKER = ".rapier-sync"
    val DROPBOX_ID = Regex("id:[A-Za-z0-9_-]{1,256}")
    val ONEDRIVE_ID = Regex("[A-Za-z0-9!._-]{1,256}")
    val CENSUS_AREAS = setOf("notes", "attachments", "audio")
    val AREAS = setOf("notes", "attachments", "audio", ".rapier-settings", ".rapier/history", ".rapier/removed")
    val SETTINGS_ASSET_NAME = Regex("[a-f0-9]{64}")
    val PLAIN_REVISION = Regex("[\\x21-\\x7e]{1,256}")
    fun gitHubPlace(destination: String, marker: String, repositoryId: String, branch: String, folder: String): String {
        fun quoted(value: String): String = buildString {
            append('"')
            for (index in value.indices) {
                val char = value[index]
                when (char) {
                    '"' -> append("\\\"")
                    '\\' -> append("\\\\")
                    '\b' -> append("\\b")
                    '\u000c' -> append("\\f")
                    '\n' -> append("\\n")
                    '\r' -> append("\\r")
                    '\t' -> append("\\t")
                    else -> {
                        val lone = char.isHighSurrogate() && (index + 1 == value.length || !value[index + 1].isLowSurrogate()) ||
                            char.isLowSurrogate() && (index == 0 || !value[index - 1].isHighSurrogate())
                        if (char < ' ' || lone) append("\\u").append(char.code.toString(16).padStart(4, '0'))
                        else append(char)
                    }
                }
            }
            append('"')
        }
        return "[\"companion\"," + quoted(destination) + "," + quoted(marker) + ",[\"github\"," +
            quoted(repositoryId) + "," + quoted(branch) + "," + quoted(folder) + "," + quoted(marker) + "],\"notes\"]"
    }
    fun plainName(area: String, name: String, listing: Boolean = false) {
        if (area !in AREAS || name.isEmpty() || name.length > 255 || name == "." || name == ".." || name.equals(PLAIN_MARKER, ignoreCase = true) ||
            !listing && name.startsWith(".rapier-case-", ignoreCase = true) ||
            name.any { it == '/' || it == '\\' || it.code < 0x20 || it.code == 0x7f } ||
            area == ".rapier-settings" && !SETTINGS_ASSET_NAME.matches(name)) {
            throw ProtocolRefusal("AUTHORITY", "Only one file at the top of the approved plain-files folder can be used.")
        }
    }

}

class ProtocolRefusal(val code: String, message: String) : Exception(message)
