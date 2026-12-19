package app.rapier.sync

import java.net.URI
import java.net.URLEncoder
import java.security.MessageDigest
import org.json.JSONArray
import org.json.JSONObject

class CloudflareRegistration(val clientId: String, val redirect: URI, scopes: List<String>) {
    val scopes = scopes.toList()
    init {
        PkceSession.begin(clientId, redirect, scopes, 0)
        if (redirect.scheme != "https" || scopes.toSet().size != scopes.size || scopes.any { !Regex("[A-Za-z0-9_.-]+").matches(it) }) {
            throw Refusal("NOT_CONFIGURED", "Use the exact scope IDs from the public Cloudflare registration.")
        }
    }
}

data class CloudflareScope(val requested: List<String>, val granted: List<String>, val reportedByProvider: Boolean,
    val accountWide: Boolean = true)

enum class CloudflarePhase { EMPTY, WAITING, ACTIVE, RECOVERY }
data class CloudflareStatus(val phase: CloudflarePhase, val account: String? = null, val bucket: String? = null)

fun forgetStaticProvider(provider: String, removeLocal: () -> Unit): CredentialForget {
    if (provider !in setOf("s3", "webdav")) throw Refusal("AUTHORITY", "This provider requires its own revocation owner.")
    removeLocal()
    return CredentialForget(false, 0, true, true)
}

class CloudflareAccount(private val slot: CredentialSlot, private val http: CloudflareTokenPost, private val clock: () -> Long = System::currentTimeMillis) {
    private class Access(val token: String, val expires: Long?)
    private class Record(val destination: R2Destination, val registration: CloudflareRegistration,
        var pending: PkceSession.Record? = null, var phase: String = "waiting", var uncertain: Boolean = false,
        var refresh: String? = null, var access: MutableList<Access> = mutableListOf(),
        var scopes: List<String> = emptyList(), var reported: Boolean = false)

    fun begin(registration: CloudflareRegistration, destination: R2Destination, accountWideConsent: Boolean): URI = synchronized(slot.monitor) {
        if (!accountWideConsent) throw Refusal("CONSENT", "Approve the account-wide provider grant before opening sign-in.")
        val existing = try { read() } catch (error: Refusal) {
            if (error.code == "CREDENTIAL") throw Refusal("CREDENTIAL", "This saved sign-in cannot be read. Forget it, then sign in again.")
            throw error
        }
        if (existing != null) throw Refusal("OAUTH_CUSTODY", "Finish or forget this existing sign-in before replacing it.")
        val session = PkceSession.begin(registration.clientId, registration.redirect, registration.scopes, clock())
        write(Record(destination, registration, pending = session.snapshot()))
        session.authorizeUri(URI(CloudflareOAuthHttp.AUTHORIZE_ENDPOINT))
    }

    fun complete(callback: URI): R2Destination = synchronized(slot.monitor) {
        val record = requireRecord()
        if (record.phase != "waiting") throw Refusal("OAUTH_STATE", "This sign-in was already consumed or needs recovery.")
        val pending = record.pending ?: throw Refusal("OAUTH_STATE", "No sign-in is waiting here.")
        val session = PkceSession.restore(pending, clock())
        val code = try { session.consume(callback, clock()) } catch (error: Refusal) {
            if (session.consumed) { record.pending = null; record.phase = "revoking"; write(record) }
            throw error
        }
        record.pending = session.snapshot(); record.phase = "issuing"; record.uncertain = true
        write(record)
        val response = http.post(CloudflareOAuthHttp.TOKEN_ENDPOINT, session.tokenForm(code))
        receive(record, response, initial = true)
        record.destination
    }

    fun status(): CloudflareStatus = synchronized(slot.monitor) {
        val record = try { read() } catch (_: Exception) { return@synchronized CloudflareStatus(CloudflarePhase.RECOVERY) }
            ?: return@synchronized CloudflareStatus(CloudflarePhase.EMPTY)
        val phase = when {
            record.phase == "active" && !record.uncertain -> CloudflarePhase.ACTIVE
            record.phase == "waiting" -> CloudflarePhase.WAITING
            else -> CloudflarePhase.RECOVERY
        }
        CloudflareStatus(phase, record.destination.account, record.destination.bucket)
    }

    internal fun isRevoking(): Boolean = synchronized(slot.monitor) {
        try { read()?.phase == "revoking" } catch (_: Exception) { false }
    }

    fun scope(): CloudflareScope = synchronized(slot.monitor) {
        val record = requireRecord()
        CloudflareScope(record.registration.scopes.toList(), record.scopes.toList(), record.reported)
    }

    fun approvedDestination(): R2Destination = synchronized(slot.monitor) {
        val record = requireRecord()
        if (record.phase != "active" || record.uncertain) throw Refusal("OAUTH_CUSTODY", "No committed provider grant is ready for approval.")
        record.destination
    }

    fun bearer(destination: R2Destination, rejectedToken: String? = null): String = synchronized(slot.monitor) {
        CredentialAdmission.check()
        val record = requireRecord()
        if (!samePlace(record.destination, destination)) throw Refusal("AUTHORITY", "The saved grant belongs to another destination.")
        if (record.phase != "active" || record.uncertain) throw Refusal("OAUTH_CUSTODY", "This sign-in needs recovery or pending revocation before it can transfer.")
        val latest = record.access.lastOrNull() ?: throw Refusal("AUTH", "Reconnect the selected account in Rapier Sync.")
        val now = clock()
        if ((latest.expires == null || now < latest.expires) && latest.token != rejectedToken) return@synchronized latest.token
        val refresh = record.refresh ?: throw Refusal("AUTH", "The saved grant has no refresh credential; reconnect the account.")
        CredentialAdmission.check()
        record.phase = "issuing"; record.uncertain = true
        write(record)
        val response = http.post(CloudflareOAuthHttp.TOKEN_ENDPOINT, form("grant_type" to "refresh_token", "client_id" to record.registration.clientId, "refresh_token" to refresh))
        receive(record, response, initial = false)
        record.access.last().token
    }

    fun forget(): CredentialForget = synchronized(slot.monitor) {
        val record = try { read() } catch (error: Refusal) {
            if (error.code != "CREDENTIAL") throw error
            return@synchronized forgetUnreadable(slot)
        } ?: return@synchronized CredentialForget(true, 0, false, true)
        record.phase = "revoking"; record.pending = null
        write(record)
        drain(record)
    }

    private fun receive(record: Record, bytes: ByteArray, initial: Boolean) {
        val body = try { JSONObject(String(bytes, Charsets.UTF_8)) }
            catch (_: Exception) { throw Refusal("OAUTH_RESPONSE", "The credential response could not be read; its outcome is unconfirmed.") }
            finally { bytes.fill(0) }
        val access = token(body.opt("access_token"))
        val refresh = token(body.opt("refresh_token"))
        val now = clock()
        val expiry = body.opt("expires_in")
        val seconds = when (expiry) {
            null, JSONObject.NULL -> null
            is Number -> expiry.toString().toLongOrNull()
            is String -> expiry.toLongOrNull()
            else -> null
        }
        val expiryValid = expiry == null || expiry == JSONObject.NULL || seconds != null && seconds > 0 && seconds <= (Long.MAX_VALUE - now) / 1000
        val expires = if (expiryValid && seconds != null) now + seconds * 1000 else null
        val suppliedScope = body.opt("scope")
        val scopes = if (suppliedScope == null || suppliedScope == JSONObject.NULL) {
            if (initial) record.registration.scopes else record.scopes
        } else (suppliedScope as? String)?.split(' ')?.filter { it.isNotEmpty() } ?: emptyList()
        val scopesValid = scopes.toSet() == record.registration.scopes.toSet() && scopes.toSet().size == scopes.size
        val valid = access != null && body.opt("token_type") is String && body.optString("token_type").equals("bearer", true) && expiryValid && scopesValid &&
            (!body.has("refresh_token") || refresh != null)
        record.access = record.access.filter { it.expires == null || it.expires > now }.toMutableList()
        access?.let { value -> record.access.removeAll { it.token == value }; record.access.add(Access(value, expires)) }
        if (refresh != null) record.refresh = refresh
        record.pending = null
        record.scopes = scopes.toList(); record.reported = suppliedScope is String
        record.uncertain = !valid && (access == null || body.has("refresh_token") && refresh == null)
        record.phase = if (valid) "active" else "revoking"
        try { write(record) } catch (_: Exception) {
            record.phase = "revoking"; record.uncertain = true
            try { write(record) } catch (_: Exception) {   }
            revokeKnown(record)
            try { write(record) } catch (_: Exception) {   }
            throw Refusal("STORAGE", "The device could not confirm credential custody; provider access may still remain.")
        }
        if (!valid) {
            drain(record)
            throw Refusal(if (!scopesValid) "OAUTH_SCOPE" else "OAUTH_RESPONSE", "The provider did not grant the registered credential contract; removal may still be pending.")
        }
    }

    private fun drain(record: Record): CredentialForget {
        val removal = revokeKnown(record)
        write(record)
        if (!removal || record.uncertain) return CredentialForget(false, record.access.size + if (record.refresh == null) 0 else 1, record.uncertain, false)
        slot.remove()
        if (slot.read() != null) throw Refusal("STORAGE", "The device did not confirm credential removal.")
        return CredentialForget(true, 0, false, true)
    }

    private fun revokeKnown(record: Record): Boolean {
        fun revoke(value: String, hint: String): Boolean = try {
            http.post(CloudflareOAuthHttp.REVOKE_ENDPOINT, form("client_id" to record.registration.clientId, "token" to value, "token_type_hint" to hint)).fill(0)
            true
        } catch (_: Exception) { false }
        record.refresh?.let { if (revoke(it, "refresh_token")) record.refresh = null }
        record.access = record.access.filter { !revoke(it.token, "access_token") }.toMutableList()
        return record.refresh == null && record.access.isEmpty()
    }

    private fun read(): Record? {
        val bytes = slot.read() ?: return null
        try {
            val body = JSONObject(String(bytes, Charsets.UTF_8))
            if (body.getInt("schema") != 1) error("schema")
            val d = body.getJSONObject("destination")
            val destination = R2Destination(d.getString("id"), d.getString("account"), d.getString("bucket"), d.getString("custody"), d.getString("jurisdiction"))
            val r = body.getJSONObject("registration")
            val registration = CloudflareRegistration(r.getString("client"), URI(r.getString("redirect")), strings(r.getJSONArray("scopes")))
            val record = Record(destination, registration)
            record.phase = body.getString("phase")
            if (record.phase !in setOf("waiting", "issuing", "active", "revoking")) error("phase")
            record.uncertain = body.getBoolean("uncertain")
            record.scopes = strings(body.getJSONArray("scopes")); record.reported = body.getBoolean("reported")
            record.refresh = if (body.isNull("refresh")) null else token(body.getString("refresh")) ?: error("token")
            record.access = body.getJSONArray("access").let { list -> (0 until list.length()).map { index ->
                val value = list.getJSONObject(index)
                Access(token(value.getString("token")) ?: error("token"), if (value.isNull("expires")) null else value.getLong("expires"))
            }.toMutableList() }
            if (!body.isNull("pending")) {
                val p = body.getJSONObject("pending")
                record.pending = PkceSession.Record(registration.clientId, registration.redirect.toString(), registration.scopes,
                    p.getString("verifier"), p.getString("state"), p.getLong("started"), p.getBoolean("consumed"), if (p.isNull("code")) null else p.getString("code"))
            }
            return record
        } catch (_: Exception) { throw Refusal("CREDENTIAL", "Saved provider custody could not be read; it was kept for recovery.") }
        finally { bytes.fill(0) }
    }

    private fun write(record: Record) {
        val d = record.destination; val r = record.registration
        val body = JSONObject().put("schema", 1).put("destination", JSONObject().put("id", d.id).put("account", d.account)
            .put("bucket", d.bucket).put("custody", d.custody).put("jurisdiction", d.jurisdiction))
            .put("registration", JSONObject().put("client", r.clientId).put("redirect", r.redirect.toString()).put("scopes", JSONArray(r.scopes)))
            .put("phase", record.phase).put("uncertain", record.uncertain).put("refresh", record.refresh ?: JSONObject.NULL)
            .put("scopes", JSONArray(record.scopes)).put("reported", record.reported)
            .put("access", JSONArray(record.access.map { JSONObject().put("token", it.token).put("expires", it.expires ?: JSONObject.NULL) }))
            .put("pending", record.pending?.let { JSONObject().put("verifier", it.verifier).put("state", it.state).put("started", it.startedAtMillis)
                .put("consumed", it.consumed).put("code", it.acceptedCode ?: JSONObject.NULL) } ?: JSONObject.NULL)
        val bytes = body.toString().toByteArray(Charsets.UTF_8)
        try {
            if (bytes.size > 64 * 1024) throw Refusal("SIZE", "Provider custody exceeds its sealed storage budget; forget the grant before reconnecting.")
            slot.write(bytes)
            val saved = slot.read()
            try {
                if (saved == null || !MessageDigest.isEqual(bytes, saved)) throw Refusal("STORAGE", "The credential store did not confirm the complete write.")
            } finally { saved?.fill(0) }
        } finally { bytes.fill(0) }
    }

    private fun requireRecord() = read() ?: throw Refusal("AUTH", "No provider sign-in is saved.")
    private fun strings(array: JSONArray) = (0 until array.length()).map(array::getString)
    private fun token(value: Any?): String? = (value as? String)?.takeIf { it.isNotEmpty() && it.length <= 32 * 1024 && it.all { c -> c in '!'..'~' } }
    private fun samePlace(a: R2Destination, b: R2Destination) = a.account == b.account && a.bucket == b.bucket && a.custody == b.custody && a.jurisdiction == b.jurisdiction
    private fun form(vararg values: Pair<String, String>) = values.joinToString("&") { (key, value) ->
        URLEncoder.encode(key, "UTF-8") + "=" + URLEncoder.encode(value, "UTF-8")
    }
}
