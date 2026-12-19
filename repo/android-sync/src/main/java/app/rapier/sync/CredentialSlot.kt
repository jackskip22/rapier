package app.rapier.sync

interface CredentialSlot {
    val monitor: Any
    fun read(): ByteArray?
    fun write(bytes: ByteArray)
    fun remove()
}

internal object CredentialAdmission {
    private val current = ThreadLocal<(() -> Unit)?>()
    fun check() { current.get()?.invoke() }
    fun <T> withAdmission(admission: () -> Unit, action: () -> T): T {
        val previous = current.get()
        val check = { previous?.invoke(); admission() }
        check(); current.set(check)
        return try { action() } finally { if (previous == null) current.remove() else current.set(previous) }
    }
}

data class CredentialForget(val revoked: Boolean, val pendingTokens: Int, val providerActionRequired: Boolean, val localRemoved: Boolean)

fun forgetUnreadable(slot: CredentialSlot): CredentialForget {
    slot.remove()
    val left = try { slot.read() } catch (error: Refusal) { if (error.code == "CREDENTIAL") ByteArray(1) else throw error }
    if (left != null) { left.fill(0); throw Refusal("STORAGE", "The device did not confirm credential removal.") }
    return CredentialForget(false, 0, true, true)
}
