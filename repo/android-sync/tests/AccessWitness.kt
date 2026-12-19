package app.rapier.sync

import java.io.OutputStream
import java.net.URI
import java.net.URLDecoder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONArray
import org.json.JSONObject

private const val RESOURCE = "https://workspace.example"
private const val SERVER = "https://team.cloudflareaccess.com"
private val REDIRECT = AccessProtocol.REDIRECT
private fun fields(text: String) = text.split('&').associate { val p = it.split('=', limit = 2); URLDecoder.decode(p[0], "UTF-8") to URLDecoder.decode(p.getOrElse(1) { "" }, "UTF-8") }
private class Slot : CredentialSlot {
    override val monitor = Any(); var bytes: ByteArray? = null; var fail = false; var committedFailure = false; var removeFailure = false; var removals = 0; var afterRemove: (() -> Unit)? = null
    override fun read() = bytes?.copyOf()
    override fun write(bytes: ByteArray) { if (fail) throw IllegalStateException("test storage"); this.bytes = bytes.copyOf(); if (committedFailure) throw IllegalStateException("test post-write failure") }
    override fun remove() { removals++; if (fail) throw IllegalStateException("test storage"); bytes = null; if (removeFailure) throw IllegalStateException("test removal durability"); afterRemove?.invoke() }
}
private fun metadata(issuer: String = SERVER) = JSONObject().put("issuer", issuer)
    .put("authorization_endpoint", "$SERVER/cdn-cgi/access/oauth/authorization").put("token_endpoint", "$SERVER/cdn-cgi/access/oauth/token")
    .put("revocation_endpoint", "$SERVER/cdn-cgi/access/oauth/revoke").put("registration_endpoint", "$SERVER/cdn-cgi/access/oauth/registration")
    .put("token_endpoint_auth_methods_supported", JSONArray(listOf("none"))).put("grant_types_supported", JSONArray(listOf("authorization_code", "refresh_token")))
    .put("response_types_supported", JSONArray(listOf("code"))).put("code_challenge_methods_supported", JSONArray(listOf("S256")))
private fun grant(access: String = "opaque-access", refresh: String = "opaque-refresh") = JSONObject().put("access_token", access).put("refresh_token", refresh)
    .put("resource", "$RESOURCE/").put("token_type", "Bearer").put("expires_in", 900).put("scope", "")
private class OAuth : Exchange {
    val calls = mutableListOf<Exchange.Request>(); var metadata = metadata(); var token = grant(); var revoke = true
    var afterToken: (() -> Unit)? = null
    override fun abort() {}
    override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
        request.admission?.invoke(); calls += request
        check(request.headers.none { it.first.equals("Authorization", true) || it.first.equals("Cookie", true) || it.first.equals("Cf-Access-Token", true) })
        val result = when (request.url) {
            "$RESOURCE/.well-known/cloudflare-access-protected-resource/" -> JSONObject().put("protected", true).put("resource", RESOURCE).put("authorization_servers", JSONArray(listOf(SERVER)))
            "$SERVER/.well-known/oauth-authorization-server" -> metadata
            "$SERVER/cdn-cgi/access/oauth/registration" -> {
                val body = JSONObject(String(request.bodyBytes!!)); check(body.getString("resource") == RESOURCE && body.getString("token_endpoint_auth_method") == "none")
                JSONObject(body.toString()).put("client_id", "public-client")
            }
            "$SERVER/cdn-cgi/access/oauth/token" -> {
                val form = fields(String(request.bodyBytes!!)); check(form["resource"] == RESOURCE && form["client_id"] == "public-client" && "scope" !in form && "client_secret" !in form)
                afterToken?.invoke(); token
            }
            "$SERVER/cdn-cgi/access/oauth/revoke" -> {
                val form = fields(String(request.bodyBytes!!)); check(form["client_id"] == "public-client" && form["token_type_hint"] in setOf("access_token", "refresh_token") && "resource" !in form)
                if (!revoke) return Exchange.Response(503, emptyMap(), 0)
                JSONObject()
            }
            else -> error("unexpected credential endpoint")
        }
        val bytes = result.toString().toByteArray(); check(bytes.size <= maxBytes); sink.write(bytes)
        return Exchange.Response(200, mapOf("Content-Length" to bytes.size.toString()), bytes.size.toLong())
    }
}
private class World {
    val slot = Slot(); val oauth = OAuth(); var now = 1000000L
    fun owner(qualified: Boolean = true) = AccessAccount(slot, oauth, REDIRECT, qualified) { now }
    val account = owner()
    fun start(): String { account.selectWorkspace(RESOURCE); val address = account.signIn(); val q = fields(address.rawQuery); check(q["resource"] == RESOURCE && "scope" !in q && q["code_challenge_method"] == "S256"); return q.getValue("state") }
    fun callback(state: String, issuer: String = oauth.metadata.getString("issuer")) = REDIRECT.toString() + "?" + AccessProtocol.form("state" to state, "code" to "one-shot-code", "iss" to issuer)
    fun signed() { account.finishSignIn(callback(start())); check(account.bearer(RESOURCE) == "opaque-access") }
}
private class Files : Exchange {
    val calls = mutableListOf<Exchange.Request>(); var saved: ByteArray? = null; var revision = "one"; var corrupt = false; var held: ByteArray? = null
    var list: JSONObject? = null; var afterPut: (() -> Unit)? = null; var responseStatus: Int? = null
    override fun abort() {}
    override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
        request.admission?.invoke(); calls += request
        val uri = URI(request.url); check(uri.scheme + "://" + uri.host == RESOURCE)
        val headers = request.headers.toMap(); check(headers["Authorization"] == "Bearer opaque-access")
        check(headers.keys.all { it in setOf("Authorization", "Content-Type", "If-Match", "If-None-Match") })
        check(uri.path == "/workspace/files"); val query = fields(uri.rawQuery)
        var status = 200; var extra = emptyMap<String, String>()
        val bytes = if (query.containsKey("prefix")) {
            check(request.method == "GET" && query["prefix"] == "notes/")
            (list ?: JSONObject().put("files", JSONArray().also { if (saved != null) it.put(JSONObject().put("path", "notes/a.md").put("bytes", saved!!.size).put("etag", revision)) }).put("complete", true)).toString().toByteArray()
        } else {
            check(query["path"] == "notes/a.md")
            when (request.method) {
                "PUT" -> if (headers["If-None-Match"] == "*" && saved != null || headers["If-Match"] != null && headers["If-Match"] != "\"$revision\"") status = 412
                    else { saved = request.bodyBytes!!.copyOf(); revision += "x"; afterPut?.invoke() }
                "DELETE" -> status = when { saved == null -> 404; headers["If-Match"] != "\"$revision\"" -> 412; else -> { held = saved; saved = null; 204 } }
            }
            if (status == 200) { if (saved == null) status = 404 else extra = mapOf("ETag" to "\"$revision\"", "Content-Length" to saved!!.size.toString()) }
            if (request.method == "GET" && saved != null) if (corrupt) ByteArray(saved!!.size) else saved!!.copyOf() else ByteArray(0)
        }
        check(bytes.size <= maxBytes); sink.write(bytes)
        return Exchange.Response(responseStatus ?: status, extra, bytes.size.toLong())
    }
}

fun main() {
    var count = 0
    fun cell(name: String, action: () -> Unit) { action(); count++; System.err.println("PASS access $name") }
    fun refuses(action: () -> Unit) { var refused = false; try { action() } catch (_: Refusal) { refused = true }; check(refused) }
    cell("default off sends nothing") { val w = World(); refuses { w.owner(false).selectWorkspace(RESOURCE) }; check(w.oauth.calls.isEmpty()) }
    cell("finite origin and issuer normalization") {
        check(AccessProtocol.origin("$RESOURCE/", true) == RESOURCE)
        for (bad in listOf("$RESOURCE/path", "$RESOURCE?x", "$RESOURCE#x", "https://user@workspace.example", "https://workspace.example:443", "HTTPS://workspace.example")) refuses { AccessProtocol.origin(bad, true) }
        for (issuer in listOf(SERVER, "$SERVER/", "team.cloudflareaccess.com")) check(AccessProtocol.authorizationServer(RESOURCE, SERVER, metadata(issuer)).issuerIdentifier == issuer)
        for (issuer in listOf("other.cloudflareaccess.com", "http://team.cloudflareaccess.com", "$SERVER/path")) refuses { AccessProtocol.authorizationServer(RESOURCE, SERVER, metadata(issuer)) }
    }
    cell("endpoint and grant contract fail closed") {
        val binding = AccessProtocol.authorizationServer(RESOURCE, SERVER, metadata())
        refuses { AccessProtocol.authorizationServer(RESOURCE, SERVER, metadata().put("token_endpoint", "https://foreign.example/token")) }
        for (mutate in listOf<(JSONObject) -> Unit>({it.put("scope", "account:read")}, {it.put("resource", "https://other.example")}, {it.remove("resource")}, {it.put("expires_in", 1.5)}, {it.put("expires_in", 0)}, {it.put("token_type", "Basic")}, {it.put("id_token", "not-used")})) {
            val value = grant(); mutate(value); refuses { AccessProtocol.grant(value, binding, 0) }
        }
        val empty = grant(); empty.remove("scope"); empty.remove("refresh_token"); check(AccessProtocol.grant(empty, binding, 0).refresh == null)
        refuses { PkceSession.begin("public", REDIRECT, emptyList(), 0) }
    }
    cell("one shot callback survives recreation") {
        val w = World(); val state = w.start(); val callback = w.callback(state); w.owner().finishSignIn(callback)
        check(w.owner().bearer(RESOURCE) == "opaque-access"); val before = w.oauth.calls.size
        refuses { w.owner().finishSignIn(callback) }; check(w.oauth.calls.size == before)
        check(w.account.status() == "signed-in"); refuses { w.account.bearer("https://other.example") }
    }
    cell("issuer mismatch cannot downgrade bare form") {
        val w = World(); w.oauth.metadata = metadata("team.cloudflareaccess.com"); val state = w.start()
        refuses { w.account.finishSignIn(w.callback(state, SERVER)) }; check(w.oauth.calls.none { it.url.endsWith("/token") })
        refuses { w.account.finishSignIn(w.callback(state)) }
    }
    cell("wrong state and redirect preserve transaction") {
        val w = World(); val state = w.start()
        refuses { w.account.finishSignIn(w.callback("wrong")) }; refuses { w.account.finishSignIn(w.callback(state).replace("/sync/workspace", "/sync/other")) }
        w.account.finishSignIn(w.callback(state)); check(w.account.status() == "signed-in")
    }
    cell("consumption write fails before exchange") {
        val w = World(); val state = w.start(); w.slot.fail = true
        refuses { w.account.finishSignIn(w.callback(state)) }; check(w.oauth.calls.none { it.url.endsWith("/token") })
        w.slot.fail = false; refuses { w.owner().bearer(RESOURCE) }
    }
    cell("late token answer is kept but cannot resume work") {
        val w = World(); val state = w.start(); w.oauth.afterToken = { w.account.pause() }
        refuses { w.account.finishSignIn(w.callback(state)) }; check(w.account.status() == "paused")
        w.oauth.afterToken = null; val result = w.account.signOut(); check(result.revoked && result.localRemoved)
        check(w.oauth.calls.count { it.url.endsWith("/revoke") } == 2)
    }
    cell("known late tokens survive storage failure across owners") {
        val w = World(); val state = w.start(); w.oauth.afterToken = { w.slot.fail = true }
        refuses { w.account.finishSignIn(w.callback(state)) }; w.slot.fail = false; w.oauth.afterToken = null
        val durable = JSONObject(String(w.slot.bytes!!)); check(durable.getBoolean("uncertain") && durable.getJSONArray("grants").length() == 0)
        refuses { w.owner().resume() }; refuses { w.owner().bearer(RESOURCE) }
        val result = w.owner().signOut(); check(result.revoked && result.localRemoved)
        check(w.oauth.calls.count { it.url.endsWith("/revoke") } == 2)
    }
    cell("verified removal clears only the process failure fence") {
        val w = World(); w.slot.fail = true; refuses { w.account.selectWorkspace(RESOURCE) }; w.slot.fail = false
        check(w.owner().signOut().localRemoved); w.owner().resume(); w.owner().selectWorkspace(RESOURCE); check(w.account.status() == "selected")
    }
    cell("refresh retains binding and revocation families") {
        val w = World(); w.signed(); w.now += 900000; w.oauth.token = grant("new-access", "new-refresh")
        check(w.account.bearer(RESOURCE) == "new-access"); val result = w.account.signOut(); check(result.revoked && result.localRemoved)
        check(w.oauth.calls.count { it.url.endsWith("/revoke") } == 4)
    }
    cell("rejected token response retains custody") {
        val w = World(); val state = w.start(); w.oauth.token = grant().put("scope", "dashboard")
        refuses { w.account.finishSignIn(w.callback(state)) }; refuses { w.account.bearer(RESOURCE) }
        val result = w.account.signOut(); check(!result.revoked && !result.localRemoved && result.providerActionRequired)
    }
    cell("failed token durability cannot report signed in") {
        val w = World(); val state = w.start(); w.oauth.afterToken = { w.slot.committedFailure = true }
        refuses { w.account.finishSignIn(w.callback(state)) }; check(w.account.status() == "refused")
        w.slot.committedFailure = false; w.oauth.afterToken = null; check(w.owner().signOut().localRemoved)
    }
    cell("visible absence retries the credential removal barrier") {
        val w = World(); w.signed(); w.slot.removeFailure = true; refuses { w.account.signOut() }
        check(w.slot.bytes == null && w.account.status() == "refused"); refuses { w.owner().resume() }
        val attempts = w.slot.removals; w.slot.removeFailure = false; check(w.owner().signOut().localRemoved)
        check(w.slot.removals == attempts + 1); w.owner().resume(); w.owner().selectWorkspace(RESOURCE)
    }
    cell("removal completion cannot cover a newly admitted grant") {
        val w = World(); w.signed()
        val completing = CountDownLatch(1); val release = CountDownLatch(1); val failure = AtomicReference<Throwable?>()
        w.slot.afterRemove = {
            val field = AccessAccount::class.java.getDeclaredField("life").apply { isAccessible = true }; val life = field.get(w.account)
            val removal = life.javaClass.getDeclaredField("removal").apply { isAccessible = true }
            @Suppress("UNCHECKED_CAST")
            val flight = removal.get(life) as java.util.concurrent.CompletableFuture<CredentialForget>
            flight.whenComplete { _, _ -> completing.countDown(); check(release.await(5, TimeUnit.SECONDS)) }
        }
        val forgetting = Thread { try { check(w.account.signOut().localRemoved) } catch (error: Throwable) { failure.set(error) } }.also { it.start() }
        check(completing.await(5, TimeUnit.SECONDS))
        try {
            val peer = w.owner(); var blocked = false
            try { peer.resume() } catch (_: Refusal) { blocked = true }
            if (!blocked) {
                peer.selectWorkspace(RESOURCE); val state = fields(peer.signIn().rawQuery).getValue("state"); peer.finishSignIn(w.callback(state))
                val stale = peer.signOut(); check(!(stale.localRemoved && w.slot.bytes != null)) { "A completed old removal covered a new readable credential family" }
            }
            check(blocked) { "Removal completion admitted a fresh operation before retiring its flight" }
            refuses { peer.selectWorkspace(RESOURCE) }; check(peer.signOut().localRemoved)
        } finally { release.countDown(); forgetting.join(5000) }
        check(!forgetting.isAlive && failure.get() == null); w.slot.afterRemove = null
        w.owner().resume(); w.owner().selectWorkspace(RESOURCE)
    }
    cell("restart preserves uncertain issuance and removal phase") {
        val w = World(); val state = w.start(); w.oauth.afterToken = { w.slot.fail = true }
        refuses { w.account.finishSignIn(w.callback(state)) }; w.slot.fail = false; w.oauth.afterToken = null
        val restarted = Slot().also { it.bytes = w.slot.bytes!!.copyOf() }
        val owner = AccessAccount(restarted, w.oauth, REDIRECT, true) { w.now }
        val result = owner.signOut(); check(result.providerActionRequired && !result.localRemoved && !result.revoked)
        val again = Slot().also { it.bytes = restarted.bytes!!.copyOf() }
        val next = AccessAccount(again, w.oauth, REDIRECT, true) { w.now }; val calls = w.oauth.calls.size
        refuses { next.signIn() }; refuses { next.selectWorkspace(RESOURCE) }; refuses { next.resume() }; refuses { next.bearer(RESOURCE) }
        check(w.oauth.calls.size == calls && next.status() == "revocation-pending")
    }
    cell("revocation failure is durable and retryable") {
        val w = World(); w.signed(); w.oauth.revoke = false
        check(w.account.signOut().pendingTokens == 2); check(w.slot.bytes != null); w.oauth.revoke = true
        check(w.owner().signOut().localRemoved)
    }
    cell("public bytes, conditional writes and held removal") {
        val w = World(); w.signed(); val files = Files(); val store = AccessPlainStore(RESOURCE, w.account, files)
        check(store.list("notes").isEmpty()); val bytes = "# exact\nΩ\n".toByteArray(); val rev = store.put("notes", "a.md", bytes, PlainCondition.IfAbsent)
        check(store.get("notes", "a.md")!!.bytes.contentEquals(bytes)); store.beginPoll(); check(store.list("notes").single().rev == rev)
        var conflict = false; try { store.put("notes", "a.md", byteArrayOf(2), PlainCondition.IfAbsent) } catch (_: PlainConflict) { conflict = true }; check(conflict)
        refuses { store.get("notes", ".rapier-owner.json") }
        val before = files.calls.size; refuses { store.remove("attachments", "a.png", rev) }; check(files.calls.size == before)
        var stale = false; try { store.remove("notes", "a.md", "\"old\"") } catch (_: PlainConflict) { stale = true }; check(stale && files.saved != null)
        check(store.remove("notes", "a.md", rev)); check(files.saved == null && files.held!!.contentEquals(bytes)); check(!store.remove("notes", "a.md", rev))
        files.saved = bytes.copyOf(); files.corrupt = true; refuses { store.put("notes", "a.md", bytes, PlainCondition.IfRev("\"${files.revision}\"")) }
    }
    cell("foreign listing and redirects refuse") {
        val w = World(); w.signed(); val files = Files(); val store = AccessPlainStore(RESOURCE, w.account, files)
        files.list = JSONObject().put("files", JSONArray().put(JSONObject().put("path", ".rapier/a.md").put("bytes", 0).put("etag", "one")))
        refuses { store.list("notes") }
        files.responseStatus = 308; refuses { store.get("notes", "a.md") }; check(files.calls.none { it.url.contains("foreign") })
    }
    cell("listing completeness is exact and never guessed") {
        val w = World(); w.signed(); val files = Files(); val store = AccessPlainStore(RESOURCE, w.account, files)
        for (complete in listOf(null, JSONObject.NULL, "true", 1, false)) {
            files.list = JSONObject().put("files", JSONArray()); if (complete != null) files.list!!.put("complete", complete)
            store.beginPoll(); refuses { store.list("notes") }
        }
        files.list = JSONObject().put("files", JSONArray()).put("complete", false).put("cursor", "repeat")
        store.beginPoll(); refuses { store.list("notes") }
        files.list = JSONObject().put("files", JSONArray().put(JSONObject().put("path", "notes/a.md").put("bytes", 1).put("etag", "e")).put(JSONObject().put("path", "notes/a.md").put("bytes", 1).put("etag", "e"))).put("complete", true)
        store.beginPoll(); refuses { store.list("notes") }
        files.list = JSONObject().put("files", JSONArray().put(JSONObject().put("path", "notes/attachments/p.png").put("bytes", 3).put("etag", "p"))).put("complete", true)
        store.beginPoll(); check(store.list("notes").isEmpty() && store.list("attachments").single().name == "p.png")
    }
    cell("a write paused mid-request admits nothing after") {
        val w = World(); w.signed(); val files = Files(); val store = AccessPlainStore(RESOURCE, w.account, files)
        files.afterPut = { store.pause() }
        refuses { store.put("notes", "a.md", byteArrayOf(1), PlainCondition.IfAbsent) }; check(files.saved!!.contentEquals(byteArrayOf(1)))
        val requests = files.calls.size; store.beginPoll(); refuses { store.list("notes") }; check(files.calls.size == requests)
    }
    cell("sign out drains data before revocation") {
        val w = World(); w.signed(); val files = Files(); val store = AccessPlainStore(RESOURCE, w.account, files)
        val entered = CountDownLatch(1); val answer = CountDownLatch(1); val put = AtomicReference<Exception?>(); val result = AtomicReference<CredentialForget?>(); val joined = AtomicReference<CredentialForget?>()
        files.afterPut = { entered.countDown(); check(answer.await(5, TimeUnit.SECONDS)) }
        val writing = Thread { try { store.put("notes", "a.md", byteArrayOf(7), PlainCondition.IfAbsent) } catch (e: Exception) { put.set(e) } }.also { it.start() }
        check(entered.await(5, TimeUnit.SECONDS))
        val forgetting = Thread { result.set(w.owner().signOut()) }.also { it.start() }
        val until = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (w.account.status() !in setOf("paused", "revoking") && System.nanoTime() < until) Thread.yield()
        check(w.account.status() in setOf("paused", "revoking")); check(w.oauth.calls.none { it.url.endsWith("/revoke") }); check(forgetting.isAlive)
        val duplicate = Thread { joined.set(w.owner().signOut()) }.also { it.start() }
        answer.countDown(); writing.join(5000); forgetting.join(5000); duplicate.join(5000)
        check(!writing.isAlive && !forgetting.isAlive && !duplicate.isAlive && put.get() is Refusal && result.get()?.localRemoved == true && joined.get()?.localRemoved == true)
        check(w.oauth.calls.count { it.url.endsWith("/revoke") } == 2)
        val before = files.calls.size; store.beginPoll(); refuses { store.list("notes") }; check(files.calls.size == before)
    }
    cell("sign out rejects cross-owner resume refresh and new data during drain") {
        val w = World(); w.signed(); w.now += 900000
        w.oauth.token = grant()
        val files = Files(); val store = AccessPlainStore(RESOURCE, w.account, files)
        val entered = CountDownLatch(1); val answer = CountDownLatch(1); val result = AtomicReference<CredentialForget?>()
        files.afterPut = { entered.countDown(); check(answer.await(5, TimeUnit.SECONDS)) }
        val writing = Thread { try { store.put("notes", "a.md", byteArrayOf(7), PlainCondition.IfAbsent) } catch (_: Refusal) {} }.also { it.start() }
        check(entered.await(5, TimeUnit.SECONDS)); val forgetting = Thread { result.set(w.owner().signOut()) }.also { it.start() }
        val until = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (w.account.status() !in setOf("paused", "revoking") && System.nanoTime() < until) Thread.yield()
        var resumeBlocked = false; var bearerBlocked = false; var dataBlocked = false
        val credentials = w.oauth.calls.size; val data = files.calls.size
        try {
            try { w.owner().resume() } catch (_: Refusal) { resumeBlocked = true }
            w.now += 900000
            try { w.owner().bearer(RESOURCE) } catch (_: Refusal) { bearerBlocked = true }
            try { AccessPlainStore(RESOURCE, w.owner(), files).list("notes") } catch (_: Refusal) { dataBlocked = true }
            check(w.oauth.calls.size == credentials && files.calls.size == data && resumeBlocked && bearerBlocked && dataBlocked) {
                "signOut drain admitted resume=$resumeBlocked bearer=$bearerBlocked data=$dataBlocked"
            }
        } finally { answer.countDown(); writing.join(5000); forgetting.join(5000) }
        check(!writing.isAlive && !forgetting.isAlive && result.get()?.localRemoved == true)
    }
    cell("late callback cannot revive after pause and resume") {
        val w = World(); val state = w.start(); val entered = CountDownLatch(1); val answer = CountDownLatch(1); val error = AtomicReference<Exception?>()
        w.oauth.afterToken = { entered.countDown(); check(answer.await(5, TimeUnit.SECONDS)) }
        val completing = Thread { try { w.account.finishSignIn(w.callback(state)) } catch (e: Exception) { error.set(e) } }.also { it.start() }
        check(entered.await(5, TimeUnit.SECONDS)); w.owner().pause(); w.owner().resume(); answer.countDown(); completing.join(5000)
        check(!completing.isAlive && error.get() is Refusal); check(w.account.bearer(RESOURCE) == "opaque-access")
    }
    cell("Access challenge and callback expiry") {
        check(!PkceSession.accessChallengeAllowed("1Z7O0d7Qf4TBRVkvZb34VDWOAJxc1wX1IVvxhpf-0QM"))
        check(!PkceSession.accessChallengeAllowed("M0byu_bDS9Lb4ovRu2V9Dpw3OSodXsmSnmpd9HY93C0"))
        repeat(128) {
            val pending = PkceSession.beginAccess("public", REDIRECT, RESOURCE, SERVER, 0)
            val challenge = fields(pending.authorizeUri(URI("$SERVER/cdn-cgi/access/oauth/authorization")).rawQuery).getValue("code_challenge")
            check(challenge.length == 43 && challenge.first().isLetterOrDigit())
        }
        val w = World(); val state = w.start(); w.now += 600001; refuses { w.account.finishSignIn(w.callback(state)) }
        check(w.oauth.calls.none { it.url.endsWith("/token") })
    }
    cell("checked workspace publication cannot follow sign out or replacement") {
        val w = World(); w.signed(); val admitted = w.account.admission(); var published = false
        check(w.account.signOut().localRemoved); w.owner().resume(); w.owner().selectWorkspace("https://second.example")
        refuses { w.owner().publishSelection(RESOURCE, admitted) { published = true } }; check(!published)
        val normal = World(); normal.signed(); val current = normal.account.admission()
        check(normal.account.publishSelection(RESOURCE, current) { "opaque-approved-id" } == "opaque-approved-id")
    }
    cell("opaque service enum remains finite") {
        val id = "a".repeat(32); val marker = "b".repeat(32)
        for (service in listOf("cloudflare", "icloud", "dropbox", "drive", "onedrive", "webdav", "s3", "r2", "workspace")) {
            check(SyncProtocol.PLAIN_DESTINATION.matches("$id/$service/$marker"))
            check(!SyncProtocol.PLAIN_DESTINATION.matches("$id/$service"))
        }
        for (service in listOf("unknown", RESOURCE, "workspace/token", "cloudflare-access"))
            check(!SyncProtocol.PLAIN_DESTINATION.matches("$id/$service/$marker"))
        for (invalidMarker in listOf("", "b".repeat(31), "B".repeat(32), "$marker/extra"))
            check(!SyncProtocol.PLAIN_DESTINATION.matches("$id/webdav/$invalidMarker"))
    }
    println(JSONObject().put("access", count).put("live", false).toString())
}
