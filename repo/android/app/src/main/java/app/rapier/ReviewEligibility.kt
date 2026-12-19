package app.rapier

import java.security.MessageDigest

internal class ReviewEligibility(
    private val store: Store,
    private val nowMillis: () -> Long = System::currentTimeMillis,
    private val elapsedMillis: () -> Long = { System.nanoTime() / 1_000_000L }
) {
    interface Store {
        fun read(): String?
        fun write(value: String): Boolean
    }

    enum class Completion { DRAWING_DONE, SAVED_DOCUMENT_LEFT }

    private var sessionStartedAt: Long? = null
    private var latestWallTime: Long? = null

    fun startSession(): Boolean = guarded {
        sessionStartedAt = null
        val elapsed = elapsedMillis()
        if (elapsed < 0L) return@guarded false
        sessionStartedAt = elapsed
        updateUse(null)
    }

    fun endSession() = synchronized(LOCK) { sessionStartedAt = null }

    fun recordUse(): Boolean = guarded { updateUse(null) }

    fun recordSavedDocument(identity: String): Boolean = guarded {
        if (identity.isBlank() || identity.length > 16_384) return@guarded false
        updateUse(identity)
    }

    fun canPrompt(completion: Completion?, idle: Boolean): Boolean = guarded {
        eligible(completion, idle)
    }

    fun claimPrompt(completion: Completion?, idle: Boolean): Boolean = guarded {
        eligible(completion, idle) && store.write(CLAIMED)
    }

    private fun updateUse(identity: String?): Boolean {
        if (sessionStartedAt == null) return false
        val now = wallTime() ?: return false
        val raw = store.read()
        if (raw == CLAIMED) return false
        val day = now / DAY
        val old = if (raw == null) null else decode(raw) ?: return false
        if (old != null && now < old.lastUse) return false
        val days = old?.days.orEmpty()
        val documents = old?.documents.orEmpty()
        val digest = if (identity != null && documents.size < MIN_DOCUMENTS) digest(identity) else null
        val next = State(
            firstUse = old?.firstUse ?: now,
            lastUse = if (old == null || day > old.lastUse / DAY || (digest != null && digest !in documents)) now else old.lastUse,
            days = if (days.size < MIN_DAYS) days + day else days,
            documents = if (digest == null) documents else documents + digest
        )
        return next == old || store.write(encode(next))
    }

    private fun eligible(completion: Completion?, idle: Boolean): Boolean {
        if (completion == null || !idle) return false
        val start = sessionStartedAt ?: return false
        val elapsed = elapsedMillis()
        if (elapsed < start || elapsed - start < MIN_SESSION) return false
        val now = wallTime() ?: return false
        val raw = store.read() ?: return false
        if (raw == CLAIMED) return false
        val state = decode(raw) ?: return false
        return now >= state.lastUse && now - state.firstUse >= MIN_AGE &&
            state.days.size >= MIN_DAYS && state.documents.size >= MIN_DOCUMENTS
    }

    private fun wallTime(): Long? {
        val now = nowMillis()
        if (now < 0L || (latestWallTime != null && now < latestWallTime!!)) return null
        latestWallTime = now
        return now
    }

    private fun guarded(action: () -> Boolean): Boolean = synchronized(LOCK) {
        try { action() } catch (_: Exception) { false }
    }

    private data class State(val firstUse: Long, val lastUse: Long, val days: Set<Long>, val documents: Set<String>)

    private fun encode(state: State): String = listOf(
        state.firstUse.toString(), state.lastUse.toString(),
        state.days.sorted().joinToString(","), state.documents.sorted().joinToString(",")
    ).joinToString("\n")

    private fun decode(raw: String): State? {
        if (raw.length > 2048) return null
        val fields = raw.split('\n')
        if (fields.size != 4) return null
        val first = fields[0].toLongOrNull() ?: return null
        val last = fields[1].toLongOrNull() ?: return null
        if (first < 0L || last < first) return null
        val days = fields[2].split(',').map { it.toLongOrNull() ?: return null }
        if (days.size !in 1..MIN_DAYS || days.distinct().size != days.size ||
            days.any { it < first / DAY || it > last / DAY }) return null
        val documents = if (fields[3].isEmpty()) emptyList() else fields[3].split(',')
        if (documents.size > MIN_DOCUMENTS || documents.distinct().size != documents.size ||
            documents.any { it.length != 64 || it.any { c -> c !in '0'..'9' && c !in 'a'..'f' } }) return null
        return State(first, last, days.toSet(), documents.toSet())
    }

    private fun digest(identity: String): String {
        val bytes = MessageDigest.getInstance("SHA-256").digest(identity.toByteArray(Charsets.UTF_8))
        val hex = "0123456789abcdef"
        return buildString(64) { for (byte in bytes) {
            val value = byte.toInt() and 255
            append(hex[value ushr 4]); append(hex[value and 15])
        } }
    }

    private companion object {
        val LOCK = Any()
        const val CLAIMED = "claimed"
        const val DAY = 86_400_000L
        const val MIN_AGE = 30L * DAY
        const val MIN_DAYS = 15
        const val MIN_DOCUMENTS = 10
        const val MIN_SESSION = 60_000L
    }
}
