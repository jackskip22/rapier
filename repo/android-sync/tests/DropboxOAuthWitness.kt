package app.rapier.sync

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.OutputStream
import java.net.URI
import java.net.URLDecoder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONObject

fun dropboxOAuthCases(work: File): JSONObject {
    work.mkdirs()
    var checks = 0
    val cells = JSONObject()
    fun yes(value: Boolean, label: String) { check(value) { label }; checks++ }
    fun refuses(code: String, block: () -> Unit) {
        val got = try { block(); null } catch (error: Refusal) { error.code }
        yes(got == code, "Expected $code, got $got")
    }
    fun cell(name: String, block: () -> Unit) { val before = checks; block(); cells.put(name, checks - before) }
    fun fields(form: String) = form.split('&').associate { it.split('=', limit = 2).let { p -> URLDecoder.decode(p[0], "UTF-8") to URLDecoder.decode(p[1], "UTF-8") } }
    val redirect = URI("https://fixture.invalid/dropbox/callback")
    val registration = DropboxRegistration("fixture-public-client", redirect, true)
    val custody = "a".repeat(32)
    val scopes = DropboxRegistration.SCOPES.joinToString(" ")
    var now = 1000L
    class Slot(val name: String, override val monitor: Any = Any()) : CredentialSlot {
        private val file = File(work, name)
        var beforeWrite: ((JSONObject) -> Unit)? = null
        var afterWrite: ((JSONObject) -> Unit)? = null
        var keepRemoval = false
        var afterRemoval: (() -> Unit)? = null
        override fun read(): ByteArray? = file.takeIf { it.isFile }?.readBytes()
        override fun write(bytes: ByteArray) { val row = JSONObject(String(bytes)); beforeWrite?.invoke(row); Durable.JVM.write(file, bytes); afterWrite?.invoke(row) }
        override fun remove() { if (!keepRemoval) { file.delete(); Durable.JVM.syncDirectory(work); afterRemoval?.invoke() } }
        fun state() = JSONObject(String(read()!!))
    }
    fun reply(access: String = "access-1", refresh: String? = "refresh-1", account: String? = "dbid:fixture",
        scope: String? = scopes, seconds: Long = 2): ByteArray = JSONObject().put("access_token", access).put("token_type", "bearer")
        .put("expires_in", seconds).apply { refresh?.let { put("refresh_token", it) }; account?.let { put("account_id", it) }; scope?.let { put("scope", it) } }.toString().toByteArray()
    class Provider : DropboxOAuth {
        val tokenCalls = mutableListOf<Map<String, String>>()
        val revoked = mutableListOf<String>()
        var tokenReply: (Map<String, String>) -> ByteArray = { reply() }
        var revokeReply: (String) -> Unit = {}
        override fun token(form: String): ByteArray { val f = fields(form); tokenCalls.add(f); return tokenReply(f) }
        override fun revoke(access: String) { revoked.add(access); revokeReply(access) }
    }
    fun owner(slot: Slot, provider: Provider, boundCustody: String = custody) = DropboxAccount(boundCustody, slot, provider) { now }
    fun start(owner: DropboxAccount): URI {
        val uri = owner.begin(registration, true)
        return URI("$redirect?state=${fields(uri.rawQuery).getValue("state")}&code=one-shot")
    }
    fun enroll(owner: DropboxAccount) = owner.enroll { v, bearer -> yes(v == custody && bearer().startsWith("access"), "Enrollment gets only the bound custody and saved bearer"); "id:root" }

    cell("dropboxRegistrationPkce") {
        refuses("NOT_CONFIGURED") { DropboxRegistration("fixture-public-client", redirect, false) }
        refuses("NOT_CONFIGURED") { DropboxRegistration("PLACEHOLDER", redirect, true) }
        refuses("NOT_CONFIGURED") { DropboxRegistration("fixture", URI("http://fixture.invalid/callback"), true) }
        val slot = Slot("pkce"); val provider = Provider(); val account = owner(slot, provider)
        refuses("CONSENT") { account.begin(registration, false) }
        yes(slot.read() == null, "Denied consent saves nothing")
        val uri = account.begin(registration, true); val query = fields(uri.rawQuery)
        yes(uri.scheme == "https" && uri.host == "www.dropbox.com" && uri.path == "/oauth2/authorize", "Only Dropbox authorization endpoint")
        yes(query["scope"] == scopes && query["token_access_type"] == "offline" && query["code_challenge_method"] == "S256", "Fixed scopes and offline S256")
        yes(!query.containsKey("client_secret") && !query.containsKey("include_granted_scopes") && !query.containsKey("code_verifier"), "No secrets or extra scopes in browser URL")
        val saved = slot.state(); val pending = saved.getJSONObject("pending")
        yes(saved.getString("phase") == "waiting" && pending.getString("state") == query["state"], "PKCE saved before URL returned")
        val callback = URI("$redirect?state=${query["state"]}&code=one-shot")
        refuses("OAUTH_REDIRECT") { owner(slot, provider).complete(URI("https://fixture.invalid/dropbox/%63allback?state=${query["state"]}&code=one-shot")) }
        refuses("OAUTH_STATE") { owner(slot, provider).complete(URI("$redirect?state=wrong&code=one-shot")) }
        refuses("OAUTH_STATE") { owner(slot, provider).complete(URI("$redirect?state=${query["state"]}&state=${query["state"]}&code=one-shot")) }
        provider.tokenReply = { form ->
            yes(slot.state().getString("phase") == "issuing" && slot.state().getBoolean("uncertain") && slot.state().getJSONObject("pending").getBoolean("consumed"), "One-shot consumption commits before token POST")
            yes(form["code_verifier"] == pending.getString("verifier") && form["redirect_uri"] == redirect.toString() && !form.containsKey("client_secret"), "Exact public-client exchange")
            reply()
        }
        owner(slot, provider).complete(callback)
        yes(slot.state().getString("phase") == "enrolling", "Tokens commit without fabricating folder authority")
        refuses("OAUTH_STATE") { owner(slot, provider).complete(callback) }
        yes(provider.tokenCalls.size == 1, "Restart callback replay does not issue twice")
    }
    cell("dropboxEnrollmentAuthority") {
        val slot = Slot("enroll"); val provider = Provider(); val account = owner(slot, provider)
        account.complete(start(account))
        refuses("OAUTH_CUSTODY") { account.bearer(DropboxDestination("b".repeat(32), "dbid:fixture", "id:root", custody)) }
        refuses("NETWORK") { account.enroll { _, _ -> throw Refusal("NETWORK", "fixture") } }
        val destination = enroll(owner(slot, provider))
        yes(destination.account == "dbid:fixture" && destination.folderId == "id:root" && destination.custody == custody, "Account comes from provider, folder from verified enrollment")
        yes(owner(slot, provider).enroll { _, _ -> error("Enrollment repeated") } == destination, "Committed folder enrollment survives restart without recreating")
        yes(owner(slot, provider).bearer(destination.copy(id = "c".repeat(32))) == "access-1", "Assigned destination ID preserves exact place binding")
        for (wrong in listOf(destination.copy(account = "dbid:other"), destination.copy(folderId = "id:other"), destination.copy(custody = "d".repeat(32)))) {
            refuses("AUTHORITY") { owner(slot, provider).bearer(wrong) }
        }
        yes(provider.tokenCalls.size == 1, "Folder/approval retries never exchange callback again")
    }
    cell("dropboxRefreshRotation") {
        val slot = Slot("rotation"); val provider = Provider(); val account = owner(slot, provider)
        account.complete(start(account)); val destination = enroll(account)
        now += 3000
        provider.tokenReply = { form -> yes(form["refresh_token"] == "refresh-1" && form["grant_type"] == "refresh_token" && !form.containsKey("redirect_uri"), "Refresh uses bound public client and saved credential"); reply("access-2", "refresh-2", null, null) }
        yes(owner(slot, provider).bearer(destination) == "access-2", "Rotated credentials available only after commit")
        yes(slot.state().getJSONArray("grants").length() == 2, "Previously issued family remains available to revoke")
        now += 3000
        provider.tokenReply = { form -> yes(form["refresh_token"] == "refresh-2", "Restart uses rotated refresh"); reply("access-3", null, null, null) }
        yes(owner(slot, provider).bearer(destination) == "access-3", "Refresh omission retains latest refresh credential")
        yes(slot.state().getJSONArray("grants").getJSONObject(1).getString("refresh") == "refresh-2", "Rotation is durable")
        provider.tokenReply = { form -> reply("access-revoke-" + form["refresh_token"], null, null, null) }
        val result = owner(slot, provider).forget()
        yes(result.revoked && result.localRemoved && !result.providerActionRequired && slot.read() == null, "All known refresh families revoke before local deletion")
        yes(provider.revoked.toSet() == setOf("access-3", "access-revoke-refresh-1"), "Expired family is refreshed then revoked using access token")
    }
    cell("dropboxFaultCustody") {
        val slot = Slot("pre-post"); val provider = Provider(); val account = owner(slot, provider); val callback = start(account)
        slot.beforeWrite = { if (it.getString("phase") == "issuing") throw Refusal("STORAGE", "fixture") }
        refuses("STORAGE") { account.complete(callback) }
        yes(provider.tokenCalls.isEmpty(), "A failed one-shot durability barrier prevents network issuance")
        slot.beforeWrite = null
        refuses("OAUTH_CUSTODY") { account.complete(callback) }
        yes(account.forget().localRemoved, "A failed pre-issuance write requires cleanup before another sign-in")
        val retryCallback = start(account)
        provider.tokenReply = { throw Refusal("OAUTH_NETWORK", "fixture") }
        refuses("OAUTH_NETWORK") { account.complete(retryCallback) }
        refuses("OAUTH_STATE") { owner(slot, provider).complete(callback) }
        val lost = owner(slot, provider).forget()
        yes(!lost.revoked && !lost.localRemoved && lost.providerActionRequired && slot.read() != null, "Unknown issued response remains pending, never false local-only revocation")

        val committed = Slot("post-commit"); val good = Provider(); val live = owner(committed, good); val cb = start(live)
        committed.afterWrite = { if (it.getString("phase") == "enrolling") throw Refusal("STORAGE", "committed then failed") }
        refuses("STORAGE") { live.complete(cb) }
        yes(committed.state().getString("phase") == "revoking", "Commit-then-throw cannot leave admitted credentials")
        refuses("OAUTH_CUSTODY") { owner(committed, good).enroll { _, _ -> "id:root" } }

        val denied = Slot("denied"); val p = Provider(); val o = owner(denied, p); val state = fields(o.begin(registration, true).rawQuery).getValue("state")
        refuses("OAUTH_DENIED") { o.complete(URI("$redirect?state=$state&error=access_denied")) }
        refuses("OAUTH_STATE") { o.complete(URI("$redirect?state=$state&code=ignored")) }
        yes(o.forget().localRemoved && p.tokenCalls.isEmpty(), "Denied grant clears without provider traffic")
    }
    cell("dropboxScopeAndIdentity") {
        for ((name, response, code) in listOf(
            Triple("extra-scope", reply(scope = "$scopes account_info.read"), "OAUTH_SCOPE"),
            Triple("missing-scope", reply(scope = null), "OAUTH_SCOPE"),
            Triple("narrow-scope", reply(scope = "files.content.read"), "OAUTH_SCOPE"),
            Triple("duplicate-scope", reply(scope = "$scopes files.content.read"), "OAUTH_SCOPE"),
            Triple("null-scope", JSONObject(String(reply())).put("scope", JSONObject.NULL).toString().toByteArray(), "OAUTH_SCOPE"),
            Triple("missing-account", reply(account = null), "OAUTH_RESPONSE"),
            Triple("no-refresh", reply(refresh = null), "OAUTH_RESPONSE"),
            Triple("bad-expiry", reply(seconds = 0), "OAUTH_RESPONSE"))) {
            val slot = Slot(name); val provider = Provider(); provider.tokenReply = { response.copyOf() }; val account = owner(slot, provider)
            refuses(code) { account.complete(start(account)) }
            yes(provider.revoked.contains("access-1") || slot.read() != null, "Invalid grant remains revocable and never active: $name")
        }
        val slot = Slot("changed-account"); val provider = Provider(); val account = owner(slot, provider)
        account.complete(start(account)); val destination = enroll(account); now += 3000
        provider.tokenReply = { reply("changed-access", account = "dbid:other", refresh = null, scope = null) }
        refuses("OAUTH_RESPONSE") { account.bearer(destination) }
        yes(provider.revoked.contains("changed-access"), "A response naming another account is revoked rather than rebound")
        yes(slot.read() != null && slot.state().getBoolean("uncertain"), "Mismatched account cannot prove the original family was revoked")
    }
    cell("dropboxRevocationRetry") {
        val slot = Slot("revoke"); val provider = Provider(); val account = owner(slot, provider)
        account.complete(start(account)); val destination = enroll(account)
        provider.revokeReply = { throw Refusal("OAUTH_NETWORK", "fixture") }
        val pending = account.forget()
        yes(!pending.revoked && !pending.localRemoved && pending.pendingTokens > 0, "Failed provider revocation keeps sealed credentials")
        refuses("OAUTH_CUSTODY") { owner(slot, provider).bearer(destination) }
        provider.revokeReply = {}; slot.keepRemoval = true
        refuses("STORAGE") { owner(slot, provider).forget() }
        yes(slot.state().getJSONArray("grants").length() == 0, "Confirmed provider revoke commits before local deletion")
        slot.keepRemoval = false
        yes(owner(slot, provider).forget().localRemoved, "Local removal retry does not need another grant")
    }
    cell("dropboxCleanupCustody") {
        val malformed = listOf(
            "missing-type" to JSONObject(String(reply("access-cleanup", "refresh-cleanup"))).apply { remove("token_type") },
            "wrong-type" to JSONObject(String(reply("access-cleanup", "refresh-cleanup"))).put("token_type", "other"),
            "bad-refresh" to JSONObject(String(reply("access-cleanup", "refresh-cleanup"))).put("refresh_token", 9),
            "missing-access" to JSONObject(String(reply("access-cleanup", "refresh-cleanup"))).apply { remove("access_token") },
            "bad-access" to JSONObject(String(reply("access-cleanup", "refresh-cleanup"))).put("access_token", 9))
        for ((name, response) in malformed) {
            val slot = Slot("cleanup-$name"); val provider = Provider(); val account = owner(slot, provider)
            account.complete(start(account)); val destination = enroll(account); now += 3000
            provider.tokenReply = { response.toString().toByteArray() }
            val readableAccess = response.opt("access_token") as? String
            val readableRefresh = response.opt("refresh_token") as? String
            provider.revokeReply = { access ->
                val saved = slot.state().toString()
                yes(saved.contains(access) && (readableRefresh == null || saved.contains(readableRefresh)), "Cleanup credentials commit before attempting their revocation")
                throw Refusal("OAUTH_NETWORK", "fixture")
            }
            val pending = account.forget(); val saved = slot.state().toString()
            yes(!pending.revoked && !pending.localRemoved && pending.providerActionRequired, "Malformed cleanup stays stopped and uncertain: $name")
            yes(readableAccess == null || saved.contains(readableAccess) && provider.revoked.contains(readableAccess), "Readable cleanup access is retained and attempted: $name")
            yes(readableRefresh == null || saved.contains(readableRefresh), "Readable cleanup refresh survives restart: $name")
            yes(saved.contains("refresh-1"), "Malformed cleanup cannot replace original family custody")
            refuses("OAUTH_CUSTODY") { owner(slot, provider).bearer(destination) }
        }
        for (mode in listOf("persistent", "commit-then-throw", "malformed-persistent")) {
            val slot = Slot("cleanup-write-$mode"); val provider = Provider(); val account = owner(slot, provider)
            account.complete(start(account)); val destination = enroll(account); now += 3000
            provider.tokenReply = { JSONObject(String(reply("access-cleanup", "refresh-cleanup"))).apply {
                if (mode == "malformed-persistent") remove("token_type")
            }.toString().toByteArray() }
            val fail: (JSONObject) -> Unit = { if (it.toString().contains("access-cleanup")) throw Refusal("STORAGE", "fixture") }
            if (mode == "commit-then-throw") slot.afterWrite = fail else slot.beforeWrite = fail
            refuses("STORAGE") { account.forget() }
            yes(provider.revoked.contains("access-cleanup"), "A failed post-issuance save cannot skip best-effort revocation: $mode")
            yes(slot.state().getString("phase") == "revoking", "Storage fault never resumes transfer admission")
            refuses("OAUTH_CUSTODY") { owner(slot, provider).bearer(destination) }
        }
    }
    cell("dropboxKnownFamilyRecovery") {
        for (duringTransfer in listOf(true, false)) {
            val slot = Slot("family-recovery-$duringTransfer"); val provider = Provider(); val account = owner(slot, provider)
            account.complete(start(account)); val destination = enroll(account); now += 3000
            provider.tokenReply = { throw Refusal("OAUTH_NETWORK", "lost refresh reply") }
            if (duringTransfer) refuses("OAUTH_NETWORK") { account.bearer(destination) }
            else yes(!account.forget().localRemoved, "Lost cleanup refresh keeps the known family")
            refuses("OAUTH_CUSTODY") { owner(slot, provider).bearer(destination) }
            provider.tokenReply = { reply("access-recovery", null, null, null) }
            val result = owner(slot, provider).forget()
            yes(result.revoked && result.localRemoved && !result.providerActionRequired && result.pendingTokens == 0,
                "Confirmed refresh-family revocation resolves its lost response without a permanent blocked marker")
            yes(provider.revoked.contains("access-recovery") && slot.read() == null, "Recovered family is revoked before local removal")
            yes(owner(slot, provider).begin(registration, true).host == "www.dropbox.com", "Resolved family permits a fresh explicit sign-in")
        }
        val slot = Slot("cleanup-rotation"); val provider = Provider(); val account = owner(slot, provider)
        account.complete(start(account)); enroll(account); now += 3000
        provider.tokenReply = { reply("access-cleanup", "refresh-cleanup", null, null) }
        val pending = account.forget()
        yes(!pending.localRemoved && provider.revoked.contains("access-cleanup") && slot.state().toString().contains("refresh-1"),
            "Revoking a cleanup rotation cannot silently discard the earlier refresh family")
        provider.tokenReply = { throw Refusal("OAUTH_REVOKED", "expired family is no longer valid") }
        yes(owner(slot, provider).forget().localRemoved, "An expired, rejected retired family can finish removal")
    }
    cell("dropboxProcessFence") {
        class EqualMonitor {
            override fun equals(other: Any?) = other is EqualMonitor
            override fun hashCode() = 1
        }
        val monitor = EqualMonitor()
        val slot = Slot("fence-compound", monitor); val provider = Provider(); val account = owner(slot, provider)
        account.complete(start(account)); val destination = enroll(account); now += 3000
        provider.tokenReply = { reply("access-fenced", null, null, null) }
        provider.revokeReply = { throw Refusal("OAUTH_NETWORK", "fixture") }
        slot.beforeWrite = { if (it.getString("phase") == "revoking") throw Refusal("STORAGE", "stop persistence unavailable") }
        slot.afterWrite = { if (it.getString("phase") == "active") throw Refusal("STORAGE", "active committed then failed") }
        refuses("STORAGE") { account.bearer(destination) }
        yes(slot.state().getString("phase") == "active" && slot.state().toString().contains("access-fenced"), "Compound fault leaves the uncertain committed active bytes for this fence test")
        yes(provider.revoked.contains("access-fenced"), "Compound storage fault still attempts provider cleanup")
        val beforeCalls = provider.tokenCalls.size
        val restarted = owner(Slot(slot.name, monitor), provider)
        for (blocked in listOf(account, restarted)) {
            refuses("OAUTH_CUSTODY") { blocked.bearer(destination) }
            refuses("OAUTH_CUSTODY") { blocked.begin(registration, true) }
            refuses("OAUTH_CUSTODY") { blocked.complete(URI("$redirect?state=ignored&code=ignored")) }
            refuses("OAUTH_CUSTODY") { blocked.enroll { _, _ -> error("Fenced enrollment ran") } }
        }
        yes(provider.tokenCalls.size == beforeCalls, "Fenced same and fresh owners never retry issuance")
        val otherCustody = "e".repeat(32)
        val otherSlot = Slot("fence-other-custody", monitor); val other = owner(otherSlot, Provider(), otherCustody)
        other.complete(start(other))
        val otherDestination = other.enroll { v, bearer -> yes(v == otherCustody && bearer() == "access-1", "Another custody sharing the monitor stays admitted"); "id:other" }
        yes(other.bearer(otherDestination) == "access-1", "A custody fence never contaminates other custodys")
        val separate = owner(Slot("fence-other-monitor", EqualMonitor()), Provider())
        separate.complete(start(separate)); val separateDestination = enroll(separate)
        yes(separate.bearer(separateDestination) == "access-1", "Equal but distinct monitors do not share a fence")
        slot.beforeWrite = null; slot.afterWrite = null; provider.revokeReply = {}
        yes(restarted.forget().localRemoved, "Fresh owner can recover after storage and provider return")
        yes(account.begin(registration, true).host == "www.dropbox.com", "Verified cleanup releases the same owner's fence")
        yes(restarted.forget().localRemoved, "Cleanup of the new unused sign-in stays available")

        val stopped = Slot("fence-forget", monitor); val stopProvider = Provider(); val live = owner(stopped, stopProvider)
        live.complete(start(live)); val stopDestination = enroll(live)
        stopped.beforeWrite = { if (it.getString("phase") == "revoking") throw Refusal("STORAGE", "fixture") }
        refuses("STORAGE") { live.forget() }
        yes(stopped.state().getString("phase") == "active" && stopProvider.revoked.isEmpty(), "Failed initial Forget stop occurs before provider effects")
        refuses("OAUTH_CUSTODY") { live.bearer(stopDestination) }
        val fresh = owner(Slot(stopped.name, monitor), stopProvider)
        refuses("OAUTH_CUSTODY") { fresh.bearer(stopDestination) }
        stopped.beforeWrite = null; stopProvider.revokeReply = { throw Refusal("OAUTH_NETWORK", "fixture") }
        yes(!fresh.forget().localRemoved, "Provider failure keeps the process fence pending")
        refuses("OAUTH_CUSTODY") { live.bearer(stopDestination) }
        stopProvider.revokeReply = {}; stopped.afterRemoval = { throw Refusal("STORAGE", "removed then failed") }
        refuses("STORAGE") { live.forget() }
        yes(stopped.read() == null, "Removal may commit before throwing")
        val absent = fresh.forget()
        yes(!absent.revoked && !absent.localRemoved && absent.providerActionRequired, "A missing fenced record cannot falsely confirm provider cleanup")
        refuses("OAUTH_CUSTODY") { fresh.begin(registration, true) }
        refuses("OAUTH_CUSTODY") { live.bearer(stopDestination) }
        yes(other.bearer(otherDestination) == "access-1", "Missing-record recovery never clears or blocks an unrelated custody")
        val unrelatedEmpty = owner(Slot("fence-empty-other-custody", monitor), Provider(), "f".repeat(32))
        yes(unrelatedEmpty.forget().localRemoved, "An unfenced absent custody still has nothing to remove")
        refuses("OAUTH_CUSTODY") { fresh.begin(registration, true) }
    }
    cell("dropboxSerializedRefreshForget") {
        val slot = Slot("race"); val provider = Provider(); val account = owner(slot, provider)
        account.complete(start(account)); val destination = enroll(account); now += 3000
        val entered = CountDownLatch(1); val release = CountDownLatch(1)
        provider.tokenReply = { entered.countDown(); check(release.await(3, TimeUnit.SECONDS)); reply("access-race", null, null, null) }
        val pool = Executors.newFixedThreadPool(2)
        try {
            val refresh = pool.submit<String> { owner(slot, provider).bearer(destination) }
            check(entered.await(3, TimeUnit.SECONDS))
            val forget = pool.submit<CredentialForget> { owner(slot, provider).forget() }
            release.countDown()
            yes(refresh.get(3, TimeUnit.SECONDS) == "access-race" && forget.get(3, TimeUnit.SECONDS).localRemoved, "Shared slot lock serializes refresh and forgetting")
            refuses("AUTH") { owner(slot, provider).bearer(destination) }
        } finally { release.countDown(); pool.shutdownNow() }
    }
    cell("dropboxUnreadableSlot") {
        val slot = Slot("unreadable"); File(work, "unreadable").writeText("damaged sealed payload double")
        val provider = Provider(); val account = owner(slot, provider)
        refuses("CREDENTIAL") { account.begin(registration, true) }
        yes(slot.read() != null, "Begin over an unreadable slot leaves it for Forget")
        val outcome = account.forget()
        yes(!outcome.revoked && outcome.providerActionRequired && outcome.localRemoved && slot.read() == null, "Forget removes unreadable custody and claims no revocation")
        yes(provider.revoked.isEmpty() && provider.tokenCalls.isEmpty(), "Nothing is sent for custody nobody can read")
        account.complete(start(account))
        yes(slot.state().getString("phase") != "waiting", "A new sign-in starts after Forget")
    }
    cell("dropboxHttpBoundary") {
        class Wire : Exchange {
            var status = 200; var bytes = reply(); var headers = emptyMap<String, String>()
            val requests = mutableListOf<Pair<Exchange.Request, ByteArray?>>()
            override fun abort() {}
            override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
                yes(maxBytes == 65536L, "Credential replies have a fixed small budget")
                requests.add(request to request.bodyBytes?.copyOf()); sink.write(bytes)
                return Exchange.Response(status, headers, bytes.size.toLong())
            }
        }
        val wire = Wire(); val http = DropboxOAuthHttp(wire)
        http.token("grant_type=refresh_token&client_id=fixture&refresh_token=fixture").fill(0)
        val token = wire.requests.single()
        yes(token.first.url == DropboxOAuthHttp.TOKEN_ENDPOINT && token.first.method == "POST" && token.first.body == null, "Token form uses the fixed API endpoint and no file")
        yes(token.first.bodyBytes!!.all { it == 0.toByte() }, "Request token bytes are cleared after exchange")
        wire.bytes = ByteArray(0); http.revoke("fixture-access")
        val revoke = wire.requests.last()
        yes(revoke.first.url == DropboxOAuthHttp.REVOKE_ENDPOINT && revoke.second!!.contentEquals("null".toByteArray()) && revoke.first.headers.contains("Content-Type" to "application/json") &&
            revoke.first.headers.contains("Authorization" to "Bearer fixture-access"), "Revocation uses explicit JSON null, JSON content type and access bearer")
        yes(wire.requests.all { it.first.headers.none { h -> h.first.startsWith("Dropbox-API-", true) } }, "No team/path-root override")
        wire.status = 302; wire.headers = mapOf("Location" to "https://foreign.invalid/?secret=fixture")
        refuses("OAUTH_PROVIDER") { http.token("fixture") }
        wire.status = 200; wire.bytes = reply(); wire.headers = mapOf("Content-Length" to "2")
        refuses("OAUTH_RESPONSE") { http.token("fixture") }
        wire.headers = mapOf("Content-Encoding" to "gzip")
        refuses("OAUTH_RESPONSE") { http.token("fixture") }
        wire.headers = emptyMap(); wire.status = 400; wire.bytes = "{\"error\":\"invalid_grant\",\"error_description\":\"private echo\"}".toByteArray()
        refuses("OAUTH_REVOKED") { http.token("fixture") }
    }
    return JSONObject().put("checks", checks).put("cells", cells).put("androidExecuted", false).put("providerAccountUsed", false)
}

fun main(args: Array<String>) { println(dropboxOAuthCases(File(args.single()))) }
