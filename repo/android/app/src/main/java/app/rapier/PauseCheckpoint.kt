// SPDX-License-Identifier: AGPL-3.0-only
package app.rapier

internal class PauseCheckpoint(
    private val schedule: (Runnable, Long) -> Unit,
    private val unschedule: (Runnable) -> Unit,
) {
    private var sequence = 0L
    private var waiting = 0L
    private var pending: Runnable? = null

    val awaiting: Long get() = waiting

    fun request(pageUp: Boolean, post: (Long) -> Unit, pauseWebView: () -> Unit): Long {
        finishPending()
        if (!pageUp) { pauseWebView(); return 0L }
        val number = ++sequence
        waiting = number
        val pause = Runnable { if (waiting == number) { waiting = 0L; pending = null; pauseWebView() } }
        pending = pause
        schedule(pause, FALLBACK_MS)
        post(number)
        return number
    }

    fun completed(number: Long): Boolean {
        if (number <= 0L || number != waiting) return false
        finishPending()
        return true
    }

    fun resumed(): Boolean {
        val pause = pending ?: return false
        unschedule(pause)
        pending = null
        waiting = 0L
        return true
    }

    private fun finishPending() {
        val pause = pending ?: return
        unschedule(pause)
        pause.run()
    }

    companion object { const val FALLBACK_MS = 750L }
}
