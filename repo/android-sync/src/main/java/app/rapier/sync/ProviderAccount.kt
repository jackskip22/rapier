package app.rapier.sync

import java.net.URI
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.IdentityHashMap
import org.json.JSONArray
import org.json.JSONObject

class DropboxRegistration(clientId: String, redirect: URI, val appFolder: Boolean) : ProviderRegistration(OAuthServices.DROPBOX, clientId, redirect) {
    companion object {
        val SCOPES: List<String> get() = OAuthServices.DROPBOX.scopes
    }
    init {
        if (!appFolder) throw Refusal("NOT_CONFIGURED", "Use the exact public Dropbox App Folder registration and verified callback.")
    }
    override fun json(): JSONObject = super.json().put("appFolder", appFolder)
}

class DropboxAccount(custody: String, slot: CredentialSlot, http: DropboxOAuth, clock: () -> Long = System::currentTimeMillis) :
    ProviderAccount<DropboxDestination>(OAuthServices.DROPBOX, custody, slot, http, clock)

open class ProviderAccount<D : OAuthDestination>(val service: OAuthService<D>, private val custody: String, private val slot: CredentialSlot,
    private val http: ProviderOAuth, private val clock: () -> Long = System::currentTimeMillis) {
    companion object {
        private val stopped = IdentityHashMap<Any, MutableSet<String>>()
    }
    init {
        if (!SyncPolicy.opaqueId.matches(custody)) throw Refusal("AUTHORITY", "A public identifier is required.")
    }
    private val fence = service.id + "/" + custody
    private fun fenced(): Boolean = synchronized(stopped) { stopped[slot.monitor]?.contains(fence) == true }
    private fun stopAdmission() { synchronized(stopped) { stopped.getOrPut(slot.monitor) { mutableSetOf() }.add(fence) } }
    private fun clearFence() { synchronized(stopped) {
        stopped[slot.monitor]?.let { custodys -> custodys.remove(fence); if (custodys.isEmpty()) stopped.remove(slot.monitor) }
    } }
    private fun admit() {
        if (fenced()) throw Refusal("OAUTH_CUSTODY", "${service.label} custody needs confirmed cleanup before transfer.")
    }
    private class Grant(val refresh: String?, var access: String?, var expires: Long?, var uncertain: Boolean = false)
    private class Record(val custody: String, val registration: ProviderRegistration,
        var pending: PkceSession.Record? = null, var phase: String = "waiting", var uncertain: Boolean = false,
        var account: String? = null, var folder: String? = null, val grants: MutableList<Grant> = mutableListOf())

    internal fun requireSetupOwner(publicCustody: String, monitor: Any) {
        if (publicCustody != custody || monitor !== slot.monitor) throw Refusal("AUTHORITY", "${service.label} setup owners must share their custody monitor.")
    }

    internal fun checkBegin(consent: Boolean) = synchronized(slot.monitor) {
        admit()
        if (!consent) throw Refusal("CONSENT", "Approve the ${service.label} grant before opening sign-in.")
        val existing = try { read() } catch (error: Refusal) {
            if (error.code == "CREDENTIAL") throw Refusal("CREDENTIAL", "This saved ${service.label} sign-in cannot be read. Forget it, then sign in again.")
            throw error
        }
        if (existing != null) throw Refusal("OAUTH_CUSTODY", "Finish or forget this saved sign-in before replacing it.")
    }

    internal class PendingReference(val state: String, val startedAtMillis: Long)
    internal fun pendingReference(): PendingReference = synchronized(slot.monitor) {
        val record = requireRecord()
        if (record.phase != "waiting") throw Refusal("OAUTH_STATE", "This sign-in was consumed or needs recovery.")
        val session = PkceSession.restore(record.pending ?: throw Refusal("OAUTH_STATE", "No sign-in is waiting here."), clock())
        if (session.consumed) throw Refusal("OAUTH_STATE", "This sign-in was already used.")
        PendingReference(session.state, session.startedAtMillis)
    }
    internal fun matchesPending(state: String, startedAtMillis: Long): Boolean = synchronized(slot.monitor) {
        val pending = pendingReference()
        pending.startedAtMillis == startedAtMillis && MessageDigest.isEqual(pending.state.toByteArray(Charsets.US_ASCII), state.toByteArray(Charsets.US_ASCII))
    }
    internal fun completePending(callback: URI, state: String, startedAtMillis: Long) = synchronized(slot.monitor) {
        if (!matchesPending(state, startedAtMillis)) throw Refusal("OAUTH_STATE", "The saved route belongs to another sign-in.")
        complete(callback)
    }

    fun status(): ProviderCustodyStatus = synchronized(slot.monitor) {
        fun recovery() = ProviderCustodyStatus(custody, ProviderCustodyPhase.RECOVERY)
        if (fenced()) return@synchronized recovery()
        val record = try { read() } catch (_: Exception) { return@synchronized recovery() }
            ?: return@synchronized ProviderCustodyStatus(custody, ProviderCustodyPhase.EMPTY)
        if (record.account != null && !service.accountPattern.matches(record.account!!)) return@synchronized recovery()
        val phase = when (record.phase) {
            "waiting" -> try { pendingReference(); ProviderCustodyPhase.WAITING } catch (_: Exception) { ProviderCustodyPhase.STALE }
            "issuing" -> ProviderCustodyPhase.ISSUING
            "revoking" -> ProviderCustodyPhase.REVOKING
            "enrolling", "active" -> try {
                active(record)
                if (record.grants.isEmpty() || record.grants.last().refresh == null || record.pending != null) return@synchronized recovery()
                if (record.phase == "active") { destination(record); ProviderCustodyPhase.ENROLLED } else ProviderCustodyPhase.ENROLLING
            } catch (_: Exception) { return@synchronized recovery() }
            else -> return@synchronized recovery()
        }
        ProviderCustodyStatus(custody, phase, record.account, record.folder)
    }

    fun begin(registration: ProviderRegistration, consent: Boolean): URI = synchronized(slot.monitor) {
        checkBegin(consent)
        if (registration.service !== service) throw Refusal("NOT_CONFIGURED", "This registration belongs to another storage service.")
        val session = PkceSession.begin(registration.clientId, registration.redirect, service.scopes, clock())
        write(Record(custody, registration, pending = session.snapshot()))
        session.authorizeUri(URI(service.authorizeEndpoint), service.authorizeParameters)
    }

    fun complete(callback: URI): Unit = synchronized(slot.monitor) {
        val record = requireRecord()
        if (record.phase != "waiting") throw Refusal("OAUTH_STATE", "This sign-in was consumed or needs recovery.")
        val session = PkceSession.restore(record.pending ?: throw Refusal("OAUTH_STATE", "No sign-in is waiting here."), clock())
        val code = try { session.consume(callback, clock()) } catch (error: Refusal) {
            if (session.consumed) { record.pending = null; record.phase = "revoking"; write(record) }
            throw error
        }
        record.pending = session.snapshot(); record.phase = "issuing"; record.uncertain = true
        write(record)
        receive(record, http.token(session.tokenForm(code)), null, initial = true)
    }

    internal fun enroll(resolveFolder: (String, () -> String) -> String): D = synchronized(slot.monitor) {
        val record = requireRecord()
        active(record)
        if (record.folder == null) {
            val folder = resolveFolder(record.custody) { access(record) }
            service.place("0".repeat(32), record.account!!, folder, record.custody)
            record.folder = folder; record.phase = "active"; write(record)
        }
        destination(record)
    }

    fun bearer(destination: D): String = synchronized(slot.monitor) {
        CredentialAdmission.check()
        val record = requireRecord()
        if (record.phase != "active") throw Refusal("OAUTH_CUSTODY", "The ${service.label} destination is not enrolled.")
        if (record.account != destination.account || record.folder != destination.folderId || record.custody != destination.custody) {
            throw Refusal("AUTHORITY", "The ${service.label} grant belongs to another destination.")
        }
        active(record); access(record)
    }

    fun forget(): CredentialForget = synchronized(slot.monitor) {
        val record = try { read() } catch (error: Exception) {
            if (error is Refusal && error.code == "CREDENTIAL") return@synchronized forgetUnreadable(slot).also { clearFence() }
            stopAdmission(); throw error
        }
        if (record == null) return@synchronized if (fenced()) CredentialForget(false, 0, true, false)
            else CredentialForget(true, 0, false, true)
        stopAdmission()
        record.phase = "revoking"; record.pending = null; write(record)
        drain(record)
    }

    private fun access(record: Record): String {
        active(record)
        val grant = record.grants.lastOrNull() ?: throw Refusal("AUTH", "Reconnect ${service.label} in Rapier Sync.")
        if (grant.access != null && grant.expires != null && clock() < grant.expires!!) return grant.access!!
        val refresh = grant.refresh ?: throw Refusal("AUTH", "The ${service.label} grant has no refresh credential.")
        CredentialAdmission.check()
        record.phase = "issuing"; grant.uncertain = true; write(record)
        receive(record, http.token(refreshForm(record, refresh)), grant, initial = false)
        return record.grants.last().access!!
    }

    private fun receive(record: Record, bytes: ByteArray, previous: Grant?, initial: Boolean) {
        val body = parse(bytes)
        val access = token(body.opt("access_token")); val suppliedRefresh = token(body.opt("refresh_token"))
        val refresh = suppliedRefresh ?: if (!body.has("refresh_token")) previous?.refresh else null
        val seconds = body.opt("expires_in")?.let { if (it is String || it is Number) it.toString().toLongOrNull() else null }
        val now = clock()
        val expiry = if (seconds != null && seconds > 0 && now >= 0 && seconds <= (Long.MAX_VALUE - now) / 1000) now + seconds * 1000 else null
        val scopes = (body.opt("scope") as? String)?.split(' ')?.filter { it.isNotEmpty() }
        val scopeValid = if (!initial && !body.has("scope")) true else !scopes.isNullOrEmpty() && service.granted(scopes)
        val account = service.identity(body, record.registration.clientId)
        val identityValid = if (initial) account != null && service.accountPattern.matches(account)
            else !service.names(body) || account == record.account
        val valid = access != null && refresh != null && expiry != null && scopeValid && identityValid &&
            body.opt("token_type") is String && body.optString("token_type").equals("bearer", true) &&
            (!body.has("refresh_token") || suppliedRefresh != null)
        if (access != null || refresh != null) {
            val same = if (valid) record.grants.firstOrNull { it.refresh == refresh } else null
            if (same != null) { if (access != null) { same.access = access; same.expires = expiry }; record.grants.remove(same); record.grants.add(same) }
            else record.grants.add(Grant(if (identityValid || initial) refresh else suppliedRefresh, access, expiry))
        }
        if (valid) previous?.uncertain = false
        if (initial && identityValid) record.account = account
        record.pending = null
        record.uncertain = !valid && (!identityValid || access == null || body.has("refresh_token") && suppliedRefresh == null)
        record.phase = if (valid) { if (record.folder == null) "enrolling" else "active" } else "revoking"
        commitIssued(record, access)
        if (!valid) {
            drain(record)
            throw Refusal(if (!scopeValid) "OAUTH_SCOPE" else "OAUTH_RESPONSE", "${service.label} did not grant the registered credential contract; removal may still be pending.")
        }
    }

    private fun commitIssued(record: Record, access: String?) {
        try { write(record) } catch (_: Exception) {
            record.phase = "revoking"; record.uncertain = true
            try { write(record) } catch (_: Exception) { }
            if (access != null) try { http.revoke(access) } catch (_: Exception) { }
            try { write(record) } catch (_: Exception) { }
            throw Refusal("STORAGE", "Credential custody was not confirmed; provider removal may still be pending.")
        }
    }

    private fun drain(record: Record): CredentialForget {
        if (!service.revocable) {
            slot.remove()
            if (slot.read() != null) throw Refusal("STORAGE", "The device did not confirm credential removal.")
            clearFence()
            return CredentialForget(false, 0, true, true)
        }
        for (grant in record.grants.toList().asReversed()) {
            var target = grant
            var access = grant.access
            if (access == null || grant.expires?.let { clock() >= it } == true) {
                val refresh = grant.refresh
                if (refresh == null) {
                    if (!record.uncertain && !grant.uncertain && grant.expires?.let { clock() >= it } == true) { record.grants.remove(grant); write(record) }
                    continue
                }
                val priorUncertain = grant.uncertain
                grant.uncertain = true; write(record)
                val body = try { parse(http.token(refreshForm(record, refresh))) } catch (error: Refusal) {
                    if (error.code == "OAUTH_REVOKED" && !record.uncertain && !priorUncertain && grant.expires?.let { clock() >= it } == true) {
                        record.grants.remove(grant); write(record)
                    }
                    continue
                }
                access = token(body.opt("access_token"))
                val rotated = token(body.opt("refresh_token"))
                val valid = access != null && body.opt("token_type") is String && body.optString("token_type").equals("bearer", true) &&
                    (!body.has("refresh_token") || rotated != null) && (!service.names(body) || service.identity(body, record.registration.clientId) == record.account)
                if (!valid) {
                    val issued = if (access != null || rotated != null) Grant(rotated, access, null) else null
                    if (issued != null) record.grants.add(issued)
                    record.uncertain = true; commitIssued(record, access)
                    if (access != null) {
                        try { http.revoke(access) } catch (_: Exception) { continue }
                        record.grants.remove(issued); write(record)
                    }
                    continue
                }
                if (rotated != null && rotated != refresh) {
                    target = Grant(rotated, access, null); record.grants.add(target)
                    grant.uncertain = priorUncertain
                } else {
                    grant.access = access; grant.expires = null
                }
                commitIssued(record, access)
            }
            try { http.revoke(access) } catch (_: Exception) { continue }
            record.grants.remove(target)
            write(record)
        }
        if (record.grants.isNotEmpty() || record.uncertain) {
            return CredentialForget(false, record.grants.sumOf { (if (it.refresh == null) 0 else 1) + (if (it.access == null) 0 else 1) },
                record.uncertain || record.grants.any { it.uncertain }, false)
        }
        slot.remove()
        if (slot.read() != null) throw Refusal("STORAGE", "The device did not confirm credential removal.")
        clearFence()
        return CredentialForget(true, 0, false, true)
    }

    private fun read(): Record? {
        val bytes = slot.read() ?: return null
        try {
            val body = JSONObject(String(bytes, Charsets.UTF_8))
            if (body.getInt("schema") != 1 || body.getString("provider") != service.id) error("schema")
            val registration = ProviderRegistration.read(service, body.getJSONObject("registration"))
            val record = Record(body.getString("custody"), registration)
            if (record.custody != custody) error("custody")
            record.phase = body.getString("phase")
            if (record.phase !in setOf("waiting", "issuing", "enrolling", "active", "revoking")) error("phase")
            record.uncertain = body.getBoolean("uncertain")
            record.account = if (body.isNull("account")) null else body.getString("account")
            record.folder = if (body.isNull("folder")) null else body.getString("folder")
            if (record.folder != null) destination(record)
            val grants = body.getJSONArray("grants")
            for (index in 0 until grants.length()) {
                val grant = grants.getJSONObject(index)
                record.grants.add(Grant(if (grant.isNull("refresh")) null else token(grant.getString("refresh")) ?: error("refresh"),
                    if (grant.isNull("access")) null else token(grant.getString("access")) ?: error("access"),
                    if (grant.isNull("expires")) null else grant.getLong("expires"), grant.getBoolean("uncertain")))
            }
            if (!body.isNull("pending")) {
                val p = body.getJSONObject("pending")
                record.pending = PkceSession.Record(registration.clientId, registration.redirect.toString(), service.scopes,
                    p.getString("verifier"), p.getString("state"), p.getLong("started"), p.getBoolean("consumed"), if (p.isNull("code")) null else p.getString("code"))
            }
            return record
        } catch (_: Exception) { throw Refusal("CREDENTIAL", "Saved ${service.label} custody could not be read; it was kept for recovery.") }
        finally { bytes.fill(0) }
    }

    private fun write(record: Record) {
        val r = record.registration
        val body = JSONObject().put("schema", 1).put("provider", service.id).put("custody", record.custody)
            .put("registration", r.json())
            .put("phase", record.phase).put("uncertain", record.uncertain).put("account", record.account ?: JSONObject.NULL).put("folder", record.folder ?: JSONObject.NULL)
            .put("grants", JSONArray(record.grants.map { JSONObject().put("refresh", it.refresh ?: JSONObject.NULL)
                .put("access", it.access ?: JSONObject.NULL).put("expires", it.expires ?: JSONObject.NULL).put("uncertain", it.uncertain) }))
            .put("pending", record.pending?.let { JSONObject().put("verifier", it.verifier).put("state", it.state).put("started", it.startedAtMillis)
                .put("consumed", it.consumed).put("code", it.acceptedCode ?: JSONObject.NULL) } ?: JSONObject.NULL)
        val bytes = body.toString().toByteArray(Charsets.UTF_8)
        try {
            if (bytes.size > 65536) throw Refusal("SIZE", "${service.label} custody exceeds its private storage budget; remove the grant before reconnecting.")
            slot.write(bytes)
            val saved = slot.read()
            try { if (saved == null || !MessageDigest.isEqual(bytes, saved)) throw Refusal("STORAGE", "Complete ${service.label} custody was not committed.") }
            finally { saved?.fill(0) }
        } catch (error: Exception) { stopAdmission(); throw error }
        finally { bytes.fill(0) }
    }
    private fun active(record: Record) {
        admit()
        if (record.phase !in setOf("enrolling", "active") || record.uncertain || record.grants.any { it.uncertain } || record.account == null) throw Refusal("OAUTH_CUSTODY", "${service.label} sign-in needs recovery or pending revocation before transferring.")
    }
    private fun destination(record: Record): D = service.place("0".repeat(32), record.account ?: throw Refusal("OAUTH_CUSTODY", "No ${service.label} account is committed."),
        record.folder ?: throw Refusal("OAUTH_CUSTODY", "No ${service.label} folder is enrolled."), record.custody)
    private fun requireRecord(): Record {
        admit()
        return read() ?: throw Refusal("AUTH", "No ${service.label} sign-in is saved.")
    }
    private fun parse(bytes: ByteArray): JSONObject = try { JSONObject(String(bytes, Charsets.UTF_8)) }
        catch (_: Exception) { throw Refusal("OAUTH_RESPONSE", "The credential response could not be read; issuance is unconfirmed.") }
        finally { bytes.fill(0) }
    private fun token(value: Any?): String? = (value as? String)?.takeIf { it.isNotEmpty() && it.length <= 32768 && it.all { c -> c in '!'..'~' } }
    private fun refreshForm(record: Record, refresh: String) = (listOf("grant_type" to "refresh_token", "client_id" to record.registration.clientId, "refresh_token" to refresh) + service.refreshFields)
        .joinToString("&") { (key, value) -> URLEncoder.encode(key, "UTF-8") + "=" + URLEncoder.encode(value, "UTF-8") }
}
