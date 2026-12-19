package app.rapier.sync

object DescriptorPolicy {
    fun upload(regular: Boolean, readOnly: Boolean, offset: Long, statSize: Long, count: Long) {
        SyncPolicy.byteCount(count)
        if (!regular || !readOnly || offset != 0L || statSize != count) {
            throw Refusal("DESCRIPTOR", "Use a complete read-only file, positioned at its beginning. Nothing was uploaded.")
        }
    }
}
