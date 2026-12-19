package app.rapier

internal class SpeechFeed(private val keepBytes: Int = BYTES_PER_SECOND * 4) {
    interface Sink {
        fun write(bytes: ByteArray, offset: Int, length: Int): Boolean
        fun close()
    }

    private val ring = ByteArray(keepBytes)
    private var received = 0L
    private var delivered = 0L
    private var sink: Sink? = null
    private var sinkStart = 0L

    @get:Synchronized val clockMs: Long get() = received / BYTES_PER_MS
    @get:Synchronized val sessionStartMs: Long get() = sinkStart / BYTES_PER_MS
    @get:Synchronized val attached: Boolean get() = sink != null

    @Synchronized fun push(data: ByteArray) {
        val length = data.size and 1.inv()
        if (length == 0) return
        for (i in 0 until length) ring[((received + i) % keepBytes).toInt()] = data[i]
        received += length
        val open = sink ?: return
        if (open.write(data, 0, length)) delivered = received else detachLocked()
    }

    @Synchronized fun attach(next: Sink) {
        detachLocked()
        val start = maxOf(delivered, received - keepBytes)
        val count = (received - start).toInt()
        var ok = true
        if (count > 0) {
            val replay = ByteArray(count)
            for (i in 0 until count) replay[i] = ring[((start + i) % keepBytes).toInt()]
            ok = next.write(replay, 0, count)
        }
        if (!ok) { next.close(); return }
        delivered = received
        sinkStart = start
        sink = next
    }

    @Synchronized fun detach() = detachLocked()

    private fun detachLocked() {
        val open = sink ?: return
        sink = null
        open.close()
    }

    companion object {
        const val SAMPLE_RATE = 16_000
        const val BYTES_PER_SECOND = SAMPLE_RATE * 2
        const val BYTES_PER_MS = BYTES_PER_SECOND / 1000
    }
}
