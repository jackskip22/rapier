package app.rapier.sync

internal enum class UnfinishedKind { SIGN_IN, FORGET }
internal data class Unfinished(val service: String, val custody: String, val kind: UnfinishedKind, val folder: String? = null)
internal enum class RecoveryAction { FINISH_SIGN_IN, CANCEL_SIGN_IN, FORGET_AGAIN }
internal data class RecoveryRow(val item: Unfinished, val words: String, val actions: List<Pair<RecoveryAction, String>>)

internal object PlainRecovery {
    fun kind(phase: ProviderCustodyPhase, recoveryRequired: Boolean): UnfinishedKind? = when {
        phase == ProviderCustodyPhase.REVOKING -> UnfinishedKind.FORGET
        phase == ProviderCustodyPhase.ENROLLED && !recoveryRequired || phase == ProviderCustodyPhase.EMPTY && !recoveryRequired -> null
        else -> UnfinishedKind.SIGN_IN
    }
    fun driveKind(phase: String): UnfinishedKind? = when (phase) {
        "waiting", "issued" -> UnfinishedKind.SIGN_IN
        "revoking" -> UnfinishedKind.FORGET
        else -> null
    }
    fun cloudflareKind(phase: CloudflarePhase, revoking: Boolean, approved: Boolean): UnfinishedKind? = if (revoking) UnfinishedKind.FORGET else when (phase) {
        CloudflarePhase.EMPTY -> null
        CloudflarePhase.WAITING -> UnfinishedKind.SIGN_IN
        CloudflarePhase.ACTIVE -> if (approved) null else UnfinishedKind.SIGN_IN
        CloudflarePhase.RECOVERY -> if (approved) UnfinishedKind.FORGET else UnfinishedKind.SIGN_IN
    }
    fun workspaceKind(status: String, approved: Boolean): UnfinishedKind? = when (status) {
        "unavailable", "unselected", "paused", "syncing" -> null
        "signed-in" -> if (approved) null else UnfinishedKind.SIGN_IN
        "selected", "authorizing" -> UnfinishedKind.SIGN_IN
        "revoking", "revocation-pending" -> UnfinishedKind.FORGET
        "refused" -> if (approved) UnfinishedKind.FORGET else UnfinishedKind.SIGN_IN
        else -> null
    }
    fun rows(items: List<Unfinished>, live: Set<String> = emptySet()): List<RecoveryRow> = items.filter { it.custody !in live }.map { item ->
        val label = PlainPlaces.label(item.service)
        when (item.kind) {
            UnfinishedKind.SIGN_IN -> RecoveryRow(item, "$label sign-in did not finish.",
                listOf(RecoveryAction.FINISH_SIGN_IN to "Finish sign-in", RecoveryAction.CANCEL_SIGN_IN to "Cancel sign-in"))
            UnfinishedKind.FORGET -> RecoveryRow(item, "Forgetting ${item.folder ?: "the folder"} on $label did not finish. Nothing syncs there." +
                if (item.service == "onedrive") " Remove Rapier Sync from your Microsoft account's apps." else if (item.service == "icloud") " Manage your Apple Account at account.apple.com." else "",
                listOf(RecoveryAction.FORGET_AGAIN to "Forget again"))
        }
    }
}
