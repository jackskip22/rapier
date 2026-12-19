package app.rapier.sync

import java.io.ByteArrayOutputStream
import java.net.URI
import java.net.URLDecoder
import java.security.MessageDigest
import java.util.IdentityHashMap
import org.json.JSONArray
import org.json.JSONObject

data class GitHubRegistration(val clientId: String, val appSlug: String, val appId: Long) {
    companion object { val REDIRECT: URI = URI("https://rapier.website/sync/github") }
    init {
        if (!Regex("[A-Za-z0-9_.-]{1,256}").matches(clientId) || clientId.contains("PLACEHOLDER", true) ||
            !Regex("[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?").matches(appSlug) || GitHubRepository.id(appId) != appId)
            throw Refusal("NOT_CONFIGURED", "Use the registered GitHub App.")
    }
}

class GitHubSignIn(private val slots: (String) -> CredentialSlot, private val exchange: Exchange = SocketExchange(),
    private val clock: () -> Long = System::currentTimeMillis) {
    data class Step(val custody: String, val uri: URI? = null)
    data class Pending(val custody: String, val folder: String?, val phase: String)
    companion object {
        private const val API = "https://api.github.com"
        private const val WORKER = "https://rapier.website/api/github/oauth/"
        private val ACCESS = Regex("ghu_[A-Za-z0-9_]{1,4092}")
        private val REFRESH = Regex("ghr_[A-Za-z0-9_]{1,4092}")
        private val stopped = IdentityHashMap<Any, MutableSet<String>>()
        private val KEYS = setOf("schema", "id", "client", "slug", "appId", "folder", "phase", "started", "state", "verifier",
            "installation", "access", "refresh", "expires", "refreshExpires", "user", "account", "repository", "retained")
    }
    private val route = slots("github-plain-route")
    private fun slot(id: String): CredentialSlot {
        if (!SyncPolicy.opaqueId.matches(id)) throw Refusal("AUTHORITY", "Choose the GitHub sign-in started here.")
        return slots("github-plain-$id").also { if (it.monitor !== route.monitor) throw Refusal("AUTHORITY", "GitHub custody must share its lock.") }
    }
    private fun refuse(code: String = "OAUTH_CUSTODY"): Nothing = throw Refusal(code, "Finish or forget the saved GitHub sign-in.")
    private fun stop(id: String) = synchronized(stopped) { stopped.getOrPut(route.monitor) { mutableSetOf() }.add(id) }
    private fun admit(id: String) {
        CredentialAdmission.check()
        if (synchronized(stopped) { stopped[route.monitor]?.contains(id) == true }) refuse()
    }
    private fun registration(row: JSONObject) = GitHubRegistration(row.getString("client"), row.getString("slug"), row.getLong("appId"))
    private fun read(id: String): JSONObject? {
        val bytes = slot(id).read() ?: return null
        try {
            if (bytes.size > 32768) error("size")
            val row = JSONObject(String(bytes, Charsets.UTF_8))
            if (row.keys().asSequence().toSet() != KEYS || row.opt("schema") != 1 || row.opt("id") != id) error("record")
            registration(row)
            if (plainFolder(row.getString("folder")).joinToString("/") != row.getString("folder")) error("folder")
            val phase = row.getString("phase")
            if (row.getLong("started") < 0 || phase !in setOf("install", "authorize", "issuing", "issued", "ready", "selected", "refreshing", "refused", "revoking", "denied")) error("phase")
            if (!row.isNull("access") && !ACCESS.matches(row.getString("access")) || !row.isNull("refresh") && !REFRESH.matches(row.getString("refresh"))) error("credential")
            for (key in listOf("installation", "user", "account")) if (!row.isNull(key) && GitHubRepository.id(row.opt(key)) == null) error("identity")
            val retained = row.optJSONArray("retained") ?: error("retained")
            if (retained.length() > 4) error("retained")
            for (i in 0 until retained.length()) {
                val token = retained.opt(i) as? String ?: error("retained")
                if (!ACCESS.matches(token) && !REFRESH.matches(token)) error("retained")
            }
            if (phase in setOf("install", "authorize")) {
                if (!Regex("[A-Za-z0-9_-]{43}").matches(row.getString("state")) || phase == "install" && !row.isNull("verifier") ||
                    phase == "authorize" && !Regex("[A-Za-z0-9_-]{43}").matches(row.getString("verifier"))) error("pending")
            } else if (!row.isNull("state") || !row.isNull("verifier")) error("pending")
            if (phase !in setOf("install", "denied", "revoking") && row.isNull("installation")) error("installation")
            if (phase in setOf("issued", "ready", "selected", "refreshing") && (row.isNull("access") || row.isNull("refresh") ||
                (row.opt("expires") as? Number)?.toString()?.toLongOrNull()?.let { it > 0 } != true ||
                (row.opt("refreshExpires") as? Number)?.toString()?.toLongOrNull()?.let { it > 0 } != true)) error("grant")
            if (phase in setOf("ready", "selected") && (row.isNull("user") || row.isNull("account"))) error("account")
            if (phase == "selected" && row.isNull("repository") || phase == "ready" && !row.isNull("repository")) error("selection")
            if (!row.isNull("repository")) {
                val selected = repository(row.getJSONObject("repository"))
                if (selected.installationId != row.getLong("installation") || selected.accountId != row.getLong("account")) error("binding")
            }
            return row
        } catch (_: Exception) { refuse("CREDENTIAL") }
        finally { bytes.fill(0) }
    }
    private fun write(row: JSONObject) {
        val target = slot(row.getString("id"))
        val bytes = row.toString().toByteArray(Charsets.UTF_8)
        try {
            target.write(bytes)
            val saved = target.read()
            try { if (saved == null || !saved.contentEquals(bytes)) refuse("STORAGE") }
            finally { saved?.fill(0) }
        } finally { bytes.fill(0) }
    }
    private fun routeId(): String? {
        val bytes = route.read() ?: return null
        try { return String(bytes, Charsets.US_ASCII).also { if (!SyncPolicy.opaqueId.matches(it)) refuse("CREDENTIAL") } }
        finally { bytes.fill(0) }
    }
    private fun remove(target: CredentialSlot) {
        target.remove()
        val kept = target.read()
        try { if (kept != null) refuse("STORAGE") } finally { kept?.fill(0) }
    }
    fun begin(folder: String, registration: GitHubRegistration, consent: Boolean, id: String = Durable.random()): Step = synchronized(route.monitor) {
        admit(id)
        if (!consent) throw Refusal("CONSENT", "Approve GitHub sign-in first.")
        if (plainFolder(folder).joinToString("/") != folder || plainFolder(folder).any { it.equals(".git", true) }) refuse("CONFIG")
        if (routeId() != null || read(id) != null) refuse()
        val row = JSONObject().put("schema", 1).put("id", id).put("client", registration.clientId).put("slug", registration.appSlug)
            .put("appId", registration.appId).put("folder", folder).put("phase", "install").put("started", clock())
            .put("state", PkceSession.begin(registration.clientId, GitHubRegistration.REDIRECT, listOf("offline_access"), clock()).state).put("retained", JSONArray())
        for (key in KEYS - row.keys().asSequence().toSet()) row.put(key, JSONObject.NULL)
        val routeBytes = id.toByteArray(Charsets.US_ASCII)
        try { route.write(routeBytes); if (routeId() != id) refuse("STORAGE") } finally { routeBytes.fill(0) }
        write(row)
        Step(id, URI("https://github.com/apps/${registration.appSlug}/installations/new?state=${row.getString("state")}"))
    }
    private fun parameters(callback: URI): Map<String, String> {
        val exact = GitHubRegistration.REDIRECT
        if (callback.toString().length > 16384 || callback.scheme != exact.scheme || callback.rawAuthority != exact.rawAuthority ||
            callback.rawPath != exact.rawPath || callback.rawFragment != null || callback.rawUserInfo != null) refuse("OAUTH_REDIRECT")
        try {
            val pairs = callback.rawQuery.orEmpty().split('&').filter { it.isNotEmpty() }.map { value ->
                val parts = value.split('=', limit = 2)
                URLDecoder.decode(parts[0], "UTF-8") to URLDecoder.decode(parts.getOrElse(1) { "" }, "UTF-8")
            }
            if (pairs.map { it.first }.toSet().size != pairs.size) refuse("OAUTH_STATE")
            return pairs.toMap()
        } catch (error: Refusal) { throw error } catch (_: Exception) { refuse("OAUTH_STATE") }
    }
    fun complete(callback: URI): Step = synchronized(route.monitor) {
        val values = parameters(callback)
        val id = routeId() ?: refuse("OAUTH_STATE")
        admit(id)
        val row = read(id) ?: refuse("OAUTH_STATE")
        val phase = row.getString("phase")
        if (phase !in setOf("install", "authorize")) refuse("OAUTH_STATE")
        val now = clock()
        if (now < row.getLong("started") || now - row.getLong("started") > 600_000 ||
            !MessageDigest.isEqual(row.getString("state").toByteArray(Charsets.US_ASCII), values["state"].orEmpty().toByteArray(Charsets.UTF_8))) refuse("OAUTH_STATE")
        val registration = registration(row)
        if (values.containsKey("error")) {
            if (values.keys.any { it !in setOf("state", "error", "error_description", "error_uri") }) refuse("OAUTH_STATE")
            row.put("phase", "denied").put("state", JSONObject.NULL).put("verifier", JSONObject.NULL); write(row)
            refuse("OAUTH_DENIED")
        }
        if (phase == "install") {
            val installation = values["installation_id"]?.toLongOrNull()?.let { GitHubRepository.id(it) }
            if (values.keys != setOf("state", "installation_id", "setup_action") || installation == null || values["setup_action"] !in setOf("install", "update")) refuse("OAUTH_STATE")
            val session = PkceSession.begin(registration.clientId, GitHubRegistration.REDIRECT, listOf("offline_access"), now)
            row.put("phase", "authorize").put("state", session.state).put("verifier", session.verifier).put("started", now).put("installation", installation)
            write(row)
            return@synchronized Step(id, session.authorizeUri(URI("https://github.com/login/oauth/authorize")))
        }
        if (values.keys != setOf("state", "code")) refuse("OAUTH_STATE")
        val session = PkceSession.restore(PkceSession.Record(registration.clientId, GitHubRegistration.REDIRECT.toString(), listOf("offline_access"),
            row.getString("verifier"), row.getString("state"), row.getLong("started"), false, null), now)
        val code = try { session.consume(callback, now) } catch (error: Refusal) {
            if (session.consumed) { row.put("phase", "denied").put("state", JSONObject.NULL).put("verifier", JSONObject.NULL); write(row) }
            throw error
        }
        if (!Regex("[A-Za-z0-9_-]{1,4096}").matches(code)) {
            row.put("phase", "denied").put("state", JSONObject.NULL).put("verifier", JSONObject.NULL); write(row)
            refuse("OAUTH_RESPONSE")
        }
        row.put("phase", "issuing").put("state", JSONObject.NULL).put("verifier", JSONObject.NULL)
        write(row)
        val body = JSONObject().put("code", code).put("clientId", registration.clientId).put("redirectUri", GitHubRegistration.REDIRECT.toString()).put("verifier", session.verifier)
        receive(row, request(WORKER + "token", body, issuance = true))
        identity(row)
        Step(id)
    }
    private fun request(url: String, body: JSONObject? = null, access: String? = null, issuance: Boolean = false): JSONObject {
        CredentialAdmission.check()
        val headers = mutableListOf("Accept" to "application/json", "User-Agent" to "Rapier-Sync")
        if (access != null) { headers += "Authorization" to "Bearer $access"; headers += "X-GitHub-Api-Version" to "2026-03-10" }
        if (body != null) headers += "Content-Type" to "application/json"
        val payload = body?.toString()?.toByteArray(Charsets.UTF_8)
        val sink = ByteArrayOutputStream()
        val max = if (issuance) 65536L else 4L * 1024 * 1024
        try {
            val answer = exchange.send(Exchange.Request(if (body == null) "GET" else "POST", url, headers, null, payload, CredentialAdmission::check), sink, max)
            val bytes = sink.toByteArray()
            try {
                fun header(name: String) = answer.headers.entries.firstOrNull { it.key.equals(name, true) }?.value
                if (bytes.size > max || answer.count != bytes.size.toLong() || header("Content-Range") != null ||
                    header("Content-Encoding")?.let { it != "identity" } == true || header("Content-Length")?.let { it.toLongOrNull() != bytes.size.toLong() } == true) refuse("OAUTH_RESPONSE")
                if (answer.status in 300..399) refuse("REDIRECT")
                if (answer.status != 200) refuse(if (answer.status == 401) "AUTH" else "OAUTH_PROVIDER")
                val result = try { JSONObject(String(bytes, Charsets.UTF_8)) } catch (_: Exception) { refuse("OAUTH_RESPONSE") }
                if (!issuance) CredentialAdmission.check()
                return result
            } finally { bytes.fill(0) }
        } catch (error: Refusal) { throw error }
        catch (_: Exception) { refuse("OAUTH_NETWORK") }
        finally { payload?.fill(0) }
    }
    private fun receive(row: JSONObject, body: JSONObject) {
        val access = (body.opt("access_token") as? String)?.takeIf(ACCESS::matches)
        val refresh = (body.opt("refresh_token") as? String)?.takeIf(REFRESH::matches)
        fun expiry(key: String, limit: Long): Long? {
            val n = (body.opt(key) as? Number)?.toString()?.toLongOrNull() ?: return null
            val now = clock()
            return if (now >= 0 && n in 1..limit && n <= (Long.MAX_VALUE - now) / 1000) now + n * 1000 else null
        }
        val expires = expiry("expires_in", 28_800); val refreshExpires = expiry("refresh_token_expires_in", 15_897_600)
        val valid = access != null && refresh != null && expires != null && refreshExpires != null && body.opt("scope") == "" && body.opt("token_type") == "bearer" &&
            body.keys().asSequence().toSet() == setOf("access_token", "refresh_token", "token_type", "scope", "expires_in", "refresh_token_expires_in")
        val retained = if (valid) emptyList() else listOfNotNull(row.opt("access") as? String, row.opt("refresh") as? String, access, refresh).distinct()
        row.put("retained", JSONArray(retained)).put("access", access ?: JSONObject.NULL).put("refresh", refresh ?: JSONObject.NULL)
            .put("expires", expires ?: JSONObject.NULL).put("refreshExpires", refreshExpires ?: JSONObject.NULL).put("phase", if (valid) "issued" else "refused")
        try { write(row) } catch (_: Exception) {
            stop(row.getString("id")); row.put("phase", "refused")
            try { write(row) } catch (_: Exception) { }
            refuse("STORAGE")
        }
        if (!valid) refuse("OAUTH_RESPONSE")
    }
    private fun pages(path: String, name: String, access: String): List<JSONObject> {
        val result = mutableListOf<JSONObject>()
        var total: Int? = null
        for (page in 1..100) {
            val body = request("$API$path?per_page=100&page=$page", access = access)
            val count = (body.opt("total_count") as? Number)?.toString()?.toIntOrNull() ?: refuse("RESPONSE")
            if (count !in 0..10_000 || total != null && total != count) refuse("RESPONSE")
            total = count
            val rows = body.optJSONArray(name) ?: refuse("RESPONSE")
            if (rows.length() != minOf(100, count - result.size)) refuse("RESPONSE")
            for (i in 0 until rows.length()) result += rows.optJSONObject(i) ?: refuse("RESPONSE")
            if (result.size == count) return result
        }
        refuse("RESPONSE")
    }
    private fun identity(row: JSONObject) {
        if (row.getString("phase") != "issued" || row.getLong("expires") <= clock()) refuse("AUTH")
        val access = row.getString("access")
        val user = GitHubRepository.id(request("$API/user", access = access).opt("id")) ?: refuse("OAUTH_RESPONSE")
        if (!row.isNull("user") && row.getLong("user") != user) { row.put("phase", "refused"); write(row); refuse("AUTHORITY") }
        val installations = pages("/user/installations", "installations", access)
        val ids = installations.map { GitHubRepository.id(it.opt("id")) ?: refuse("RESPONSE") }
        if (ids.distinct().size != ids.size) refuse("RESPONSE")
        val selected = installations.singleOrNull { GitHubRepository.id(it.opt("id")) == row.getLong("installation") && it.opt("app_slug") == registration(row).appSlug } ?: refuse("AUTHORITY")
        val account = GitHubRepository.id(selected.optJSONObject("account")?.opt("id")) ?: refuse("AUTHORITY")
        val permissions = selected.optJSONObject("permissions") ?: refuse("AUTHORITY")
        if (GitHubRepository.id(selected.opt("app_id")) != registration(row).appId || !selected.has("suspended_at") || !selected.isNull("suspended_at") ||
            selected.opt("repository_selection") != "selected" || permissions.keys().asSequence().toSet() != setOf("contents", "metadata") ||
            permissions.opt("contents") != "write" || permissions.opt("metadata") != "read" || !row.isNull("account") && row.getLong("account") != account) refuse("AUTHORITY")
        row.put("user", user).put("account", account).put("phase", if (row.isNull("repository")) "ready" else "selected")
        write(row)
    }
    private fun access(row: JSONObject): String {
        if (row.getString("phase") == "issued") identity(row)
        if (row.getString("phase") !in setOf("ready", "selected")) refuse()
        if (clock() >= row.getLong("expires")) {
            if (clock() >= row.getLong("refreshExpires")) refuse("AUTH")
            row.put("phase", "refreshing"); write(row)
            receive(row, request(WORKER + "refresh", JSONObject().put("clientId", registration(row).clientId).put("refreshToken", row.getString("refresh")), issuance = true))
            identity(row)
        }
        return row.getString("access")
    }
    fun repositories(custody: String): List<GitHubRepository> = synchronized(route.monitor) {
        admit(custody)
        val row = read(custody) ?: refuse()
        val token = access(row)
        val repositories = pages("/user/installations/${row.getLong("installation")}/repositories", "repositories", token)
        if (repositories.size != 1) refuse("AUTHORITY")
        repositories.map {
            if (it.opt("archived") != false || it.opt("disabled") != false || it.optJSONObject("permissions")?.opt("push") != true) refuse("PERMISSION")
            val owner = GitHubRepository.id(it.optJSONObject("owner")?.opt("id")) ?: refuse("AUTHORITY")
            if (owner != row.getLong("account")) refuse("AUTHORITY")
            GitHubRepository(it.opt("full_name") as? String ?: refuse("RESPONSE"), GitHubRepository.id(it.opt("id")) ?: refuse("RESPONSE"),
                it.opt("node_id") as? String ?: refuse("RESPONSE"), it.opt("default_branch") as? String ?: refuse("RESPONSE"),
                row.getLong("installation"), owner)
        }
    }
    private fun encoded(repository: GitHubRepository) = JSONObject().put("name", repository.repository).put("id", repository.repositoryId)
        .put("nodeId", repository.repositoryNodeId).put("branch", repository.branch).put("installationId", repository.installationId).put("accountId", repository.accountId)
    private fun repository(body: JSONObject): GitHubRepository {
        if (body.keys().asSequence().toSet() != setOf("name", "id", "nodeId", "branch", "installationId", "accountId")) refuse("CREDENTIAL")
        return GitHubRepository(body.getString("name"), GitHubRepository.id(body.opt("id")) ?: refuse("CREDENTIAL"), body.getString("nodeId"),
            body.getString("branch"), GitHubRepository.id(body.opt("installationId")) ?: refuse("CREDENTIAL"), GitHubRepository.id(body.opt("accountId")) ?: refuse("CREDENTIAL"))
    }
    fun select(custody: String, repositoryId: Long): GitHubRepository = synchronized(route.monitor) {
        admit(custody)
        val selected = repositories(custody).singleOrNull { it.repositoryId == repositoryId } ?: refuse("AUTHORITY")
        val row = read(custody) ?: refuse()
        if (!row.isNull("repository") && repository(row.getJSONObject("repository")) != selected) refuse("AUTHORITY")
        row.put("repository", encoded(selected)).put("phase", "selected"); write(row)
        selected
    }
    fun selected(custody: String): GitHubRepository? = synchronized(route.monitor) {
        val row = read(custody) ?: return@synchronized null
        if (row.isNull("repository")) null else repository(row.getJSONObject("repository"))
    }
    fun bearer(custody: String, expected: GitHubRepository? = null, ordinary: Boolean = false): String = synchronized(route.monitor) {
        admit(custody)
        val row = read(custody) ?: refuse("AUTH")
        if (row.isNull("repository") || expected != null && repository(row.getJSONObject("repository")) != expected) refuse("AUTHORITY")
        val held = ordinary && routeId() == custody
        if (held && row.getString("phase") in setOf("ready", "selected")) refuse("OAUTH_CUSTODY")
        val token = access(row)
        if (held) refuse("OAUTH_CUSTODY")
        token
    }
    fun folder(custody: String): String = synchronized(route.monitor) { read(custody)?.getString("folder") ?: refuse() }
    fun resume(custody: String): Step = synchronized(route.monitor) {
        admit(custody)
        val row = read(custody) ?: refuse()
        when (row.getString("phase")) {
            "install", "authorize" -> {
                if (routeId() != custody) refuse("AUTHORITY")
                val now = clock()
                if (now < row.getLong("started") || now - row.getLong("started") > 600_000) refuse("OAUTH_STATE")
                val registration = registration(row)
                val uri = if (row.getString("phase") == "install")
                    URI("https://github.com/apps/${registration.appSlug}/installations/new?state=${row.getString("state")}")
                else PkceSession.restore(PkceSession.Record(registration.clientId, GitHubRegistration.REDIRECT.toString(), listOf("offline_access"),
                    row.getString("verifier"), row.getString("state"), row.getLong("started"), false, null), now)
                    .authorizeUri(URI("https://github.com/login/oauth/authorize"))
                Step(custody, uri)
            }
            "issued", "ready", "selected" -> Step(custody)
            else -> refuse()
        }
    }
    fun pending(): Pending? = synchronized(route.monitor) {
        val id = routeId() ?: return@synchronized null
        val row = try { read(id) } catch (_: Refusal) { null }
        Pending(id, row?.getString("folder"), row?.getString("phase") ?: "recovery")
    }
    internal fun unfinished(approved: Collection<String>): List<Unfinished> = synchronized(route.monitor) {
        val waiting = pending()
        (listOfNotNull(waiting?.custody) + approved).distinct().mapNotNull { id ->
            val row = try { read(id) } catch (_: Refusal) { null }
            val phase = row?.optString("phase")
            if (phase == "selected" && id in approved && waiting?.custody != id) null
            else Unfinished("github", id, if (phase in setOf("issuing", "refreshing", "refused", "revoking", "denied") || row == null && id in approved)
                UnfinishedKind.FORGET else UnfinishedKind.SIGN_IN, row?.optString("folder"))
        }
    }
    fun approved(custody: String) = synchronized(route.monitor) {
        admit(custody)
        if (read(custody)?.getString("phase") != "selected") refuse()
        val pending = routeId()
        if (pending != null && pending != custody) refuse("AUTHORITY")
        if (pending == custody) remove(route)
    }
    fun forget(custody: String): CredentialForget = synchronized(route.monitor) {
        val target = slot(custody)
        stop(custody)
        val row = try { read(custody) } catch (error: Refusal) { if (error.code != "CREDENTIAL") throw error; null }
        if (row != null) { row.put("phase", "revoking").put("state", JSONObject.NULL).put("verifier", JSONObject.NULL); write(row) }
        remove(target)
        if (routeId() == custody) remove(route)
        synchronized(stopped) { stopped[route.monitor]?.remove(custody) }
        CredentialForget(false, 0, true, true)
    }
}
