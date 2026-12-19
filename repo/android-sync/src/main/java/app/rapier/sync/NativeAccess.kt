package app.rapier.sync

import java.io.File
import java.net.URI

class NativeAccess(private val base: File, box: SecretBox? = null,
    slot: ((String) -> CredentialSlot)? = null, private val exchange: () -> Exchange = { SocketExchange() },
    qualified: Boolean = BuildConfig.WORKSPACE_QUALIFIED, durability: FileDurability = androidFileDurability) {
    companion object {
        private const val SLOT = "workspace-access"
        const val PLACE = "workspace"
    }
    private val account = AccessAccount((slot ?: (box ?: SecretBox(File(base, "providers"), durability))::slot)(SLOT), exchange(), AccessProtocol.REDIRECT, qualified)
    private val destinations = PlainDestinations(File(base, "plain"), durability)
    fun status() = account.status()
    fun selectWorkspace(origin: String) {
        if (destinations.approved().any { it.service == AccessProtocol.SERVICE }) throw Refusal("CREDENTIAL", "Sign out of the selected workspace before changing it.")
        account.resume(); account.selectWorkspace(origin)
    }
    fun signIn(): URI { account.resume(); return account.signIn() }
    fun finishSignIn(callback: String) = account.finishSignIn(callback)
    fun pause() = account.pause()
    fun resume() = account.resume()
    fun approve(notPrivateAcknowledged: Boolean): String {
        val admitted = account.admission()
        val resource = account.selectedResource()
        val store = AccessPlainStore(resource, account, exchange())
        if (!notPrivateAcknowledged) throw Refusal("CONSENT", "Confirm this folder before choosing it.")
        val prior = destinations.approved().firstOrNull { it.service == AccessProtocol.SERVICE && it.account == PLACE && it.folder == "notes" }
        val marker = store.withAdmission(admitted) {
            val selected = PlainMarkers.bind(store, prior?.marker)
            store.connect(); selected
        }
        return account.publishSelection(resource, admitted) {
            destinations.approve(AccessProtocol.SERVICE, PLACE, "notes", true, true, marker)
        }
    }
    fun signOut(): CredentialForget {
        account.pause()
        val approved = destinations.approved().filter { it.service == AccessProtocol.SERVICE }
        val result = account.signOut()
        if (result.localRemoved) for (place in approved) destinations.forget(place.id)
        return result
    }
    internal fun selectedAddressOrNull(): String? = try { account.selectedResource() } catch (_: Exception) { null }
    internal fun unfinished(): List<Unfinished> {
        val approved = destinations.approved().any { it.service == AccessProtocol.SERVICE }
        val kind = PlainRecovery.workspaceKind(status(), approved) ?: return emptyList()
        return listOf(Unfinished(AccessProtocol.SERVICE, PLACE, kind, if (approved) "notes" else null))
    }
    internal fun open(place: PlainDestination): PlainStore {
        if (place.service != AccessProtocol.SERVICE || place.account != PLACE || place.folder != "notes") throw Refusal("AUTHORITY", "This is not the approved workspace folder.")
        return AccessPlainStore(account.selectedResource(), account, exchange())
    }
}

class WorkspaceCallbackActivity : OAuthCallbackActivity() {
    override val provider = AccessProtocol.SERVICE
    override val registered: URI? get() = if (BuildConfig.WORKSPACE_QUALIFIED) AccessProtocol.REDIRECT else null
}
