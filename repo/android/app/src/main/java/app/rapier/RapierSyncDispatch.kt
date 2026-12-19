package app.rapier

import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicInteger

internal class RapierSyncDispatch {
    private fun lane(name: String) = Executors.newSingleThreadExecutor { job ->
        Thread(job, name).apply { isDaemon = true }
    }
    val data = lane("RapierSyncIO")
    val control = lane("RapierSyncControl")
    private val staging = lane("RapierSyncStaging")
    private val lifecycle = Any()
    private var closed = false

    fun execute(operation: String, action: () -> Unit) = synchronized(lifecycle) {
        if (closed) throw RejectedExecutionException("The Notes renderer closed")
        val executor = when (operation) {
            "sync.pause", "sync.plain.outbox.retire" -> control
            "sync.plain.put.begin", "sync.plain.enqueue.begin", "sync.plain.enqueue.end", "sync.plain.batch.commit",
            "sync.plain.github.batch.commit",
            "sync.plain.put.chunk", "sync.plain.get.chunk", "sync.plain.get.end", "sync.cancel",
            "sync.plain.outbox.list", "sync.plain.outbox.get.begin" -> staging
            "sync.plain.batch.retire" -> data
            else -> data
        }
        executor.execute(action)
    }

    fun close(detach: () -> Unit, cleanup: () -> Unit) = synchronized(lifecycle) {
        if (closed) return@synchronized
        closed = true
        val remaining = AtomicInteger(3)
        fun finished() { if (remaining.decrementAndGet() == 0) cleanup() }
        control.execute { try { detach() } finally { finished() } }
        control.shutdown()
        staging.execute { finished() }
        staging.shutdown()
        data.execute { finished() }
        data.shutdown()
    }
}
