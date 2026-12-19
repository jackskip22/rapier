package app.rapier

import java.io.Closeable
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

internal class ProviderUnavailableException : IOException("The file provider isn't answering. Your document is still here. Try again.")

internal class ProviderIO(private val timeoutMs: Long = 10_000, calls: Int = 2) : Closeable {
    private val pool = ThreadPoolExecutor(calls, calls, 30, TimeUnit.SECONDS, ArrayBlockingQueue<Runnable>(calls),
        { task -> Thread(task, "RapierProvider").apply { isDaemon = true } }).apply { allowCoreThreadTimeOut(true) }
    private val unfinished = AtomicInteger()

    fun <T> call(action: () -> T): T = runCall(false, action)

    private fun <T> runCall(cleanup: Boolean, action: () -> T): T {
        if (!cleanup && unfinished.get() > 0) throw ProviderUnavailableException()
        val expired = AtomicBoolean()
        val gate = Any()
        var started = false; var ended = false
        val task = object : FutureTask<T>(java.util.concurrent.Callable {
            synchronized(gate) { if (expired.get()) throw ProviderUnavailableException(); started = true }
            try { action() } finally { synchronized(gate) { ended = true; if (expired.get()) unfinished.decrementAndGet() } }
        }) {
            override fun set(value: T) {
                val abandoned = synchronized(gate) { if (expired.get()) true else { super.set(value); false } }
                if (abandoned && value is Closeable) runCatching { value.close() }
            }
        }
        try { pool.execute(task) } catch (_: RejectedExecutionException) { throw ProviderUnavailableException() }
        try { return task.get(timeoutMs, TimeUnit.MILLISECONDS) }
        catch (_: TimeoutException) {
            val timedOut = synchronized(gate) { if (task.isDone) false else {
                expired.set(true); if (started && !ended) unfinished.incrementAndGet(); task.cancel(true); true
            } }
            if (!timedOut) return task.get()
            pool.remove(task)
            throw ProviderUnavailableException()
        }
        catch (error: InterruptedException) {
            synchronized(gate) { expired.set(true); if (started && !ended) unfinished.incrementAndGet(); task.cancel(true) }
            pool.remove(task); Thread.currentThread().interrupt(); throw error
        }
        catch (error: ExecutionException) { throw error.cause ?: error }
    }

    fun input(open: () -> InputStream?): InputStream? {
        val source = call(open) ?: return null
        return object : FilterInputStream(source) {
            override fun read(): Int = call { source.read() }
            override fun read(bytes: ByteArray, offset: Int, length: Int): Int = call { source.read(bytes, offset, length) }
            override fun skip(count: Long): Long = call { source.skip(count) }
            override fun close() { runCall(true) { source.close() } }
        }
    }
    fun <T : Closeable, R> use(resource: T, action: (T) -> R): R {
        var failure: Throwable? = null
        try { return action(resource) }
        catch (error: Throwable) { failure = error; throw error }
        finally {
            try { runCall(true) { resource.close() } }
            catch (error: Throwable) { if (failure == null) throw error else failure.addSuppressed(error) }
        }
    }
    override fun close() { pool.shutdownNow() }
    companion object { val shared = ProviderIO() }
}
