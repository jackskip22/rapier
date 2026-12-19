package app.rapier

import java.util.concurrent.CancellationException

internal class NativeNotesLeases {
    private data class Ticket(val session: Any, val id: String, val name: String, val reply: (Result<Boolean>) -> Unit)
    private val held = mutableMapOf<String, Ticket>()
    private val waiting = ArrayList<Ticket>()
    private var idleOwner: Thread? = null
    private fun promote(name: String): Ticket? = if (name in held) null else waiting.firstOrNull { it.name == name }?.also { waiting.remove(it); held[name] = it }

    fun <T> tryWhileIdle(action: () -> T): T? {
        val admitted = synchronized(this) {
            if (held.isNotEmpty() || waiting.isNotEmpty() || idleOwner != null) false
            else { idleOwner = Thread.currentThread(); true }
        }
        if (!admitted) return null
        try {
            return action()
        } finally {
            synchronized(this) {
                if (idleOwner === Thread.currentThread()) idleOwner = null
                (this as java.lang.Object).notifyAll()
            }
        }
    }

    fun acquire(session: Any, id: String, name: String = "rapier-notes:notes", ifAvailable: Boolean = false, reply: (Result<Boolean>) -> Unit) {
        var unavailable = false
        val next = synchronized(this) {
            while (idleOwner != null && idleOwner !== Thread.currentThread()) {
                if (ifAvailable) { unavailable = true; return@synchronized null }
                (this as java.lang.Object).wait()
            }
            require(id.isNotBlank() && id.length <= 160)
            require(name == "rapier-notes:notes" || recordingLease.matches(name)) { "Unknown Notes lease" }
            require(held.values.none { it.session === session && it.id == id } && waiting.none { it.session === session && it.id == id }) { "Duplicate Notes lease" }
            if (ifAvailable && (name in held || waiting.any { it.name == name })) { unavailable = true; null }
            else { waiting.add(Ticket(session, id, name, reply)); promote(name) }
        }
        if (unavailable) reply(Result.success(false)) else next?.reply?.invoke(Result.success(true))
    }
    fun cancel(session: Any, id: String) {
        val cancelled = synchronized(this) { waiting.firstOrNull { it.session === session && it.id == id }?.also { waiting.remove(it) } }
        cancelled?.reply?.invoke(Result.failure(CancellationException("Notes lease canceled")))
    }
    fun release(session: Any, id: String) {
        val next = synchronized(this) {
            val owner = held.values.firstOrNull { it.session === session && it.id == id }
            if (owner == null) null else { held.remove(owner.name); promote(owner.name) }
        }
        cancel(session, id)
        next?.reply?.invoke(Result.success(true))
    }
    fun busy(): Boolean = synchronized(this) { held.isNotEmpty() || waiting.isNotEmpty() }
    fun recording(): Boolean = synchronized(this) {
        held.keys.any { it.startsWith("rapier-notes-recording:") } || waiting.any { it.name.startsWith("rapier-notes-recording:") }
    }
    fun close(session: Any) {
        val result = synchronized(this) {
            val removed = waiting.filter { it.session === session }; waiting.removeAll(removed.toSet())
            val names = held.values.filter { it.session === session }.map { it.name }
            names.forEach { held.remove(it) }
            removed to names.mapNotNull(::promote)
        }
        result.first.forEach { it.reply(Result.failure(CancellationException("Notes session closed"))) }
        result.second.forEach { it.reply(Result.success(true)) }
    }
    companion object { private val recordingLease = Regex("rapier-notes-recording:notes:\\.rapier-recording-[a-f0-9]{32}-[A-Za-z0-9_.%~-]{1,144}") }
}
