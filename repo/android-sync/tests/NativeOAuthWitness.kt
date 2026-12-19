package app.rapier.sync

import java.io.File
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.URLDecoder
import java.net.URLConnection
import java.net.URLStreamHandler
import java.security.cert.Certificate
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import org.json.JSONArray
import org.json.JSONObject
import javax.net.ssl.HttpsURLConnection

private class OAuthHttpReply(val status: Int = 200, val bytes: ByteArray = ByteArray(0),
    val length: Long = bytes.size.toLong(), val encoding: String? = null, val location: String? = null,
    val failWrite: Boolean = false, val failRead: Boolean = false)

private class OAuthHttpsDoor : URLStreamHandler() {
    val replies = ArrayDeque<OAuthHttpReply>()
    val opened = mutableListOf<OAuthHttpsConnection>()
    override fun openConnection(url: URL): URLConnection {
        check(replies.isNotEmpty()) { "an unplanned credential connection was attempted" }
        return OAuthHttpsConnection(url, replies.removeFirst()).also { opened.add(it) }
    }
}

private class OAuthHttpsConnection(url: URL, private val reply: OAuthHttpReply) : HttpsURLConnection(url) {
    val sent = ByteArrayOutputStream()
    val sentHeaders = linkedMapOf<String, String>()
    var requestLength = -1
    var outputClosed = false
    var inputOpened = false
    var inputClosed = false
    var errorBodyOpened = false
    var followed = false
    var disconnected = false
    override fun connect() { connected = true }
    override fun disconnect() { disconnected = true }
    override fun usingProxy() = false
    override fun getCipherSuite() = "JVM connection double; no TLS handshake"
    override fun getLocalCertificates(): Array<Certificate>? = null
    override fun getServerCertificates(): Array<Certificate> = emptyArray()
    override fun setRequestProperty(key: String, value: String) { sentHeaders[key.lowercase()] = value }
    override fun setFixedLengthStreamingMode(length: Int) { requestLength = length; super.setFixedLengthStreamingMode(length) }
    override fun getOutputStream(): OutputStream = object : OutputStream() {
        override fun write(value: Int) {
            if (reply.failWrite) throw IOException("private provider echo in a write failure")
            sent.write(value)
        }
        override fun write(bytes: ByteArray, offset: Int, count: Int) {
            if (reply.failWrite) throw IOException("private provider echo in a write failure")
            sent.write(bytes, offset, count)
        }
        override fun close() { outputClosed = true }
    }
    override fun getResponseCode(): Int {
        if (reply.status in 300..399 && reply.location != null && instanceFollowRedirects) { followed = true; return 200 }
        return reply.status
    }
    override fun getContentLengthLong() = reply.length
    override fun getHeaderField(name: String): String? = when (name.lowercase()) {
        "content-encoding" -> reply.encoding
        "location" -> reply.location
        else -> null
    }
    override fun getInputStream(): InputStream {
        inputOpened = true
        return object : ByteArrayInputStream(reply.bytes) {
            override fun read(bytes: ByteArray, offset: Int, count: Int): Int {
                if (reply.failRead) throw IOException("private provider echo in a read failure")
                return super.read(bytes, offset, count)
            }
            override fun close() { inputClosed = true; super.close() }
        }
    }
    override fun getErrorStream(): InputStream { errorBodyOpened = true; return ByteArrayInputStream(reply.bytes) }
}

fun nativeOAuthCases(work: File): JSONObject {
    work.mkdirs()
    var checks = 0
    val cells = JSONObject()
    fun yes(value: Boolean, label: String) { check(value) { label }; checks++ }
    fun refuses(code: String, label: String, operation: () -> Unit) {
        val refusal = try { operation(); null } catch (error: Refusal) { error.code }
        yes(refusal == code, "$label: got $refusal instead of $code")
    }
    fun cell(name: String, operation: () -> Unit) { val before = checks; operation(); cells.put(name, checks - before) }
    fun query(uri: URI) = uri.rawQuery.split('&').associate { value -> value.split('=', limit = 2).let {
        URLDecoder.decode(it[0], "UTF-8") to URLDecoder.decode(it.getOrElse(1) { "" }, "UTF-8")
    } }
    fun values(form: String) = query(URI("https://fixture.invalid/?$form"))
    val session = PkceSession.begin("witness-public-client", URI("https://rapier.website/sync/oauth"), listOf("witness.storage"), 1000)
    val callback = URI("https://rapier.website/sync/%6Fauth?state=${session.state}&code=one-shot-code")
    val refused = try { session.consume(callback, 1001); false } catch (e: Refusal) { e.code == "OAUTH_REDIRECT" }
    yes(refused, "P4-AUTH-01 exact callback: a percent-encoded path alias exchanged the registered return")
    cells.put("authExactReturn", 1)
    val redirect = URI("https://rapier.website/sync/oauth")
    val registration = CloudflareRegistration("witness-public-client", redirect, listOf("witness.storage", "offline_access"))
    val destination = R2Destination("a".repeat(32), "b".repeat(32), "witness-bucket", "c".repeat(32))
    val workspaceId = "11111111-2222-3333-4444-555555555555"
    fun response(access: String, refresh: String? = "refresh-one", seconds: Int? = 2, scope: String? = "witness.storage offline_access"): ByteArray =
        JSONObject().put("access_token", access).put("token_type", "Bearer").apply {
            refresh?.let { put("refresh_token", it) }; seconds?.let { put("expires_in", it) }; scope?.let { put("scope", it) }
        }.toString().toByteArray()
    fun start(owner: CloudflareAccount) = URI("$redirect?state=${query(owner.begin(registration, destination, true)).getValue("state")}&code=single-use")
    class Store(name: String) : CredentialSlot {
        val file = File(work, name)
        override val monitor = Any()
        var writes = 0; var failWrite = -1; var failFrom = Int.MAX_VALUE; var dropWrite = -1; var committedFailure = -1; var failRemoval = false
        override fun read() = if (file.isFile) file.readBytes() else null
        override fun write(bytes: ByteArray) {
            writes++
            if (writes == failWrite || writes >= failFrom) throw Refusal("STORAGE", "injected store failure")
            if (writes == dropWrite) return
            Durable.JVM.write(file, bytes)
            if (writes == committedFailure) throw Refusal("STORAGE", "injected failure after commit")
        }
        override fun remove() { if (!failRemoval) { file.delete(); Durable.JVM.syncDirectory(work) } }
        fun record() = JSONObject(file.readText())
    }
    class Provider : CloudflareTokenPost {
        val requests = mutableListOf<Pair<String, Map<String, String>>>()
        var answer: (String, Map<String, String>) -> ByteArray = { _, _ -> error("unplanned provider request") }
        override fun post(endpoint: String, form: String): ByteArray {
            val fields = values(form)
            yes(endpoint in setOf(CloudflareOAuthHttp.TOKEN_ENDPOINT, CloudflareOAuthHttp.REVOKE_ENDPOINT) && !fields.containsKey("client_secret"), "credential requests stay at the published public-client doors")
            yes(fields["client_id"] == registration.clientId, "exchange, refresh and revoke retain their original public client")
            requests += endpoint to fields
            return answer(endpoint, fields)
        }
    }
    cell("authCustodyRefresh") {
        val saved = Store("rotation"); val provider = Provider(); var now = 1000L
        fun owner() = CloudflareAccount(saved, provider) { now }
        val returned = start(owner())
        yes(saved.record().getJSONObject("pending").getBoolean("consumed") == false && provider.requests.isEmpty(), "PKCE is saved before browser navigation without sending a credential")
        provider.answer = { endpoint, fields ->
            yes(endpoint == CloudflareOAuthHttp.TOKEN_ENDPOINT && fields["grant_type"] == "authorization_code", "the callback uses the authorization-code grant")
            yes(saved.record().getString("phase") == "issuing" && saved.record().getJSONObject("pending").getBoolean("consumed"), "a restarted callback spends durable PKCE before issuing")
            yes(fields["code_verifier"] == saved.record().getJSONObject("pending").getString("verifier"), "the exchange uses the saved verifier")
            response("access-one")
        }
        yes(owner().complete(returned) == destination, "committed exchange returns only its destination")
        refuses("OAUTH_STATE", "an already exchanged callback after restart") { owner().complete(returned) }
        yes(owner().bearer(destination) == "access-one" && provider.requests.size == 1, "a restarted unexpired grant does not exchange or refresh again")
        for (other in listOf(destination.copy(account = "d".repeat(32)), destination.copy(bucket = "foreign-bucket"), destination.copy(custody = "e".repeat(32)), destination.copy(jurisdiction = "eu"))) {
            refuses("AUTHORITY", "another destination cannot borrow a bearer") { owner().bearer(other) }
        }
        now = 3000
        provider.answer = { _, fields ->
            yes(fields["grant_type"] == "refresh_token" && fields["refresh_token"] == "refresh-one", "refresh reads the original sealed refresh credential")
            yes(saved.record().getBoolean("uncertain"), "refresh records unknown issuance before its request")
            response("access-two", "refresh-two", seconds = 1, scope = null)
        }
        yes(owner().bearer(destination) == "access-two", "a returned refresh rotation commits before use")
        now = 4000
        provider.answer = { _, fields ->
            yes(fields["refresh_token"] == "refresh-two", "the next refresh uses the rotated credential")
            response("access-three", refresh = null, seconds = null, scope = null)
        }
        yes(owner().bearer(destination) == "access-three", "an omitted refresh replacement preserves the current one")
        val count = provider.requests.size; now = 1000_000_000
        yes(owner().bearer(destination) == "access-three" && provider.requests.size == count, "undeclared expiry never invents recurring refreshes")
        provider.answer = { endpoint, _ -> yes(endpoint == CloudflareOAuthHttp.REVOKE_ENDPOINT, "FORGET reaches the revocation door"); ByteArray(0) }
        yes(owner().forget() == CredentialForget(true, 0, false, true), "only confirmed revocation and local removal report completion")
        val revoked = provider.requests.filter { it.first == CloudflareOAuthHttp.REVOKE_ENDPOINT }.map { it.second.getValue("token") }.toSet()
        yes(revoked == setOf("refresh-two", "access-three") && !saved.file.exists(), "the current refresh and every live access token are revoked before custody disappears")
    }
    cell("cloudflareMidSyncRefresh") {
        val saved = Store("mid-sync"); val provider = Provider(); var now = 1000L; var issued = 0
        fun owner() = CloudflareAccount(saved, provider) { now }
        provider.answer = { endpoint, _ ->
            if (endpoint == CloudflareOAuthHttp.TOKEN_ENDPOINT) response("mid-${++issued}", "refresh-$issued", seconds = 1)
            else ByteArray(0)
        }
        owner().complete(start(owner()))
        val requests = mutableListOf<Exchange.Request>()
        var bytes: ByteArray? = null; var revision = ""
        var rejectPage = true; var rejectWrite = true; var rejectReadback = true; var alwaysUnauthorized = false; var failure = 0
        val remote = object : Exchange {
            override fun abort() {}
            override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
                requests += request
                fun answer(status: Int, body: ByteArray = ByteArray(0), tag: String? = null): Exchange.Response {
                    sink.write(body)
                    val headers = if (status in setOf(401, 403)) emptyMap() else mapOf("X-Rapier-Workspace" to workspaceId)
                    return Exchange.Response(status, headers + if (tag == null) emptyMap() else mapOf("ETag" to tag), body.size.toLong())
                }
                if (alwaysUnauthorized) return answer(401)
                if (failure != 0) return answer(failure)
                if (URI(request.url).path == "/health") return answer(200, JSONObject().put("ok", true).put("service", "rapier-cloudflare-sync")
                    .put("version", CloudflareSetup.WORKER_VERSION).put("storage", "sqlite").put("workspaceId", workspaceId).toString().toByteArray())
                yes(request.headers.toMap()["X-Rapier-Workspace"] == workspaceId, "every file request carries the pinned SQLite identity")
                val fields = query(URI(request.url))
                if (fields.containsKey("prefix")) {
                    if (fields["cursor"] == null) {
                        now = 2000L
                        return answer(200, "{\"files\":[{\"path\":\"Notes/One.md\",\"bytes\":1,\"etag\":\"one\"}],\"complete\":false,\"cursor\":\"second\",\"seq\":2}".toByteArray())
                    }
                    yes(fields["cursor"] == "second", "refresh retains the exact page cursor")
                    if (rejectPage) { rejectPage = false; return answer(401) }
                    return answer(200, "{\"files\":[{\"path\":\"Notes/Two.md\",\"bytes\":1,\"etag\":\"two\"}],\"complete\":true,\"seq\":2}".toByteArray())
                }
                return when (request.method) {
                    "PUT" -> {
                        if (rejectWrite) { rejectWrite = false; answer(401) }
                        else if (request.headers.toMap()["If-Match"]?.let { it != revision } == true) answer(412)
                        else { bytes = request.bodyBytes!!.copyOf(); revision = "\"written\""; answer(200, tag = revision) }
                    }
                    "GET" -> if (rejectReadback) { rejectReadback = false; answer(401) }
                        else answer(200, bytes ?: ByteArray(0), revision)
                    else -> error("unexpected ${request.method}")
                }
            }
        }
        val store = CloudflarePlainStore("https://rapier-sync.example.workers.dev", "Notes", workspaceId, { owner().bearer(destination) }, remote,
            { rejected -> owner().bearer(destination, rejected) })
        store.connect()
        yes(store.list("notes").map { it.name } == listOf("One.md", "Two.md") && issued == 3, "clock expiry and an early 401 refresh without losing a listed note")
        val fresh = owner().bearer(destination, "mid-1")
        yes(fresh == "mid-3" && issued == 3, "another request's old rejection reuses the already rotated bearer")
        val exact = "Both devices' words\n".toByteArray()
        yes(store.put("notes", "Keep.md", exact, PlainCondition.IfAbsent) == "\"written\"" && bytes!!.contentEquals(exact), "write and verified readback retain the exact bytes across early expiry")
        yes(issued == 5, "the rejected write and readback each refresh once")
        val puts = requests.filter { it.method == "PUT" }
        yes(puts.size == 2 && puts.all { it.bodyBytes!!.contentEquals(exact) && it.headers.toMap()["If-None-Match"] == "*" }, "the retry carries the same conditional write and complete body")
        val stale = try { store.put("notes", "Keep.md", "other".toByteArray(), PlainCondition.IfRev("\"stale\"")); false } catch (_: PlainConflict) { true }
        yes(stale && bytes!!.contentEquals(exact), "a stale revision never overwrites the other version")
        yes(store.put("notes", "Keep.md", exact, PlainCondition.IfRev(revision)) == revision, "an exact existing revision can be replaced")
        yes(requests.filter { it.method == "PUT" && it.headers.any { (name, _) -> name == "If-Match" } }
            .all { it.headers.toMap()["If-Match"] in setOf("\"stale\"", "\"written\"") }, "conditional HTTP revisions stay quoted")
        for ((status, code) in listOf(503 to "SERVER", 507 to "QUOTA")) {
            failure = status; val before = requests.size
            refuses(code, "provider $status keeps local and remote bytes") { store.put("notes", "Keep.md", exact, PlainCondition.IfRev(revision)) }
            yes(requests.size == before + 1 && bytes!!.contentEquals(exact), "a provider failure is not replayed as a successful write")
        }
        failure = 0; alwaysUnauthorized = true
        val before = requests.size; val beforeIssue = issued
        refuses("AUTH", "a second unauthorized answer stops") { store.get("notes", "Keep.md") }
        yes(requests.size == before + 2 && issued == beforeIssue + 1, "an unauthorized request retries at most once")
        store.close()
        lateinit var paused: CloudflarePlainStore
        paused = CloudflarePlainStore("https://rapier-sync.example.workers.dev", "Notes", workspaceId, { owner().bearer(destination) }, remote,
            { rejected -> paused.pause(); owner().bearer(destination, rejected) })
        val beforePause = requests.size
        refuses("PAUSED", "pausing during refresh stops the admitted request") { paused.get("notes", "Keep.md") }
        yes(requests.size == beforePause + 1, "a refreshed bearer cannot resume an old request after pause")
        paused.close()
        val forgotten = CloudflarePlainStore("https://rapier-sync.example.workers.dev", "Notes", workspaceId, { owner().bearer(destination) }, remote,
            { rejected -> owner().forget(); owner().bearer(destination, rejected) })
        val beforeForget = requests.size
        refuses("AUTH", "Forget during refresh removes transfer authority") { forgotten.get("notes", "Keep.md") }
        yes(requests.size == beforeForget + 1, "Forget prevents a rejected request from being retried")
        forgotten.close()
        refuses("AUTH", "a rejected token cannot resurrect forgotten custody") { owner().bearer(destination, fresh) }
    }
    cell("cloudflareSetupOwnership") {
        val accountId = "b".repeat(32)
        val scriptBase = "/client/v4/accounts/$accountId/workers/scripts/rapier-sync"
        val subPath = "/client/v4/accounts/$accountId/workers/subdomain"
        fun settings(version: String = CloudflareSetup.WORKER_VERSION, owner: String = accountId, bucket: String? = null, script: String? = null): JSONObject {
            val files = JSONObject().put("name", "FILES").put("type", "durable_object_namespace").put("class_name", "CloudflareSyncFiles")
            script?.let { files.put("script_name", it) }
            val rows = mutableListOf(
                JSONObject().put("name", "RAPIER_ACCOUNT_ID").put("type", "plain_text").put("text", owner),
                JSONObject().put("name", "RAPIER_SYNC_WORKER_VERSION").put("type", "plain_text").put("text", version),
                files,
            )
            if (version.toIntOrNull()?.let { it >= CloudflareSetup.SHARDED_WORKER_VERSION } == true)
                rows += JSONObject().put("name", "SHARDS").put("type", "durable_object_namespace").put("class_name", "CloudflareSyncShard")
            return JSONObject().put("bindings", JSONArray(rows).apply { if (bucket != null) put(JSONObject().put("name", "BUCKET").put("type", "r2_bucket").put("bucket_name", bucket)) })
        }
        class SetupRemote(val existing: JSONObject?, val subStatus: Int = 200,
            val subResult: Any? = JSONObject().put("subdomain", "witness")) : Exchange {
            val requests = mutableListOf<Exchange.Request>()
            val deployments = mutableListOf<JSONObject>()
            override fun abort() {}
            override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
                requests += request
                val path = URI(request.url).path
                fun reply(code: Int, result: Any? = JSONObject()): Exchange.Response {
                    val bytes = JSONObject().put("success", code in 200..299).put("result", result ?: JSONObject.NULL).toString().toByteArray()
                    sink.write(bytes)
                    return Exchange.Response(code, emptyMap(), bytes.size.toLong())
                }
                return when {
                    path == "/client/v4/accounts" && request.method == "GET" -> reply(200, JSONArray().put(JSONObject().put("id", accountId)))
                    path == "$scriptBase/settings" && request.method == "GET" -> reply(if (existing == null) 404 else 200, existing)
                    path == subPath && request.method == "GET" -> reply(subStatus, subResult)
                    path == subPath && request.method == "PUT" -> reply(200, JSONObject().put("subdomain", "created-witness"))
                    path == scriptBase && request.method == "PUT" -> {
                        val part = String(request.bodyBytes!!).substringAfter("Content-Type: application/json\r\n\r\n").substringBefore("\r\n--")
                        deployments += JSONObject(part)
                        reply(200)
                    }
                    path == "$scriptBase/subdomain" && request.method == "POST" -> reply(200, JSONObject().put("enabled", true))
                    else -> error("unexpected setup request ${request.method} $path")
                }
            }
        }
        fun setup(remote: SetupRemote, create: Boolean = true) = CloudflareSetup.ensureWorker({ "setup-bearer" }, remote, create)
        val foreign = listOf(
            "unmarked" to JSONObject().put("bindings", JSONArray()),
            "another account" to settings(owner = "a".repeat(32)),
            "R2 binding" to settings(bucket = "rapier-notes"),
            "another bucket" to settings(bucket = "personal-work"),
            "v1 R2" to settings(version = "1", bucket = "rapier-notes"),
            "v2 R2" to settings(version = "2", bucket = "rapier-notes"),
            "v2 marker" to settings(version = "2"),
            "another Worker's Durable Object" to settings(script = "personal-worker"),
            "another Durable Object environment" to settings().apply { getJSONArray("bindings").getJSONObject(2).put("environment", "staging") },
            "another Durable Object dispatch namespace" to settings().apply { getJSONArray("bindings").getJSONObject(2).put("dispatch_namespace", "personal-dispatch") },
            "incomplete metadata" to JSONObject(),
            "logpush enabled" to settings().put("logpush", true),
            "tail consumer attached" to settings().put("tail_consumers", JSONArray().put(JSONObject().put("service", "logger"))),
            "observability enabled" to settings().put("observability", JSONObject().put("enabled", true)),
            "observability logs enabled" to settings().put("observability", JSONObject().put("logs", JSONObject().put("enabled", true))),
        )
        for ((label, state) in foreign) {
            val remote = SetupRemote(state, subStatus = 404)
            val refusal = try { setup(remote); null } catch (error: Refusal) { error.code }
            yes(refusal == "AUTHORITY", "$label Worker must be refused before setup writes; got $refusal, writes=${remote.requests.filter { it.method != "GET" }.map { it.method + " " + URI(it.url).path }}")
            yes(remote.requests.none { it.method != "GET" }, "$label Worker is never replaced or routed, and creates no earlier resources")
            yes(remote.requests.last().url.endsWith("/settings"), "ownership is checked before other setup resources")
        }
        val old = SetupRemote(settings(version = "1", script = "rapier-sync"))
        refuses("AUTHORITY", "v1 cannot be upgraded or migrated into SQLite v3") { setup(old) }
        yes(old.deployments.isEmpty() && old.requests.all { it.method == "GET" }, "old storage remains untouched")
        val current = SetupRemote(settings())
        setup(current); setup(current)
        yes(current.deployments.isEmpty(), "an owned SQLite Worker at this version is reused without replacement")
        val newer = SetupRemote(settings(version = (CloudflareSetup.WORKER_VERSION.toInt() + 1).toString()))
        setup(newer)
        yes(newer.deployments.isEmpty(), "a Worker another device upgraded past this app is current: never refused, downgraded or redeployed")
        val upgraded = SetupRemote(settings(version = "3"))
        setup(upgraded)
        yes(upgraded.deployments.size == 1 && upgraded.deployments.single().getJSONObject("migrations").let {
            it.getString("old_tag") == "v1" && it.getString("new_tag") == "v2" && it.getJSONArray("new_sqlite_classes").length() == 1 &&
                it.getJSONArray("new_sqlite_classes").getString(0) == "CloudflareSyncShard" }, "an owned v3 Worker is upgraded in place and only gains the shard class")
        val upgradedBindings = upgraded.deployments.single().getJSONArray("bindings")
        yes((0 until upgradedBindings.length()).map(upgradedBindings::getJSONObject).single { it.getString("name") == "RAPIER_SYNC_WORKER_VERSION" }.getString("text") == CloudflareSetup.WORKER_VERSION,
            "the upgraded Worker carries this app's version")
        val v3ReadOnly = SetupRemote(settings(version = "3"))
        refuses("NOT_CONFIGURED", "normal sync never upgrades a v3 Worker itself") { setup(v3ReadOnly, false) }
        yes(v3ReadOnly.requests.all { it.method == "GET" }, "a read-only v3 refusal makes no mutation")
        val readOnly = SetupRemote(settings())
        setup(readOnly, false)
        yes(readOnly.requests.all { it.method == "GET" }, "normal sync never deploys or enables a route")
        val oldReadOnly = SetupRemote(settings(version = "1"))
        refuses("AUTHORITY", "normal sync cannot silently upgrade an old Worker") { setup(oldReadOnly, false) }
        yes(oldReadOnly.requests.all { it.method == "GET" }, "read-only v1 refusal preserves the deployment")
        val missing = SetupRemote(null)
        refuses("NOT_CONFIGURED", "normal sync cannot create a missing Worker") { setup(missing, false) }
        yes(missing.requests.all { it.method == "GET" }, "missing Worker refusal makes no mutation")
        val created = SetupRemote(null, subStatus = 404)
        setup(created)
        yes(created.deployments.size == 1 && created.deployments.single().getJSONObject("migrations").getJSONArray("new_sqlite_classes").getString(0) == "CloudflareSyncFiles", "a confirmed missing Worker receives its initial SQLite migration")
        yes(created.requests.indexOfFirst { it.url.endsWith("/settings") } < created.requests.indexOfFirst { it.method != "GET" }, "missing Worker ownership preflight precedes every creation")
        val deployed = created.deployments.single()
        yes(deployed.getString("main_module") == "sync-sqlite-worker.mjs" && deployed.getString("compatibility_date") == "2026-10-13" &&
            deployed.getJSONObject("migrations").getString("new_tag") == "v1", "fresh SQLite provisioning uses the tested AS602 metadata")
        val bindings = deployed.getJSONArray("bindings")
        yes(bindings.length() == 4 && (0 until bindings.length()).map { bindings.getJSONObject(it).getString("name") }.toSet() ==
            setOf("RAPIER_ACCOUNT_ID", "RAPIER_SYNC_WORKER_VERSION", "FILES", "SHARDS") &&
            (0 until bindings.length()).map(bindings::getJSONObject).single { it.getString("name") == "RAPIER_SYNC_WORKER_VERSION" }.getString("text") == CloudflareSetup.WORKER_VERSION,
            "only the exact four current ownership bindings are deployed")
        yes(created.requests.none { URI(it.url).path.contains("/r2/") }, "SQLite setup makes no R2 request")
        val upload = String(created.requests.single { it.method == "PUT" && URI(it.url).path == scriptBase }.bodyBytes!!, Charsets.UTF_8)
        val source = upload.substringAfter("Content-Type: application/javascript+module\r\n\r\n").substringBeforeLast("\r\n--")
        yes(source == CloudflareSetup.WORKER_SOURCE && SyncPolicy.digest(source.toByteArray(Charsets.UTF_8)) ==
            "b68d212c61b2cae892dfdd4e4670eba6a120315bb26e4df87bea9a1f0141f7af", "AS604_CLOUDFLARE_SOURCE_DRIFT: the uploaded Worker is the exact tested AS612 source")

        for ((status, result, code) in listOf(
            Triple(403, JSONObject(), "SCOPE"), Triple(400, JSONObject(), "HTTP"),
            Triple(200, JSONObject(), "RESPONSE"), Triple(200, JSONObject().put("subdomain", "not a subdomain"), "RESPONSE"),
            Triple(200, JSONObject().put("subdomain", 42), "RESPONSE"),
        )) {
            val remote = SetupRemote(settings(), subStatus = status, subResult = result)
            refuses(code, "an unconfirmed account subdomain is never replaced") { setup(remote) }
            yes(remote.requests.all { it.method == "GET" }, "subdomain refusal makes no account or Worker mutation")
        }
        val base = File(work, "plain-binding").apply { mkdirs() }
        val custody = "9".repeat(32); val bindingMonitor = Any()
        val slots = HashMap<String, CredentialSlot>()
        fun slot(name: String): CredentialSlot = slots.getOrPut(name) {
            val disk = Store("plain-binding-" + name)
            object : CredentialSlot {
                override val monitor: Any get() = bindingMonitor
                override fun read() = disk.read()
                override fun write(bytes: ByteArray) = disk.write(bytes)
                override fun remove() = disk.remove()
            }
        }
        val provider = Provider(); var issued = 0
        provider.answer = { endpoint, _ ->
            if (endpoint == CloudflareOAuthHttp.TOKEN_ENDPOINT) response("binding-" + (++issued), seconds = 3600)
            else ByteArray(0)
        }
        val begun = NativeCloudflare.beginPlain(base, "Notes", registration, true, ::slot, provider, custody)
        val owner = NativeCloudflare(base, custody, ::slot, provider)
        owner.credentials.complete(URI("$redirect?state=" + query(begun.second).getValue("state") + "&code=binding-code"))
        val workerRequests = ArrayList<String>(); var remoteWorkspace = workspaceId
        val workerFiles = HashMap<String, ByteArray>()
        fun wire(setupRemote: SetupRemote) = object : Exchange {
            override fun abort() {}
            override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
                if (URI(request.url).host == "api.cloudflare.com") return setupRemote.send(request, sink, maxBytes)
                val uri = URI(request.url)
                workerRequests.add(request.url)
                fun answer(status: Int, bytes: ByteArray, tag: String? = null): Exchange.Response {
                    sink.write(bytes)
                    val headers = mapOf("X-Rapier-Workspace" to remoteWorkspace) + if (tag == null) emptyMap() else mapOf("ETag" to tag)
                    return Exchange.Response(status, headers, bytes.size.toLong())
                }
                if (uri.path == "/health") {
                    yes(request.method == "GET", "health admission is an authenticated read")
                    return answer(200, JSONObject().put("ok", true).put("service", "rapier-cloudflare-sync").put("version", CloudflareSetup.WORKER_VERSION)
                        .put("storage", "sqlite").put("workspaceId", remoteWorkspace).toString().toByteArray())
                }
                if (uri.path == "/workspace/devices") {
                    if (request.method == "POST") {
                        val devKey = "rpk_" + "A".repeat(43)
                        val devObj = JSONObject().put("id", "22222222-2222-4222-8222-222222222222").put("name", "Android phone").put("createdAt", 1000L).put("lastSeen", 1000L)
                        return answer(200, JSONObject().put("device", devObj).put("deviceKey", devKey).toString().toByteArray())
                    }
                    if (request.method == "GET") {
                        val devObj = JSONObject().put("id", "22222222-2222-4222-8222-222222222222").put("name", "Android phone").put("createdAt", 1000L).put("lastSeen", 1000L).put("current", true)
                        return answer(200, JSONObject().put("devices", org.json.JSONArray().put(devObj)).toString().toByteArray())
                    }
                    if (request.method == "DELETE") {
                        return answer(200, JSONObject().put("removed", true).toString().toByteArray())
                    }
                }
                yes(uri.path == "/workspace/files" && request.headers.toMap()["X-Rapier-Workspace"] == workspaceId,
                    "binding admission addresses the pinned workspace")
                val fields = query(uri)
                if (fields.containsKey("prefix")) return answer(200, JSONObject().put("files", JSONArray()).put("complete", true).put("seq", 0).toString().toByteArray())
                val path = fields.getValue("path")
                if (request.method == "GET") return workerFiles[path]?.let { answer(200, it, "\"marker\"") } ?: answer(404, ByteArray(0))
                yes(request.method == "PUT" && request.headers.toMap()["If-None-Match"] == "*" && path !in workerFiles,
                    "explicit first connection creates its internal marker conditionally")
                workerFiles[path] = request.bodyBytes!!.copyOf()
                return answer(200, ByteArray(0), "\"marker\"")
            }
        }
        val grant = owner.credentials.approvedDestination()
        owner.credentials.bearer(grant, owner.bearer(grant))
        val firstRemote = SetupRemote(settings())
        val plainId = NativeCloudflare.approvePlain(base, custody, true, slot = ::slot, http = provider, exchange = { wire(firstRemote) })
        val bindingSlot = slot("cloudflare-plain-binding-" + custody)
        val fixedBinding = bindingSlot.read()!!
        yes(JSONObject(String(fixedBinding)).getString("workspaceId") == workspaceId, "the proved SQLite identity is sealed before public approval")
        val replacementRemote = SetupRemote(settings(), subResult = JSONObject().put("subdomain", "replacement"))
        fun reapprove(account: String? = null) = NativeCloudflare.approvePlain(base, custody, true, account, ::slot, provider,
            { wire(replacementRemote) })
        yes(reapprove() == plainId, "a rebuilt native Cloudflare owner retains its approved plain ID")
        yes(replacementRemote.requests.isEmpty() && bindingSlot.read()!!.contentEquals(fixedBinding), "AS604_CLOUDFLARE_BINDING_RETARGET")
        val beforeRefusal = workerRequests.size
        val changedAccount = runCatching { reapprove("a".repeat(32)) }.exceptionOrNull()
        yes(changedAccount is Refusal && changedAccount.code == "AUTHORITY", "another Cloudflare account cannot reuse a published ID")
        yes(workerRequests.size == beforeRefusal && replacementRemote.requests.isEmpty(), "account refusal precedes setup or data requests")
        slot("cloudflare-plain-folder-" + custody).write("Other".toByteArray())
        refuses("AUTHORITY", "a sealed folder change cannot retarget a published Cloudflare ID") { reapprove() }
        slot("cloudflare-plain-folder-" + custody).write("Notes".toByteArray())
        yes(issued == 2 && reapprove() == plainId && bindingSlot.read()!!.contentEquals(fixedBinding), "token refresh preserves Cloudflare destination identity")
        yes(workerRequests.all { URI(it).host == "rapier-sync.witness.workers.dev" && URI(it).path in setOf("/health", "/workspace/files", "/workspace/devices") },
            "existing Cloudflare custody never follows a changed workers.dev discovery")
        remoteWorkspace = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
        refuses("AUTHORITY", "same URL with fresh SQLite storage cannot reuse the old connection") { reapprove() }
        val reopened = NativeCloudflare.openPlain(base, PlainDestinations(File(base, "plain")).resolve(plainId), ::slot,
            { wire(replacementRemote) })
        refuses("AUTHORITY", "a replacement workspace's 404 is not an absent old file") { reopened.get("notes", "Missing.md") }
        reopened.close()
        yes(bindingSlot.read()!!.contentEquals(fixedBinding), "replacement storage cannot change the saved workspace identity")
        remoteWorkspace = workspaceId

        bindingSlot.remove()
        val missingBinding = runCatching { reapprove() }.exceptionOrNull()
        yes(missingBinding is Refusal && missingBinding.code == "CREDENTIAL", "AS604_CLOUDFLARE_MISSING_BINDING_REBIND")
        yes(bindingSlot.read() == null && replacementRemote.requests.isEmpty(), "missing prior binding cannot be replaced behind an exposed ID")
        bindingSlot.write("damaged fixture".toByteArray())
        refuses("CREDENTIAL", "corrupt prior binding cannot be replaced") { reapprove() }
        yes(String(bindingSlot.read()!!) == "damaged fixture", "corrupt Cloudflare binding remains untouched")
        bindingSlot.write(JSONObject(String(fixedBinding)).put("schema", 1).apply { remove("workspaceId") }.toString().toByteArray())
        refuses("CREDENTIAL", "old bindings without a proved SQLite identity are not migrated") { reapprove() }
        bindingSlot.write(fixedBinding)
        yes(reapprove() == plainId, "the exact prior binding remains admissible after reconstruction")
    }
    cell("cloudflareWorkspaceIdentity") {
        val resource = "https://rapier-sync.identity.workers.dev"
        val replacement = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
        var status = 404; var responseId: String? = workspaceId
        var health = JSONObject().put("ok", true).put("service", "rapier-cloudflare-sync").put("version", CloudflareSetup.WORKER_VERSION)
            .put("storage", "sqlite").put("workspaceId", workspaceId)
        val requests = ArrayList<Exchange.Request>()
        val remote = object : Exchange {
            override fun abort() {}
            override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
                requests += request
                yes(request.headers.toMap()["Authorization"] == "Bearer identity-bearer", "health and file calls use the existing native bearer")
                val isHealth = URI(request.url).path == "/health"
                if (!isHealth) yes(request.headers.toMap()["X-Rapier-Workspace"] == workspaceId, "all file methods send the pinned UUID")
                val bytes = if (isHealth) health.toString().toByteArray() else ByteArray(0)
                sink.write(bytes)
                return Exchange.Response(if (isHealth) 200 else status,
                    responseId?.let { mapOf("X-Rapier-Workspace" to it) } ?: emptyMap(), bytes.size.toLong())
            }
        }
        val store = CloudflarePlainStore(resource, "Notes", workspaceId, { "identity-bearer" }, remote)
        yes(CloudflareSetup.workspaceIdentity(resource, { "identity-bearer" }, remote) == workspaceId, "authenticated health proves the exact SQLite identity")
        responseId = replacement
        for (code in listOf(200, 404, 409, 412, 500, 507)) {
            status = code
            refuses("AUTHORITY", "AS604_CLOUDFLARE_UUID_$code") { store.get("notes", "Keep.md") }
        }
        status = 409
        refuses("AUTHORITY", "a mismatched PUT response is a connection hold, never a file conflict") {
            store.put("notes", "Keep.md", "exact".toByteArray(), PlainCondition.IfRev("\"base\""))
        }
        status = 412
        refuses("AUTHORITY", "a mismatched DELETE response is checked before stale-file status") {
            store.remove("notes", "Keep.md", "\"base\"")
        }
        responseId = null; status = 404
        refuses("AUTHORITY", "a missing identity on 404 cannot prove absence") { store.get("notes", "Missing.md") }
        responseId = workspaceId
        yes(store.get("notes", "Missing.md") == null, "the pinned workspace may confirm an absent file")
        status = 412
        yes(runCatching { store.put("notes", "Keep.md", "exact".toByteArray(), PlainCondition.IfRev("\"base\"")) }.exceptionOrNull() is PlainConflict,
            "only a file conflict from the pinned workspace becomes PlainConflict")
        yes(requests.filter { it.method in setOf("PUT", "DELETE") }.all { it.headers.toMap()["If-Match"] == "\"base\"" },
            "all conditional mutation headers retain quoted revisions")
        responseId = null; status = 401
        refuses("AUTH", "authentication may refuse before the workspace supplies an identity") { store.get("notes", "Keep.md") }
        responseId = workspaceId
        val valid = health.toString()
        for ((field, value) in listOf("version" to "2", "storage" to "r2", "service" to "other", "workspaceId" to "not-a-uuid")) {
            health = JSONObject(valid).put(field, value)
            refuses("AUTHORITY", "AS604_CLOUDFLARE_HEALTH_IDENTITY_$field") {
                CloudflareSetup.workspaceIdentity(resource, { "identity-bearer" }, remote)
            }
        }
        health = JSONObject(valid); responseId = replacement
        refuses("AUTHORITY", "health JSON and receipt must identify the same database") { CloudflareSetup.workspaceIdentity(resource, { "identity-bearer" }, remote) }
        responseId = null
        refuses("AUTHORITY", "health requires a workspace receipt") { CloudflareSetup.workspaceIdentity(resource, { "identity-bearer" }, remote) }
        store.close()
    }
    cell("cloudflareAccountPages") {
        val first = "a".repeat(32); val second = "b".repeat(32)
        fun page(id: Any, at: Int, count: Int = 2) = JSONObject().put("success", true)
            .put("result", JSONArray().put(JSONObject().put("id", id)))
            .put("result_info", JSONObject().put("page", at).put("per_page", 1).put("total_count", count).put("total_pages", 2))
        fun remote(pages: List<JSONObject>, requested: MutableList<Int>) = object : Exchange {
            override fun abort() {}
            override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
                yes(request.method == "GET" && URI(request.url).path == "/client/v4/accounts", "incomplete discovery cannot reach a setup mutation")
                val at = query(URI(request.url))["page"]?.toInt() ?: 1
                requested += at
                val bytes = pages[at - 1].toString().toByteArray(); sink.write(bytes)
                return Exchange.Response(200, emptyMap(), bytes.size.toLong())
            }
        }
        val requested = ArrayList<Int>()
        val accounts = CloudflareSetup.listAccounts({ "setup-bearer" }, remote(listOf(page(first, 1), page(second, 2)), requested))
        yes(requested == listOf(1, 2) && accounts.map { it.id } == listOf(first, second), "account selection receives every validated page")
        val invalid = listOf(
            listOf(page(first, 1), page(first, 2)),
            listOf(page(first, 1), page(second, 2, 3)),
            listOf(page(first, 2)),
            listOf(page(42, 1)),
            listOf(page(first, 1).apply { getJSONObject("result_info").put("per_page", "1") }),
        )
        for (pages in invalid) refuses("RESPONSE", "malformed, repeated or incomplete accounts refuse before setup") {
            CloudflareSetup.ensureWorker({ "setup-bearer" }, remote(pages, ArrayList()), requestedAccountId = first)
        }
    }
    cell("scopeAuthority") {
        val saved = Store("scopes"); val provider = Provider(); val owner = CloudflareAccount(saved, provider) { 1000 }
        refuses("CONSENT", "account-wide consent is not inferred from a bucket") { owner.begin(registration, destination, false) }
        yes(provider.requests.isEmpty() && !saved.file.exists(), "refused consent saves and sends nothing")
        refuses("NOT_CONFIGURED", "unknown colon-delimited scope") { CloudflareRegistration("client", redirect, listOf("storage:write")) }
        val returned = start(owner)
        provider.answer = { endpoint, _ -> if (endpoint == CloudflareOAuthHttp.TOKEN_ENDPOINT) response("scope-access") else ByteArray(0) }
        owner.complete(returned)
        val scope = owner.scope()
        yes(scope.accountWide && scope.reportedByProvider && scope.granted == registration.scopes, "native consent evidence retains granted scope and account-wide authority")
        owner.forget()
        for ((name, granted) in listOf("wider" to "witness.storage offline_access unrelated.admin", "narrower" to "offline_access")) {
            val other = Store(name); val o = CloudflareAccount(other, provider) { 1000 }; val cb = start(o)
            provider.answer = { endpoint, _ -> if (endpoint == CloudflareOAuthHttp.TOKEN_ENDPOINT) response("$name-access", scope = granted) else ByteArray(0) }
            refuses("OAUTH_SCOPE", "$name scope cannot enable transfers") { o.complete(cb) }
            yes(!other.file.exists(), "$name scope drains issued credentials instead of abandoning them")
        }
        refuses("AUTHORITY", "a credential endpoint cannot be replaced") { CloudflareOAuthHttp().post("https://foreign.invalid/token", "client_id=fixture") }
    }
    cell("revokePending") {
        val saved = Store("pending-revoke"); val provider = Provider(); fun owner() = CloudflareAccount(saved, provider) { 1000 }
        provider.answer = { _, _ -> response("pending-access") }
        owner().complete(start(owner()))
        provider.answer = { _, fields -> if (fields["token_type_hint"] == "refresh_token") throw Refusal("OAUTH_NETWORK", "unconfirmed") else ByteArray(0) }
        yes(owner().forget() == CredentialForget(false, 1, false, false), "a failed provider revoke is pending, never successful sign-out")
        yes(saved.record().getString("phase") == "revoking" && saved.record().getString("refresh") == "refresh-one", "failed removal keeps sealed retryable credentials")
        refuses("OAUTH_CUSTODY", "pending revocation after process restart blocks transfers") { owner().bearer(destination) }
        refuses("OAUTH_CUSTODY", "a pending grant cannot be overwritten by a new registration") { start(owner()) }
        provider.answer = { _, _ -> ByteArray(0) }
        yes(owner().forget().revoked && !saved.file.exists(), "FORGET after restart retries the retained credential and completes")
        val local = Store("failed-local-removal"); val p = Provider(); val o = CloudflareAccount(local, p) { 1000 }
        p.answer = { endpoint, _ -> if (endpoint == CloudflareOAuthHttp.TOKEN_ENDPOINT) response("local-access") else ByteArray(0) }
        o.complete(start(o)); local.failRemoval = true
        refuses("STORAGE", "unconfirmed local removal is not a completed Forget") { o.forget() }
        yes(local.record().getString("phase") == "revoking", "local-removal failure preserves the admission stop")
        local.failRemoval = false
        yes(o.forget().localRemoved, "local removal remains retryable without another sign-in")
    }
    cell("authInterruptedIssuance") {
        val saved = Store("lost-exchange"); val provider = Provider(); fun owner() = CloudflareAccount(saved, provider) { 1000 }
        val returned = start(owner())
        provider.answer = { _, _ -> throw Refusal("OAUTH_NETWORK", "provider may have issued") }
        refuses("OAUTH_NETWORK", "lost token response") { owner().complete(returned) }
        refuses("OAUTH_STATE", "lost issuance cannot replay the authorization code") { owner().complete(returned) }
        val forgotten = owner().forget()
        yes(!forgotten.revoked && forgotten.providerActionRequired && !forgotten.localRemoved && saved.file.exists(), "unknown issuance survives restart and needs provider-side access removal")
        val before = Store("write-before-request"); val p = Provider(); val a = CloudflareAccount(before, p) { 1000 }; val cb = start(a)
        before.failWrite = 2
        refuses("STORAGE", "failure to persist consumption must stop exchange") { a.complete(cb) }
        yes(p.requests.isEmpty(), "no issuance happens until the one-shot marker commits")
        val dropped = Store("dropped-write"); val droppedProvider = Provider(); val droppedOwner = CloudflareAccount(dropped, droppedProvider) { 1000 }; val droppedCallback = start(droppedOwner)
        droppedProvider.answer = { _, _ -> response("dropped-access") }
        dropped.dropWrite = 2
        refuses("STORAGE", "a silently dropped consumed marker must stop issuance") { droppedOwner.complete(droppedCallback) }
        yes(droppedProvider.requests.isEmpty(), "readback catches storage APIs that silently failed a write")
        val after = Store("write-after-response"); val q = Provider(); val b = CloudflareAccount(after, q) { 1000 }; val cb2 = start(b)
        q.answer = { endpoint, _ -> if (endpoint == CloudflareOAuthHttp.TOKEN_ENDPOINT) response("unsaved-access") else ByteArray(0) }
        after.failWrite = 3
        refuses("STORAGE", "failure to save issued authority must stop admission") { b.complete(cb2) }
        yes(q.requests.count { it.first == CloudflareOAuthHttp.REVOKE_ENDPOINT } == 2, "newly issued unsaved tokens are drained on storage failure")
        yes(after.record().getBoolean("uncertain"), "the durable marker never claims a lost issuance was saved or revoked")
        refuses("OAUTH_CUSTODY", "an interrupted grant is not runtime authority") { CloudflareAccount(after, q) { 1000 }.bearer(destination) }
        val committed = Store("committed-then-failed"); val committedProvider = Provider(); val committedOwner = CloudflareAccount(committed, committedProvider) { 1000 }; val committedCallback = start(committedOwner)
        committedProvider.answer = { endpoint, _ -> if (endpoint == CloudflareOAuthHttp.TOKEN_ENDPOINT) response("committed-access") else throw Refusal("OAUTH_NETWORK", "removal unconfirmed") }
        committed.committedFailure = 3
        refuses("STORAGE", "a store that committed then threw cannot leave admission active") { committedOwner.complete(committedCallback) }
        refuses("OAUTH_CUSTODY", "a committed-then-failed issuance stays blocked after restart") { CloudflareAccount(committed, committedProvider) { 1000 }.bearer(destination) }
        yes(committed.record().getString("phase") == "revoking", "issued tokens stay in retryable stopped custody after an ambiguous commit")
        val persistent = Store("persistent-write-failure"); val persistentProvider = Provider(); val persistentOwner = CloudflareAccount(persistent, persistentProvider) { 1000 }; val persistentCallback = start(persistentOwner)
        persistentProvider.answer = { endpoint, _ -> if (endpoint == CloudflareOAuthHttp.TOKEN_ENDPOINT) response("recoverable-access") else throw Refusal("OAUTH_NETWORK", "removal unconfirmed") }
        persistent.committedFailure = 3; persistent.failFrom = 4
        refuses("STORAGE", "persistent storage failure never reports a committed sign-in") { persistentOwner.complete(persistentCallback) }
        yes(persistent.record().getString("phase") == "active" && persistent.record().getString("refresh") == "refresh-one", "a commit-then-error followed by permanent failure retains the complete authorized grant; durable stopping cannot be claimed")
        refuses("STORAGE", "Forget without a durable admission stop cannot claim revocation") { CloudflareAccount(persistent, persistentProvider) { 1000 }.forget() }
        yes(persistent.file.exists(), "persistent failure keeps provider custody recoverable")
        val malformed = Store("corrupt-custody"); malformed.file.writeText("unreadable sealed payload double")
        refuses("CREDENTIAL", "begin over unreadable custody says to forget it") { CloudflareAccount(malformed, q).begin(registration, destination, true) }
        yes(malformed.file.readText() == "unreadable sealed payload double", "begin leaves unreadable custody for Forget")
        val unreadable = CloudflareAccount(malformed, q).forget()
        yes(!unreadable.revoked && unreadable.providerActionRequired && unreadable.localRemoved && !malformed.file.exists(), "a damaged grant is removed, never under a success result")
        val again = CloudflareAccount(malformed, Provider()); again.begin(registration, destination, true)
        yes(again.status().phase == CloudflarePhase.WAITING, "a new sign-in starts after Forget")
    }
    cell("authRefreshForgetRace") {
        val saved = Store("race"); val provider = Provider(); var now = 1000L
        fun owner() = CloudflareAccount(saved, provider) { now }
        provider.answer = { _, _ -> response("race-access") }
        owner().complete(start(owner())); now = 3000
        val issuing = CountDownLatch(1); val reply = CountDownLatch(1); val forgetting = CountDownLatch(1)
        val pool = Executors.newFixedThreadPool(2)
        try {
            provider.answer = { endpoint, _ ->
                if (endpoint == CloudflareOAuthHttp.TOKEN_ENDPOINT) {
                    issuing.countDown(); check(reply.await(10, TimeUnit.SECONDS)); response("late-access", "late-refresh")
                } else ByteArray(0)
            }
            val refresh = pool.submit<String> { owner().bearer(destination) }
            check(issuing.await(10, TimeUnit.SECONDS))
            val forget = pool.submit<CredentialForget> { forgetting.countDown(); owner().forget() }
            check(forgetting.await(10, TimeUnit.SECONDS))
            try { forget.get(100, TimeUnit.MILLISECONDS) } catch (_: TimeoutException) { }
            reply.countDown()
            yes(refresh.get(10, TimeUnit.SECONDS) == "late-access" && forget.get(10, TimeUnit.SECONDS).revoked, "FORGET waits for outstanding refresh custody and drains its response")
            val revoked = provider.requests.filter { it.first == CloudflareOAuthHttp.REVOKE_ENDPOINT }.map { it.second["token"] }.toSet()
            yes(revoked.containsAll(setOf("late-access", "late-refresh")) && !saved.file.exists(), "a late rotation cannot recreate credentials after Forget finishes")
        } finally { reply.countDown(); pool.shutdownNow() }
    }
    cell("revokeExternalAction") {
        var removed = 0
        for (provider in listOf("s3", "webdav")) {
            val outcome = forgetStaticProvider(provider) { removed++ }
            yes(outcome.localRemoved && !outcome.revoked && outcome.providerActionRequired, "$provider local forgetting leaves explicit provider revocation work")
        }
        refuses("AUTHORITY", "OAuth cannot masquerade as a locally forgotten static key") { forgetStaticProvider("cloudflare") { removed++ } }
        yes(removed == 2, "only the selected static provider's local custody is removed")
    }
    cell("authHttpBoundary") {
        val door = OAuthHttpsDoor()
        URL.setURLStreamHandlerFactory { protocol -> if (protocol == "https") door else null }
        val oldFollow = HttpURLConnection.getFollowRedirects()
        HttpURLConnection.setFollowRedirects(true)
        val http = CloudflareOAuthHttp()
        fun clean(connection: OAuthHttpsConnection, label: String) {
            yes(connection.disconnected && connection.outputClosed && (!connection.inputOpened || connection.inputClosed), "$label closes every opened stream and disconnects")
        }
        fun fault(reply: OAuthHttpReply, expected: String, label: String) {
            door.replies.add(reply)
            val opened = door.opened.size
            val failure = try { http.post(CloudflareOAuthHttp.TOKEN_ENDPOINT, "client_id=public-fixture"); null } catch (error: Refusal) { error }
            yes(failure?.code == expected, "$label: complete credential request must refuse as $expected")
            yes(failure!!.message?.contains("private provider echo") == false && failure.message?.contains("foreign.invalid") == false, "$label does not surface a provider body, location or exception")
            yes(door.opened.size == opened + 1, "$label performs no credential retry or second connection")
            clean(door.opened.last(), label)
        }
        try {
            val owner = CloudflareAccount(Store("http-owner"), http) { 1000 }
            val returned = start(owner)
            door.replies.add(OAuthHttpReply(bytes = response("http-access")))
            yes(owner.complete(returned) == destination, "the native custody owner executes the production HTTP token transport")
            val tokenPost = door.opened.single()
            val fields = values(tokenPost.sent.toString("UTF-8"))
            yes(tokenPost.url.toString() == CloudflareOAuthHttp.TOKEN_ENDPOINT && tokenPost.requestMethod == "POST" && tokenPost.doOutput && !tokenPost.useCaches, "credential exchange sends a noncached POST only to the pinned token door")
            yes(fields.keys == setOf("grant_type", "client_id", "code", "redirect_uri", "code_verifier") && fields["client_id"] == registration.clientId && fields["redirect_uri"] == redirect.toString() && fields["grant_type"] == "authorization_code", "the HTTP body is exactly the public-client PKCE form with no secret or bearer header")
            yes(tokenPost.sentHeaders == mapOf("content-type" to "application/x-www-form-urlencoded", "accept" to "application/json", "accept-encoding" to "identity") && tokenPost.requestLength == tokenPost.sent.size(), "token headers and declared request length match the exact form bytes")
            yes(tokenPost.connectTimeout > 0 && tokenPost.readTimeout > 0, "credential sockets never inherit unbounded connection/read waits")
            clean(tokenPost, "token success")
            door.replies.add(OAuthHttpReply(status = 204)); door.replies.add(OAuthHttpReply(status = 204))
            yes(owner.forget().revoked, "FORGET executes real HTTP revoke posts through the same pinned transport")
            val revoked = door.opened.drop(1)
            yes(revoked.size == 2 && revoked.all { it.url.toString() == CloudflareOAuthHttp.REVOKE_ENDPOINT && it.requestMethod == "POST" }, "both retained credentials reach only the provider revocation door")
            yes(revoked.map { values(it.sent.toString("UTF-8"))["token_type_hint"] }.toSet() == setOf("refresh_token", "access_token") && revoked.all { values(it.sent.toString("UTF-8")).keys == setOf("client_id", "token", "token_type_hint") }, "revocation sends only public client, token and its exact type hint")
            revoked.forEach { clean(it, "revoke success") }

            val before = door.opened.size
            for (endpoint in listOf("https://foreign.invalid/token", "http://dash.cloudflare.com/oauth2/token", CloudflareOAuthHttp.TOKEN_ENDPOINT + "?redirect=foreign")) {
                refuses("AUTHORITY", "an altered credential endpoint") { http.post(endpoint, "client_id=public-fixture") }
            }
            refuses("SIZE", "an oversized credential request") { http.post(CloudflareOAuthHttp.TOKEN_ENDPOINT, "x".repeat(64 * 1024 + 1)) }
            yes(door.opened.size == before, "endpoint/request admission refuses before opening any connection")
            fault(OAuthHttpReply(status = 302, bytes = "private provider echo".toByteArray(), location = "https://foreign.invalid/?private-provider-token"), "OAUTH_PROVIDER", "a credential redirect")
            yes(!door.opened.last().followed && !door.opened.last().inputOpened && !door.opened.last().errorBodyOpened, "redirect authority/body is neither followed nor read")
            fault(OAuthHttpReply(status = 403, bytes = "private provider echo".toByteArray(), location = "https://foreign.invalid/"), "OAUTH_PROVIDER", "a provider refusal")
            yes(!door.opened.last().inputOpened && !door.opened.last().errorBodyOpened, "a provider failure body never enters token custody")
            fault(OAuthHttpReply(length = 64 * 1024 + 1L), "OAUTH_RESPONSE", "an excessive declared response")
            yes(!door.opened.last().inputOpened, "a declared oversized body is refused before reading")
            fault(OAuthHttpReply(bytes = ByteArray(64 * 1024 + 1), length = -1), "OAUTH_RESPONSE", "an excessive streamed response")
            fault(OAuthHttpReply(bytes = ByteArray(3), encoding = "gzip"), "OAUTH_RESPONSE", "an encoded credential response")
            yes(!door.opened.last().inputOpened, "an encoded body cannot bypass the complete-response budget")
            fault(OAuthHttpReply(bytes = ByteArray(3), length = 4), "OAUTH_RESPONSE", "a truncated credential response")
            fault(OAuthHttpReply(bytes = ByteArray(4), length = 3), "OAUTH_RESPONSE", "a credential response exceeding its declaration")
            fault(OAuthHttpReply(failWrite = true), "OAUTH_NETWORK", "a failed credential write")
            fault(OAuthHttpReply(bytes = ByteArray(3), failRead = true), "OAUTH_NETWORK", "a failed credential read")
            val exact = ByteArray(64 * 1024) { (it % 251).toByte() }
            door.replies.add(OAuthHttpReply(bytes = exact, length = -1))
            yes(http.post(CloudflareOAuthHttp.TOKEN_ENDPOINT, "client_id=public-fixture").contentEquals(exact), "a complete admitted response arrives byte for byte without truncation")
            clean(door.opened.last(), "complete response")
            yes(door.replies.isEmpty(), "every connection response was consumed by exactly its planned request")
        } finally { HttpURLConnection.setFollowRedirects(oldFollow) }
    }
    return JSONObject().put("checks", checks).put("counts", cells).put("cells", org.json.JSONArray(cells.keySet().sorted()))
}

fun main(args: Array<String>) { println(nativeOAuthCases(File(args.single()))) }
