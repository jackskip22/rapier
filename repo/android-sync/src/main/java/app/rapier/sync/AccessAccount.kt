package app.rapier.sync

import java.io.ByteArrayOutputStream
import java.net.URI
import java.net.URLEncoder
import java.util.IdentityHashMap
import org.json.JSONArray
import org.json.JSONObject

object AccessProtocol {
    const val SERVICE = "workspace"
    val REDIRECT: URI = URI("https://rapier.website/sync/workspace")
    const val MAX_JSON = 64 * 1024L
    private fun bad(): Nothing = throw Refusal("OAUTH_BINDING", "The workspace sign-in binding was not confirmed.")
    fun origin(raw: String, rootSlash: Boolean = false): String {
        val value = try { URI(raw) } catch (_: Exception) { bad() }
        val host = value.host ?: bad()
        if (value.scheme != "https" || !Regex("[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?").matches(host) || !host.contains('.') ||
            value.rawAuthority != host || value.rawQuery != null || value.rawFragment != null ||
            !(value.rawPath.isNullOrEmpty() || rootSlash && value.rawPath == "/")) bad()
        return "https://$host"
    }
    fun json(bytes: ByteArray, max: Long = MAX_JSON): JSONObject = try {
        if (bytes.size > max) bad()
        val text = Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(bytes)).toString()
        val parser = org.json.JSONTokener(text)
        val result = parser.nextValue() as? JSONObject ?: bad()
        if (parser.nextClean() != '\u0000') bad()
        result
    } catch (_: Exception) { bad() }
    fun text(value: JSONObject, name: String): String = (value.opt(name) as? String)?.takeIf { it.isNotBlank() && it.length <= 16384 && it.all { c -> c > ' ' && c <= '~' } } ?: bad()
    fun strings(value: JSONObject, name: String): List<String> {
        val rows = value.optJSONArray(name) ?: bad()
        return (0 until rows.length()).map { (rows.opt(it) as? String) ?: bad() }.also { if (it.size != it.toSet().size) bad() }
    }
    class Binding(val resource: String, val networkOrigin: String, val issuerIdentifier: String, val refresh: Boolean) {
        fun endpoint(kind: String): String {
            if (kind !in setOf("authorization", "token", "revoke", "registration")) bad()
            return "$networkOrigin/cdn-cgi/access/oauth/$kind"
        }
        fun snapshot() = JSONObject().put("resource", resource).put("networkOrigin", networkOrigin).put("issuer", issuerIdentifier).put("refresh", refresh)
        override fun toString() = "AccessBinding(...)"
    }
    fun protectedResource(resource: String, metadata: JSONObject): String {
        if (origin(resource) != resource || metadata.opt("protected") != true || origin(text(metadata, "resource"), true) != resource) bad()
        val servers = strings(metadata, "authorization_servers")
        if (servers.size != 1) bad()
        val server = origin(servers.single(), true)
        if (!Regex("https://[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.cloudflareaccess\\.com").matches(server)) bad()
        if (metadata.has("team_domain") && metadata.opt("team_domain") != URI(server).host) bad()
        return server
    }
    fun authorizationServer(resource: String, server: String, metadata: JSONObject): Binding {
        val issuer = text(metadata, "issuer")
        val binding = restore(JSONObject().put("resource", resource).put("networkOrigin", server).put("issuer", issuer)
            .put("refresh", "refresh_token" in strings(metadata, "grant_types_supported")))
        for ((field, kind) in listOf("authorization_endpoint" to "authorization", "token_endpoint" to "token", "revocation_endpoint" to "revoke", "registration_endpoint" to "registration"))
            if (text(metadata, field) != binding.endpoint(kind)) bad()
        if ("none" !in strings(metadata, "token_endpoint_auth_methods_supported") || "authorization_code" !in strings(metadata, "grant_types_supported") ||
            "code" !in strings(metadata, "response_types_supported") || "S256" !in strings(metadata, "code_challenge_methods_supported")) bad()
        return binding
    }
    fun restore(value: JSONObject): Binding {
        val resource = text(value, "resource"); val server = text(value, "networkOrigin"); val issuer = text(value, "issuer")
        if (origin(resource) != resource || origin(server) != server ||
            !Regex("https://[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.cloudflareaccess\\.com").matches(server) ||
            issuer !in setOf(server, "$server/", URI(server).host) || value.opt("refresh") !is Boolean) bad()
        return Binding(resource, server, issuer, value.getBoolean("refresh"))
    }
    fun registration(binding: Binding, redirect: URI) = JSONObject().put("redirect_uris", JSONArray(listOf(redirect.toString())))
        .put("token_endpoint_auth_method", "none").put("grant_types", JSONArray(if (binding.refresh) listOf("authorization_code", "refresh_token") else listOf("authorization_code")))
        .put("response_types", JSONArray(listOf("code"))).put("resource", binding.resource)
    fun client(value: JSONObject, binding: Binding, redirect: URI): String {
        if (value.has("client_secret") || value.has("registration_access_token") || value.opt("token_endpoint_auth_method") != "none" ||
            strings(value, "redirect_uris") != listOf(redirect.toString()) || strings(value, "response_types") != listOf("code") ||
            strings(value, "grant_types").toSet() != (if (binding.refresh) setOf("authorization_code", "refresh_token") else setOf("authorization_code")) ||
            value.has("resource") && origin(text(value, "resource"), true) != binding.resource) bad()
        return text(value, "client_id").also { if (it.length > 512) bad() }
    }
    class Grant(val access: String, val refresh: String?, val expires: Long) {
        fun snapshot() = JSONObject().put("access", access).put("refresh", refresh ?: JSONObject.NULL).put("expires", expires)
        override fun toString() = "AccessGrant(...)"
    }
    fun grant(value: JSONObject, binding: Binding, now: Long, previousRefresh: String? = null): Grant {
        if (value.opt("token_type") !is String || !value.getString("token_type").equals("Bearer", true) ||
            value.has("scope") && value.opt("scope") != "" || origin(text(value, "resource"), true) != binding.resource ||
            value.has("id_token") || value.has("client_secret")) bad()
        val seconds = value.opt("expires_in") as? Number ?: bad()
        val duration = seconds.toString().toLongOrNull() ?: bad()
        if (duration !in 1..86400 || now < 0 || now > Long.MAX_VALUE - duration * 1000) bad()
        val refresh = if (value.has("refresh_token")) text(value, "refresh_token") else previousRefresh
        if (!binding.refresh && refresh != null) bad()
        return Grant(text(value, "access_token"), refresh, now + duration * 1000)
    }
    fun form(vararg fields: Pair<String, String>) = fields.joinToString("&") { (key, value) -> URLEncoder.encode(key, "UTF-8") + "=" + URLEncoder.encode(value, "UTF-8") }
}

class AccessAccount(private val slot: CredentialSlot, private val exchange: Exchange, private val redirect: URI,
    private val qualified: Boolean = false, private val clock: () -> Long = System::currentTimeMillis) {
    private class Life { var epoch = 0L; var paused = false; var closed = false; var stopped = false; var revoking = false; var loaded = false; var removal: java.util.concurrent.CompletableFuture<CredentialForget>? = null; var recovery: String? = null; val cancellations = linkedSetOf<() -> Unit>(); val drains = linkedSetOf<() -> Unit>() }
    companion object { private val lives = IdentityHashMap<Any, Life>() }
    private val life = synchronized(lives) { lives.getOrPut(slot.monitor) { Life() } }
    init { if (redirect != AccessProtocol.REDIRECT) throw Refusal("OAUTH_REDIRECT", "Use the companion's exact callback.") }
    private fun gate() { if (!qualified) throw Refusal("UNAVAILABLE", "Workspace sign-in has not been qualified for this build.") }
    internal fun admission(): () -> Unit = synchronized(life) {
        val epoch = life.epoch
        val check = { synchronized(life) { gate(); if (life.closed || life.paused || life.stopped || life.revoking || life.removal != null || life.epoch != epoch) throw Refusal("PAUSED", "Workspace sign-in is paused.") } }
        check(); check
    }
    internal fun onPause(cancel: () -> Unit): () -> Unit {
        synchronized(life) { life.cancellations.add(cancel) }
        return { synchronized(life) { life.cancellations.remove(cancel); Unit } }
    }
    internal fun onDrain(drain: () -> Unit): () -> Unit {
        synchronized(life) { gate(); if (life.closed || life.paused || life.stopped || life.revoking || life.removal != null) throw Refusal("PAUSED", "Workspace Sync is paused."); life.drains.add(drain) }
        return { synchronized(life) { life.drains.remove(drain); Unit } }
    }
    fun pause() {
        val cancels = synchronized(life) { life.paused = true; life.epoch++; life.cancellations.toList() }
        exchange.abort(); cancels.forEach { it() }
    }
    fun resume() {
        gate()
        fun check() { if (life.closed || life.stopped || life.revoking || life.removal != null) throw Refusal("CREDENTIAL", "Workspace credential custody needs attention.") }
        val load = synchronized(life) { check(); !life.loaded }
        if (load) synchronized(slot.monitor) { read() }
        synchronized(life) { check(); life.paused = false }
    }
    fun close() { synchronized(life) { life.closed = true }; pause() }
    private fun read(): JSONObject? {
        val bytes = slot.read()
        if (bytes == null) { synchronized(life) { life.loaded = true }; return null }
        return try {
            val record = AccessProtocol.json(bytes)
            if (record.opt("version") != 1 || record.opt("redirect") != redirect.toString() || AccessProtocol.origin(record.getString("resource")) != record.getString("resource"))
                throw Refusal("CREDENTIAL", "Workspace credential custody could not be read.")
            record.optJSONObject("binding")?.let { if (AccessProtocol.restore(it).resource != record.getString("resource")) throw Refusal("CREDENTIAL", "The workspace binding changed.") }
            synchronized(life) {
                life.loaded = true
                if (record.optString("phase") in setOf("revoking", "revocation-pending")) life.revoking = true
            }
            record
        } finally { bytes.fill(0) }
    }
    private fun save(record: JSONObject) {
        val bytes = record.toString().toByteArray(Charsets.UTF_8)
        try {
            if (bytes.size > AccessProtocol.MAX_JSON) throw Refusal("CREDENTIAL", "Workspace credential custody is full; sign out before another sign-in.")
            slot.write(bytes)
            val observed = slot.read()
            try { if (observed == null || !observed.contentEquals(bytes)) throw Refusal("STORAGE", "Credential custody was not confirmed.") }
            finally { observed?.fill(0) }
        } catch (error: Exception) { synchronized(life) { life.stopped = true; life.epoch++ }; throw Refusal("STORAGE", "Credential custody was not confirmed; access is stopped.") }
        finally { bytes.fill(0) }
    }
    private fun call(url: String, method: String, body: ByteArray?, contentType: String?, check: () -> Unit, max: Long = AccessProtocol.MAX_JSON): ByteArray {
        check()
        val out = ByteArrayOutputStream()
        val headers = listOfNotNull(contentType?.let { "Content-Type" to it }, "Accept" to "application/json")
        val cancel = onPause { exchange.abort() }
        val timer = java.util.concurrent.Executors.newSingleThreadScheduledExecutor()
        val deadline = timer.schedule({ exchange.abort() }, 30, java.util.concurrent.TimeUnit.SECONDS)
        val response = try { exchange.send(Exchange.Request(method, url, headers, null, body, check), out, max) }
        catch (e: Refusal) { throw e } catch (_: Exception) { throw Refusal("OAUTH_NETWORK", "The workspace credential request is unconfirmed.") }
        finally { cancel(); deadline.cancel(false); timer.shutdownNow() }
        if (response.status !in 200..299 || response.headers.entries.any { (key, value) -> key.equals("Content-Range", true) || key.equals("Content-Encoding", true) && value != "identity" })
            throw Refusal("OAUTH_RESPONSE", "The workspace credential request was not confirmed.")
        val declared = response.headers.entries.firstOrNull { it.key.equals("Content-Length", true) }?.value
        if (out.size() > max || response.count != out.size().toLong() ||
            declared != null && (declared.toLongOrNull() != out.size().toLong() || !Regex("[0-9]+").matches(declared)))
            throw Refusal("OAUTH_RESPONSE", "The complete credential response did not arrive.")
        return out.toByteArray()
    }
    private fun post(binding: AccessProtocol.Binding, kind: String, form: String, check: () -> Unit): ByteArray {
        val bytes = form.toByteArray(Charsets.UTF_8)
        return try { call(binding.endpoint(kind), "POST", bytes, "application/x-www-form-urlencoded", check, if (kind == "token") 16384 else AccessProtocol.MAX_JSON) } finally { bytes.fill(0) }
    }
    internal fun <T> publishSelection(resource: String, admitted: () -> Unit, publish: () -> T): T = synchronized(slot.monitor) {
        val record = read() ?: throw Refusal("AUTH", "Sign in to the workspace.")
        synchronized(life) {
            admitted()
            if (record.getString("resource") != resource || record.optString("phase") != "signed-in" || record.optBoolean("uncertain"))
                throw Refusal("AUTH", "The checked workspace sign-in changed.")
            publish()
        }
    }
    internal fun selectedResource(): String = synchronized(slot.monitor) { gate(); read()?.getString("resource") ?: throw Refusal("NOT_CONFIGURED", "Choose a workspace first.") }
    fun status(): String = synchronized(slot.monitor) {
        if (!qualified) return@synchronized "unavailable"
        if (synchronized(life) { life.stopped }) return@synchronized "refused"
        val record = read()
        if (record?.optString("phase") in setOf("revoking", "revocation-pending")) record!!.getString("phase")
        else if (synchronized(life) { life.paused || life.closed }) "paused" else when (val phase = record?.optString("phase")) { "exchanging" -> "authorizing"; "refreshing" -> "syncing"; null -> "unselected"; else -> phase }
    }
    fun selectWorkspace(origin: String) {
        val check = admission(); val resource = AccessProtocol.origin(origin)
        synchronized(slot.monitor) {
            check(); val old = read()
            if (old != null && ((old.optJSONArray("grants")?.length() ?: 0) > 0 || old.optString("phase") in setOf("revoking", "revocation-pending")) || old?.optBoolean("uncertain") == true || old?.has("pending") == true)
                throw Refusal("CREDENTIAL", "Sign out of the selected workspace before changing it.")
            save(JSONObject().put("version", 1).put("resource", resource).put("redirect", redirect.toString()).put("phase", "selected").put("grants", JSONArray()).put("uncertain", false))
        }
    }
    fun signIn(): URI {
        val check = admission()
        return synchronized(slot.monitor) {
            check(); val record = read() ?: throw Refusal("NOT_CONFIGURED", "Choose a workspace first.")
            if (record.optString("phase") != "selected" || record.optBoolean("uncertain") || record.getJSONArray("grants").length() > 0 || record.has("pending")) throw Refusal("BUSY", "Finish or sign out of the existing workspace sign-in first.")
            val resource = record.getString("resource")
            val server = AccessProtocol.protectedResource(resource, AccessProtocol.json(call("$resource/.well-known/cloudflare-access-protected-resource/", "GET", null, null, check)))
            check()
            val binding = AccessProtocol.authorizationServer(resource, server, AccessProtocol.json(call("$server/.well-known/oauth-authorization-server", "GET", null, null, check)))
            check()
            val request = AccessProtocol.registration(binding, redirect).toString().toByteArray(Charsets.UTF_8)
            val client = AccessProtocol.client(AccessProtocol.json(call(binding.endpoint("registration"), "POST", request, "application/json", check)), binding, redirect)
            check()
            val pending = PkceSession.beginAccess(client, redirect, resource, binding.issuerIdentifier, clock())
            record.put("binding", binding.snapshot()).put("client", client).put("pending", pendingJSON(pending.snapshot())).put("phase", "authorizing")
            save(record); check(); pending.authorizeUri(URI(binding.endpoint("authorization")))
        }
    }
    private fun issuingCapacity(record: JSONObject) {
        if (record.toString().toByteArray(Charsets.UTF_8).size > AccessProtocol.MAX_JSON - 34000)
            throw Refusal("CREDENTIAL", "Sign out before adding another workspace credential family.")
    }
    fun finishSignIn(callback: String) {
        val check = admission()
        synchronized(slot.monitor) {
            check(); val record = read() ?: throw Refusal("OAUTH_STATE", "No sign-in is waiting.")
            issuingCapacity(record)
            val binding = binding(record); val session = pending(record, binding)
            if (callback.length > 16384) throw Refusal("OAUTH_REDIRECT", "The callback is too large.")
            val code = try { session.consume(URI(callback), clock()) } catch (e: Exception) {
                if (session.consumed) { record.remove("pending"); record.put("phase", "selected"); save(record) }
                if (e is Refusal) throw e else throw Refusal("OAUTH_REDIRECT", "The callback could not be read.")
            }
            record.remove("pending"); record.put("uncertain", true).put("phase", "exchanging"); save(record)
            val answer = post(binding, "token", session.tokenForm(code), check)
            retain(record, binding, answer, null); check()
        }
    }
    fun bearer(resource: String): String {
        val check = admission()
        return synchronized(slot.monitor) {
            CredentialAdmission.check()
            check(); val record = read() ?: throw Refusal("AUTH", "Sign in to the workspace.")
            val binding = binding(record)
            if (resource != binding.resource || record.optBoolean("uncertain") || record.optString("phase") != "signed-in") throw Refusal("AUTH", "The workspace sign-in needs attention.")
            val grants = record.getJSONArray("grants"); val current = grants.getJSONObject(grants.length() - 1)
            if (current.getLong("expires") > clock() + 30000) return@synchronized AccessProtocol.text(current, "access")
            val refresh = current.opt("refresh") as? String ?: throw Refusal("AUTH", "Sign in to the workspace again.")
            if (!binding.refresh || grants.length() >= 16) throw Refusal("CREDENTIAL", "Sign out before renewing this workspace grant.")
            issuingCapacity(record)
            CredentialAdmission.check()
            record.put("uncertain", true).put("phase", "refreshing"); save(record)
            val answer = post(binding, "token", AccessProtocol.form("grant_type" to "refresh_token", "client_id" to record.getString("client"), "refresh_token" to refresh, "resource" to resource), check)
            val grant = retain(record, binding, answer, refresh); check(); grant.access
        }
    }
    private fun retain(record: JSONObject, binding: AccessProtocol.Binding, bytes: ByteArray, previous: String?): AccessProtocol.Grant {
        try {
            val value = AccessProtocol.json(bytes)
            val held = JSONObject().put("expires", 0)
            for (key in listOf("access_token", "refresh_token")) if (value.opt(key) is String) {
                val token = value.getString(key)
                if (token.isNotEmpty() && token.length <= 16384 && token.all { it > ' ' && it <= '~' }) held.put(if (key == "access_token") "access" else "refresh", token)
            }
            var refused: Refusal? = null
            val grant = try { AccessProtocol.grant(value, binding, clock(), previous) } catch (error: Refusal) { refused = error; null }
            if (grant != null) {
                record.getJSONArray("grants").put(grant.snapshot())
                record.put("uncertain", false).put("phase", "signed-in")
            } else if (held.has("access") || held.has("refresh")) record.getJSONArray("grants").put(held)
            synchronized(life) { life.recovery = record.toString() }
            save(record)
            synchronized(life) { life.recovery = null }
            if (refused != null) throw refused
            return grant!!
        } finally { bytes.fill(0) }
    }
    private fun clearRemovalFence() = synchronized(life) {
        life.recovery = null; life.stopped = false; life.revoking = false; life.paused = true; life.epoch++
    }
    fun signOut(): CredentialForget {
        gate()
        var owns = false
        val flight = synchronized(life) {
            life.removal ?: java.util.concurrent.CompletableFuture<CredentialForget>().also { life.removal = it; life.revoking = true; owns = true }
        }
        if (!owns) return try { flight.get() } catch (error: java.util.concurrent.ExecutionException) {
            throw (error.cause as? Refusal ?: Refusal("CREDENTIAL", "Workspace removal did not finish."))
        }
        try { return removeGrant().also { flight.complete(it) } }
        catch (error: Exception) { flight.completeExceptionally(error); throw error }
        finally { synchronized(life) { if (life.removal === flight) life.removal = null } }
    }
    private fun confirmRemoved() {
        try {
            slot.remove(); val remaining = slot.read()
            try { if (remaining != null) throw Refusal("STORAGE", "Credential removal was not confirmed.") } finally { remaining?.fill(0) }
        } catch (_: Exception) {
            synchronized(life) { life.stopped = true; life.epoch++ }
            throw Refusal("STORAGE", "Credential removal durability was not confirmed.")
        }
    }
    private fun removeGrant(): CredentialForget {
        pause()
        synchronized(slot.monitor) {
            val recovery = synchronized(life) { life.recovery }
            val record = if (recovery != null) AccessProtocol.json(recovery.toByteArray(Charsets.UTF_8)) else read()
            if (record != null) {
                record.remove("pending"); record.put("phase", "revoking"); save(record)
                synchronized(life) { life.recovery = null }
            }
        }
        synchronized(life) { life.drains.toList() }.forEach { it() }
        return synchronized(slot.monitor) {
            val record = read() ?: return@synchronized CredentialForget(true, 0, false, true).also { confirmRemoved(); clearRemovalFence() }
            val binding = record.optJSONObject("binding")?.let(AccessProtocol::restore)
            val grants = record.getJSONArray("grants")
            val tokens = linkedMapOf<String, String>()
            for (i in 0 until grants.length()) for ((field, hint) in listOf("refresh" to "refresh_token", "access" to "access_token"))
                (grants.getJSONObject(i).opt(field) as? String)?.let { tokens[it] = hint }
            val left = JSONArray()
            for ((token, hint) in tokens) {
                val revoked = try {
                    if (binding == null) false else { post(binding, "revoke", AccessProtocol.form("client_id" to record.getString("client"), "token" to token, "token_type_hint" to hint), {}).fill(0); true }
                } catch (_: Exception) { false }
                if (!revoked) left.put(JSONObject().put(if (hint == "refresh_token") "refresh" else "access", token).put("expires", 0))
            }
            record.put("grants", left).put("phase", "revocation-pending"); save(record)
            val uncertain = record.optBoolean("uncertain")
            if (left.length() != 0 || uncertain) return@synchronized CredentialForget(false, left.length(), uncertain, false)
            confirmRemoved()
            clearRemovalFence()
            CredentialForget(true, 0, false, true)
        }
    }
    private fun binding(record: JSONObject): AccessProtocol.Binding = AccessProtocol.restore(record.getJSONObject("binding")).also {
        if (it.resource != record.getString("resource")) throw Refusal("CREDENTIAL", "The selected workspace changed.")
    }
    private fun pendingJSON(record: PkceSession.Record) = JSONObject().put("verifier", record.verifier).put("state", record.state).put("started", record.startedAtMillis)
    private fun pending(record: JSONObject, binding: AccessProtocol.Binding): PkceSession {
        val saved = record.optJSONObject("pending") ?: throw Refusal("OAUTH_STATE", "No sign-in is waiting.")
        return PkceSession.restore(PkceSession.Record(record.getString("client"), redirect.toString(), emptyList(), saved.getString("verifier"), saved.getString("state"), saved.getLong("started"), false, null, binding.resource, binding.issuerIdentifier), clock())
    }
}
