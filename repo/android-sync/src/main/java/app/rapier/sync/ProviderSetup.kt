package app.rapier.sync

import java.net.URI
import java.security.MessageDigest
import java.util.IdentityHashMap
import org.json.JSONObject

enum class ProviderSetupAction { BEGIN, WAIT_FOR_CALLBACK, APPROVE_DESTINATION, FORGET }
enum class ProviderCustodyPhase { EMPTY, WAITING, STALE, ISSUING, ENROLLING, ENROLLED, REVOKING, RECOVERY }
data class ProviderCustodyStatus(val custody: String, val phase: ProviderCustodyPhase, val accountId: String? = null,
    val folderId: String? = null)
data class ProviderSetupStatus(val custody: ProviderCustodyStatus, val pendingCustody: String?, val recoveryRequired: Boolean,
    val approvedDestinationId: String?, val actions: Set<ProviderSetupAction>)
typealias DropboxSetupAction = ProviderSetupAction
typealias DropboxCustodyPhase = ProviderCustodyPhase
typealias DropboxCustodyStatus = ProviderCustodyStatus
typealias DropboxSetupStatus = ProviderSetupStatus

class DropboxSetup internal constructor(routeSlot: CredentialSlot, accounts: (String) -> DropboxAccount,
    destinations: DestinationStore, resolveFolder: (String, () -> String) -> String) :
    ProviderSetup<DropboxDestination>(OAuthServices.DROPBOX, routeSlot, accounts, destinations, resolveFolder)

open class ProviderSetup<D : OAuthDestination> internal constructor(val service: OAuthService<D>, private val routeSlot: CredentialSlot,
    private val accounts: (String) -> ProviderAccount<D>, private val destinations: DestinationStore, private val resolveFolder: (String, () -> String) -> String) {
    companion object {
        private val stopped = IdentityHashMap<Any, Stop>()
    }
    private enum class StopKind { ROUTE_WRITE, APPROVAL, ROUTE_REMOVAL }
    private class Stop(val custody: String, val kind: StopKind)
    private class Route(val custody: String, val state: String? = null, val startedAtMillis: Long? = null)
    private fun fenced() = synchronized(stopped) { stopped.containsKey(routeSlot.monitor) }
    private fun stoppedHere() = synchronized(stopped) { stopped[routeSlot.monitor] }
    private fun stoppedCustody() = stoppedHere()?.custody
    private fun stop(custody: String, kind: StopKind) { synchronized(stopped) { stopped[routeSlot.monitor] = Stop(custody, kind) } }
    private fun clearFence() { synchronized(stopped) { stopped.remove(routeSlot.monitor) } }
    private fun admit() { if (fenced()) throw Refusal("OAUTH_CUSTODY", "The saved ${service.label} route needs confirmed cleanup before setup can continue.") }
    private fun approvals(): List<D> = destinations.current().filterIsInstance(service.type)
    private fun account(custody: String): ProviderAccount<D> {
        if (!SyncPolicy.opaqueId.matches(custody)) throw Refusal("AUTHORITY", "A public identifier is required.")
        return accounts(custody).also { it.requireSetupOwner(custody, routeSlot.monitor) }
    }

    fun begin(custody: String, registration: ProviderRegistration, consent: Boolean): URI = synchronized(routeSlot.monitor) {
        admit()
        val owner = account(custody)
        owner.checkBegin(consent)
        if (read() != null) throw Refusal("OAUTH_CUSTODY", "Finish or forget the outstanding ${service.label} setup before another sign-in.")
        write(Route(custody))
        val uri = owner.begin(registration, consent)
        val pending = owner.pendingReference()
        write(Route(custody, pending.state, pending.startedAtMillis))
        uri
    }

    fun complete(callback: URI, expectedCustody: String? = null): String = synchronized(routeSlot.monitor) {
        admit()
        val route = read() ?: throw Refusal("OAUTH_STATE", "No ${service.label} callback route is waiting here.")
        if (expectedCustody != null && route.custody != expectedCustody) throw Refusal("AUTHORITY", "")
        val state = route.state ?: throw Refusal("OAUTH_STATE", "${service.label} setup was interrupted before browser sign-in; forget it before retrying.")
        account(route.custody).completePending(callback, state, route.startedAtMillis!!)
        approveDestination(route.custody)
    }

    fun approveDestination(custody: String): String = synchronized(routeSlot.monitor) {
        val route = read()
        if (fenced()) {
            val state = account(custody).status()
            val stopped = stoppedHere()!!
            if (stopped.custody != custody || state.phase != ProviderCustodyPhase.ENROLLED ||
                stopped.kind == StopKind.ROUTE_WRITE || route != null && (route.custody != custody || route.state == null)) admit()
            if (stopped.kind == StopKind.ROUTE_REMOVAL) {
                val approved = approvals().singleOrNull {
                    it.custody == custody && it.account == state.accountId && it.folderId == state.folderId
                } ?: throw Refusal("STORAGE", "${service.label} destination approval was not confirmed.")
                remove(route ?: Route(custody))
                return@synchronized approved.id
            }
        }
        if (route != null && (route.custody != custody || route.state == null)) throw Refusal("OAUTH_CUSTODY", "Resolve the outstanding ${service.label} setup before approving another destination.")
        val destination = account(custody).enroll(resolveFolder)
        val id = try {
            val id = destinations.approve { destination.withId(it) }
            val saved = approvals().singleOrNull { it.custody == custody }
            if (saved != destination.withId(id)) throw Refusal("STORAGE", "${service.label} destination approval was not confirmed.")
            id
        } catch (error: Exception) { stop(custody, StopKind.APPROVAL); throw error }
        if (route != null) remove(route) else if (stoppedCustody() == custody) clearFence()
        id
    }

    fun forget(custody: String): CredentialForget = synchronized(routeSlot.monitor) {
        val owner = account(custody)
        var damaged = false
        val route = try { read() } catch (_: Refusal) { damaged = true; null }
        val ids = approvals().filter { it.custody == custody }.map { it.id }
        val outcome = owner.forget()
        ids.forEach { destinations.forget(it) }
        if (approvals().any { it.custody == custody }) throw Refusal("STORAGE", "${service.label} destination removal was not confirmed.")
        for (id in ids) {
            try { destinations.resolve(id); throw Refusal("STORAGE", "${service.label} destination removal was not confirmed.") }
            catch (error: Refusal) { if (error.code != "NOT_CONFIGURED") throw error }
        }
        val done = outcome.localRemoved && (outcome.revoked || !service.revocable)
        if (done && route?.custody == custody) remove(route)
        if (route == null && done && (stoppedCustody() == custody || damaged && stoppedCustody() == null)) remove(Route(custody))
        outcome
    }

    fun routeCustody(): String? = synchronized(routeSlot.monitor) { try { read()?.custody } catch (_: Refusal) { null } }
    fun status(custody: String): ProviderSetupStatus = synchronized(routeSlot.monitor) {
        val state = account(custody).status()
        fun recovery(pendingCustody: String?) = ProviderSetupStatus(state, pendingCustody, true, null, setOf(ProviderSetupAction.FORGET))
        val route = try { read() } catch (_: Exception) { return@synchronized recovery(null) }
        if (fenced()) {
            val approved = try { approvals().singleOrNull {
                state.phase == ProviderCustodyPhase.ENROLLED && it.custody == custody && it.account == state.accountId && it.folderId == state.folderId
            } } catch (_: Exception) { null }
            val stopped = stoppedHere()!!
            val retryCleanup = stopped.custody == custody && state.phase == ProviderCustodyPhase.ENROLLED &&
                (stopped.kind == StopKind.APPROVAL || stopped.kind == StopKind.ROUTE_REMOVAL && approved != null) &&
                (route == null || route.custody == custody && route.state != null)
            return@synchronized ProviderSetupStatus(state, route?.custody ?: stoppedCustody(), true, null,
                setOf(ProviderSetupAction.FORGET) + if (retryCleanup) setOf(ProviderSetupAction.APPROVE_DESTINATION) else emptySet())
        }
        if (state.phase == ProviderCustodyPhase.RECOVERY) return@synchronized recovery(route?.custody)
        if (route?.custody == custody && route.state == null) return@synchronized recovery(custody)
        var actions = when (state.phase) {
            ProviderCustodyPhase.EMPTY -> setOf(ProviderSetupAction.BEGIN)
            ProviderCustodyPhase.WAITING -> setOf(ProviderSetupAction.WAIT_FOR_CALLBACK, ProviderSetupAction.FORGET)
            ProviderCustodyPhase.ENROLLING, ProviderCustodyPhase.ENROLLED -> setOf(ProviderSetupAction.APPROVE_DESTINATION, ProviderSetupAction.FORGET)
            else -> setOf(ProviderSetupAction.FORGET)
        }
        if (route != null && route.custody != custody) actions = actions - ProviderSetupAction.BEGIN - ProviderSetupAction.APPROVE_DESTINATION
        if (state.phase == ProviderCustodyPhase.WAITING) {
            val matches = route?.custody == custody && route.state != null && try {
                account(custody).matchesPending(route.state, route.startedAtMillis!!)
            } catch (_: Exception) { false }
            if (!matches) return@synchronized recovery(route?.custody)
        }
        if (route?.custody == custody && state.phase == ProviderCustodyPhase.EMPTY) return@synchronized recovery(custody)
        val approved = try {
            approvals().singleOrNull {
                state.phase == ProviderCustodyPhase.ENROLLED && it.custody == custody && it.account == state.accountId && it.folderId == state.folderId
            }?.id
        } catch (_: Exception) { return@synchronized recovery(route?.custody) }
        if (approved != null && route?.custody != custody) actions = actions - ProviderSetupAction.APPROVE_DESTINATION
        ProviderSetupStatus(state, route?.custody, state.phase in setOf(ProviderCustodyPhase.STALE, ProviderCustodyPhase.ISSUING, ProviderCustodyPhase.REVOKING), approved, actions)
    }

    private fun read(): Route? {
        val bytes = routeSlot.read() ?: return null
        try {
            if (bytes.size > 2048) error("size")
            val body = JSONObject(String(bytes, Charsets.UTF_8))
            if (body.keys().asSequence().toSet() != setOf("schema", "provider", "custody", "state", "started") || body.getInt("schema") != 1 || body.getString("provider") != service.id) error("schema")
            val custody = body.getString("custody")
            val state = if (body.isNull("state")) null else body.getString("state")
            val started = if (body.isNull("started")) null else body.getLong("started")
            if (!SyncPolicy.opaqueId.matches(custody) || (state == null) != (started == null) || state != null && !Regex("[A-Za-z0-9_-]{43}").matches(state)) error("route")
            return Route(custody, state, started)
        } catch (_: Exception) { throw Refusal("CREDENTIAL", "The saved ${service.label} route could not be read; it was kept for recovery.") }
        finally { bytes.fill(0) }
    }
    private fun write(route: Route) {
        val bytes = JSONObject().put("schema", 1).put("provider", service.id).put("custody", route.custody)
            .put("state", route.state ?: JSONObject.NULL).put("started", route.startedAtMillis ?: JSONObject.NULL).toString().toByteArray(Charsets.UTF_8)
        try {
            routeSlot.write(bytes)
            val saved = routeSlot.read()
            try { if (saved == null || !MessageDigest.isEqual(bytes, saved)) throw Refusal("STORAGE", "${service.label} callback routing was not committed.") }
            finally { saved?.fill(0) }
        } catch (error: Exception) { stop(route.custody, StopKind.ROUTE_WRITE); throw error }
        finally { bytes.fill(0) }
    }
    private fun remove(route: Route) {
        try {
            routeSlot.remove()
            val saved = routeSlot.read()
            try { if (saved != null) throw Refusal("STORAGE", "${service.label} callback route removal was not confirmed.") }
            finally { saved?.fill(0) }
            clearFence()
        } catch (error: Exception) { stop(route.custody, StopKind.ROUTE_REMOVAL); throw error }
    }
}
