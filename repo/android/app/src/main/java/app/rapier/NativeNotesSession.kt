package app.rapier

import java.io.File
import java.util.concurrent.Executors

internal class NativeNotesSession(root: File, private val leases: NativeNotesLeases = sharedLeases, private val startup: NotesStartup,
    private val store: NativeNotesBytes = NativeNotesStore(root)) {
    init { require(root.absoluteFile.toPath().normalize().toFile() == startup.root) { "Notes startup belongs to another folder" } }
    val generation: String = java.util.UUID.randomUUID().toString()
    private val io = Executors.newSingleThreadExecutor { job -> Thread(job, "RapierNotesIO").apply { isDaemon = true } }
    private var closed = false

    @Synchronized fun acquireLease(id: String, name: String = "rapier-notes:notes", ifAvailable: Boolean = false, reply: (Result<Boolean>) -> Unit) {
        if (closed) { reply(Result.failure(IllegalStateException("The native Notes session closed"))); return }
        try { leases.acquire(this, id, name, ifAvailable, reply) } catch (error: Exception) { reply(Result.failure(error)) }
    }
    @Synchronized fun cancelLease(id: String) { leases.cancel(this, id) }
    @Synchronized fun releaseLease(id: String, reply: (Result<Unit>) -> Unit) {
        enqueue({ leases.release(this@NativeNotesSession, id) }, reply)
    }
    @Synchronized fun <T> execute(operation: NativeNotesBytes.() -> T, reply: (Result<T>) -> Unit) {
        enqueue({ if (store is NativeNotesStore) startup.awaitReady(true); store.operation() }, reply)
    }
    private fun <T> enqueue(operation: () -> T, reply: (Result<T>) -> Unit) {
        if (closed) { reply(Result.failure(IllegalStateException("The native Notes session closed"))); return }
        io.execute { reply(runCatching(operation)) }
    }
    fun storageBlocked(): Boolean = leases.busy()
    fun recording(): Boolean = leases.recording()
    fun writersBusy(): Boolean = (store as? NativeNotesStore)?.storageBusy() ?: true
    fun abandonedTempsOpen(): Boolean = (store as? NativeNotesStore)?.abandonedTempsOpen() ?: false
    fun abandonedCutoff(): Long = (store as? NativeNotesStore)?.abandonedCutoff() ?: 0L
    fun reclaimAbandonedTemps(reply: (Result<Long>) -> Unit) {
        execute({
            leases.tryWhileIdle { (this as? NativeNotesStore)?.reclaimAbandonedTemps() ?: -1L } ?: -1L
        }, reply)
    }
    @Synchronized fun close(cleanup: () -> Unit = {}) {
        if (closed) return
        closed = true
        io.execute { try { runCatching(cleanup); store.close() } finally { try { leases.close(this) } finally { io.shutdown() } } }
    }
    companion object { private val sharedLeases = NativeNotesLeases() }
}
