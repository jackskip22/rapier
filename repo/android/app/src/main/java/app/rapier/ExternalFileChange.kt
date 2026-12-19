package app.rapier

internal enum class ExternalChange {
    UNCHANGED,
    CHANGED,
    MISSING,
    UNREAD,
}

internal object ExternalFileChange {
    fun classify(
        selfWrite: Boolean,
        present: Boolean,
        readable: Boolean,
        expectedGeneration: String,
        observedGeneration: String,
        bound: Boolean = true,
    ): ExternalChange {
        if (selfWrite) return ExternalChange.UNCHANGED
        if (!bound) return ExternalChange.UNCHANGED
        if (!present) return ExternalChange.MISSING
        if (!readable) return ExternalChange.UNREAD
        if (expectedGeneration.isBlank() || observedGeneration.isBlank()) return ExternalChange.UNREAD
        return if (expectedGeneration == observedGeneration) ExternalChange.UNCHANGED else ExternalChange.CHANGED
    }
}
