package app.rapier

import java.util.concurrent.atomic.AtomicInteger

internal object AndroidBackupGate {
    private val outgoing = AtomicInteger(0)

    fun enter() { outgoing.incrementAndGet() }
    fun leave() { outgoing.updateAndGet { if (it > 0) it - 1 else 0 } }
    fun outgoing(): Boolean = outgoing.get() > 0
}
