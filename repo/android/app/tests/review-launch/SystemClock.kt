package android.os

internal object SystemClock {
    var elapsed = 1_000L
    fun elapsedRealtime(): Long = elapsed
}
