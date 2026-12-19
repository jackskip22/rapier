package app.rapier.sync

internal data class ProviderSetupView(val connect: ProviderSetupAction?, val forget: Boolean,
    val connected: Boolean, val cleanup: Boolean)

internal fun providerSetupView(status: ProviderSetupStatus, registrationAvailable: Boolean): ProviderSetupView {
    val cleanup = status.recoveryRequired || status.pendingCustody == status.custody.custody && status.approvedDestinationId != null
    return ProviderSetupView(
        when {
            ProviderSetupAction.APPROVE_DESTINATION in status.actions -> ProviderSetupAction.APPROVE_DESTINATION
            registrationAvailable && ProviderSetupAction.BEGIN in status.actions -> ProviderSetupAction.BEGIN
            else -> null
        },
        ProviderSetupAction.FORGET in status.actions,
        status.approvedDestinationId != null && !cleanup,
        cleanup,
    )
}
internal fun dropboxSetupView(status: ProviderSetupStatus, registrationAvailable: Boolean) = providerSetupView(status, registrationAvailable)
