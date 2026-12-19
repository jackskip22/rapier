package app.rapier.sync

import java.io.IOException
import java.io.OutputStream
import java.net.URI
import java.net.URLDecoder
import java.security.MessageDigest
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject

object GitHubSignInCases {
    private var checks = 0
    private fun yes(value: Boolean, message: String) { check(value) { message }; checks++ }
    private fun refused(code: String, action: () -> Unit) {
        try { action() } catch (error: Refusal) { yes(error.code == code, "Expected $code, received " + error.code); return }
        error("Expected $code")
    }
    private fun fields(uri: URI): Map<String, String> = uri.rawQuery.orEmpty().split('&').filter(String::isNotEmpty).associate {
        val value = it.split('=', limit = 2)
        URLDecoder.decode(value[0], "UTF-8") to URLDecoder.decode(value.getOrElse(1) { "" }, "UTF-8")
    }
    private class World {
        private val lock = Any()
        private val saved = HashMap<String, ByteArray>()
        val registration = GitHubRegistration("Iv1.fixturepublicclient", "rapier-fixture", 73)
        var now = 1_000_000L
        var custody = "1".repeat(32)
        var challenge = ""
        var exchanges = 0; var refreshes = 0; var users = 0; var apiCalls = 0; var installPages = 0
        var tokenFailure = false; var refreshFailure = false; var identityFailure = false; var failIssuedWrite = false
        var tokenShape: (JSONObject) -> Unit = {}
        var installationShape: (JSONObject) -> Unit = {}
        var repositoryShape: (JSONObject) -> Unit = {}
        var beforeTokenReturn: () -> Unit = {}
        var repoCount = 1; var userId = 11L
        var pageInstallations = false; var badPageTotal = false; var duplicateInstallations = false
        val calls = mutableListOf<String>()
        fun row() = JSONObject(String(saved.getValue("github-plain-$custody"), Charsets.UTF_8))
        private fun slot(name: String) = object : CredentialSlot {
            override val monitor: Any get() = lock
            override fun read(): ByteArray? = saved[name]?.copyOf()
            override fun write(bytes: ByteArray) {
                if (failIssuedWrite && name == "github-plain-$custody" &&
                    JSONObject(String(bytes, Charsets.UTF_8)).optString("phase") in setOf("issued", "refused")) throw IOException("fixture custody unavailable")
                saved[name] = bytes.copyOf()
            }
            override fun remove() { saved.remove(name)?.fill(0) }
        }
        private fun token(): JSONObject = JSONObject().put("access_token", if (refreshes == 0) "ghu_fixture" else "ghu_rotated")
            .put("refresh_token", if (refreshes == 0) "ghr_fixture" else "ghr_rotated").put("token_type", "bearer").put("scope", "")
            .put("expires_in", 3600).put("refresh_token_expires_in", 10000).also(tokenShape)
        private fun installation(): JSONObject = JSONObject().put("id", 45).put("app_id", 73).put("app_slug", "rapier-fixture")
            .put("account", JSONObject().put("id", 97)).put("suspended_at", JSONObject.NULL).put("repository_selection", "selected")
            .put("permissions", JSONObject().put("contents", "write").put("metadata", "read")).also(installationShape)
        private fun repository(): JSONObject = JSONObject().put("id", 501).put("node_id", "R_fixture501").put("full_name", "owner/notes")
            .put("owner", JSONObject().put("id", 97)).put("default_branch", "main").put("permissions", JSONObject().put("push", true))
            .put("archived", false).put("disabled", false).also(repositoryShape)
        val exchange = object : Exchange {
            override fun abort() {}
            override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
                request.admission?.invoke()
                val uri = URI(request.url)
                calls += uri.path
                yes(request.headers.none { it.first.lowercase() in setOf("origin", "referer") || it.first.lowercase().startsWith("sec-fetch-") },
                    "Native requests must not impersonate browser provenance")
                val body: JSONObject
                if (uri.host == "rapier.website") {
                    yes(request.method == "POST" && request.body == null, "Worker exchange uses one JSON POST")
                    val input = JSONObject(String(request.bodyBytes ?: error("JSON missing"), Charsets.UTF_8))
                    yes(input.opt("clientId") == registration.clientId && !input.has("clientSecret"), "Public client only")
                    body = when (uri.path) {
                        "/api/github/oauth/token" -> {
                            exchanges++
                            yes(input.keys().asSequence().toSet() == setOf("clientId", "redirectUri", "code", "verifier"), "Exact AS608 code exchange shape")
                            yes(input.opt("redirectUri") == GitHubRegistration.REDIRECT.toString(), "Exact callback forwarded")
                            yes(row().opt("phase") == "issuing", "Code phase durably consumed before exchange")
                            val actual = Base64.getUrlEncoder().withoutPadding().encodeToString(
                                MessageDigest.getInstance("SHA-256").digest(input.getString("verifier").toByteArray(Charsets.US_ASCII)))
                            yes(actual == challenge, "S256 challenge binds forwarded verifier")
                            if (tokenFailure) throw IOException("fixture lost token response")
                            token()
                        }
                        "/api/github/oauth/refresh" -> {
                            refreshes++
                            yes(input.keys().asSequence().toSet() == setOf("clientId", "refreshToken"), "Exact AS608 refresh shape")
                            yes(row().opt("phase") == "refreshing" && input.opt("refreshToken") == "ghr_fixture", "Source fenced before rotation")
                            if (refreshFailure) throw IOException("fixture lost refresh response")
                            token()
                        }
                        else -> error("Unexpected Worker endpoint")
                    }
                    beforeTokenReturn()
                } else {
                    yes(uri.host == "api.github.com" && request.method == "GET", "Discovery uses fixed API origin")
                    apiCalls++
                    yes(!row().isNull("access") && !row().isNull("refresh"), "Complete credential pair precedes discovery")
                    yes(request.headers.single { it.first == "Authorization" }.second == "Bearer " + row().getString("access"), "Discovery uses saved access")
                    body = when (uri.path) {
                        "/user" -> {
                            users++
                            yes(row().opt("phase") == "issued", "Only sealed issuance reaches identity")
                            if (identityFailure) throw IOException("fixture lost identity response")
                            JSONObject().put("id", userId)
                        }
                        "/user/installations" -> {
                            installPages++
                            val page = fields(uri).getValue("page").toInt()
                            yes(fields(uri)["per_page"] == "100", "Complete bounded installation pages")
                            val rows = JSONArray()
                            if (pageInstallations && page == 1) repeat(100) { rows.put(JSONObject().put("id", 1000 + it).put("app_slug", "other")) }
                            else { rows.put(installation()); if (duplicateInstallations) rows.put(installation()) }
                            JSONObject().put("total_count", if (pageInstallations) { if (page == 2 && badPageTotal) 102 else 101 } else rows.length()).put("installations", rows)
                        }
                        "/user/installations/45/repositories" -> {
                            val rows = JSONArray(); repeat(repoCount) { rows.put(repository()) }
                            JSONObject().put("total_count", repoCount).put("repositories", rows)
                        }
                        else -> error("Unexpected discovery endpoint")
                    }
                }
                val bytes = body.toString().toByteArray(Charsets.UTF_8)
                yes(bytes.size <= maxBytes, "Fixture stays within admitted response budget")
                sink.write(bytes)
                return Exchange.Response(200, mapOf("Content-Type" to "application/json", "Content-Length" to bytes.size.toString()), bytes.size.toLong())
            }
        }
        fun owner() = GitHubSignIn(::slot, exchange) { now }
        fun install(): URI {
            val step = owner().begin("Rapier", registration, true, custody)
            yes(step.custody == custody && row().opt("phase") == "install", "Installation phase precedes browser")
            val url = step.uri ?: error("Installation URL missing")
            yes(fields(url).getValue("state").length == 43 && url.path == "/apps/rapier-fixture/installations/new", "Random installation state and fixed App")
            yes(owner().resume(custody).uri == url, "Recreated owner reopens same installation phase")
            return url
        }
        fun setup(url: URI): URI = URI(GitHubRegistration.REDIRECT.toString() + "?installation_id=45&setup_action=install&state=" + fields(url).getValue("state"))
        fun authorize(url: URI = install()): URI {
            val callback = setup(url)
            val result = owner().complete(callback).uri ?: error("PKCE URL missing")
            val values = fields(result); challenge = values.getValue("code_challenge")
            yes(values["scope"] == "offline_access" && values["code_challenge_method"] == "S256", "Only supported expiring-token scope and S256")
            yes(values["state"] != fields(url)["state"] && row().opt("phase") == "authorize", "Independent OAuth state persisted")
            yes(owner().resume(custody).uri == result, "Recreated owner reopens same authorization phase")
            refused("OAUTH_STATE") { owner().complete(callback) }
            return result
        }
        fun code(url: URI) = URI(GitHubRegistration.REDIRECT.toString() + "?code=fixture_code&state=" + fields(url).getValue("state"))
        fun signedIn(): URI {
            val callback = code(authorize())
            yes(owner().complete(callback).uri == null, "Issued enrollment returns no additional browser URL")
            return callback
        }
        fun selected(): GitHubRepository {
            signedIn()
            return owner().select(custody, owner().repositories(custody).single().repositoryId)
        }
    }
    fun run(): JSONObject {
        checks = 0
        val groups = mutableListOf<String>()
        fun group(name: String, block: () -> Unit) { block(); groups += name }
        group("ordinary queued work waits while the sign-in route is still pending") {
            val w = World(); val selected = w.selected()
            refused("OAUTH_CUSTODY") { w.owner().bearer(w.custody, selected, ordinary = true) }
            yes(w.owner().bearer(w.custody, selected) == "ghu_fixture", "The approval proof still reads the bearer")
            w.owner().approved(w.custody)
            yes(w.owner().bearer(w.custody, selected, ordinary = true) == "ghu_fixture", "Once approved, ordinary work asks again and goes")
        }
        group("sealed phases, identity and destination survive recreation") {
            val w = World(); val callback = w.signedIn()
            yes(w.owner().pending()?.phase == "ready", "Ready enrollment remains recoverable")
            val selected = w.owner().select(w.custody, w.owner().repositories(w.custody).single().repositoryId)
            yes(w.owner().selected(w.custody) == selected && w.owner().folder(w.custody) == "Rapier", "Exact destination survives owner recreation")
            yes(w.owner().bearer(w.custody, selected) == "ghu_fixture", "Selected destination receives its credential")
            refused("OAUTH_STATE") { w.owner().complete(callback) }
            val calls = w.calls.size
            refused("AUTHORITY") { w.owner().bearer(w.custody, selected.copy(repositoryId = 999)) }
            yes(w.calls.size == calls, "Wrong destination refused before network")
            w.owner().approved(w.custody)
            yes(w.owner().pending() == null && w.owner().unfinished(listOf(w.custody)).isEmpty(), "Approval clears only callback route")
        }
        group("exact App Link, unique callback fields and bound states") {
            val w = World(); val initial = w.install(); val good = w.setup(initial).toString()
            listOf(good.replace("https:", "http:"), good.replace("rapier.website", "example.com"),
                good.replace("rapier.website", "rapier.website:443"), good.replace("rapier.website", "user@rapier.website"),
                good.replace("/sync/github?", "/sync/github/?"), good.replace("/sync/github?", "/sync/%67ithub?"), good + "#fragment").forEach {
                refused("OAUTH_REDIRECT") { w.owner().complete(URI(it)) }
            }
            listOf(good + "&state=extra", good + "&code=automatic", good + "&unknown=1",
                good.replace(fields(initial).getValue("state"), "different"), good.replace("installation_id=45", "installation_id=0")).forEach {
                refused("OAUTH_STATE") { w.owner().complete(URI(it)) }
            }
            yes(w.exchanges == 0 && w.owner().pending()?.phase == "install", "Wrong callbacks cannot consume installation")
            val authorization = w.authorize(initial); val code = w.code(authorization).toString()
            refused("OAUTH_STATE") { w.owner().complete(URI(code + "&code=other")) }
            refused("OAUTH_STATE") { w.owner().complete(URI(code + "&unknown=1")) }
            w.owner().complete(URI(code))
        }
        group("matching denial or invalid code consumes only its phase") {
            val w = World(); val auth = w.authorize(); val state = fields(auth).getValue("state")
            refused("OAUTH_STATE") { w.owner().complete(URI(GitHubRegistration.REDIRECT.toString() + "?error=denied&state=other")) }
            yes(w.owner().pending()?.phase == "authorize", "Wrong denial cannot consume another attempt")
            refused("OAUTH_DENIED") { w.owner().complete(URI(GitHubRegistration.REDIRECT.toString() + "?error=denied&state=" + state)) }
            refused("OAUTH_STATE") { w.owner().complete(w.code(auth)) }
            yes(w.exchanges == 0 && w.row().opt("phase") == "denied", "Matching denial is durable")
            val empty = World(); val emptyAuth = empty.authorize()
            refused("OAUTH_DENIED") { empty.owner().complete(URI(empty.code(emptyAuth).toString().replace("code=fixture_code", "code="))) }
            refused("OAUTH_STATE") { empty.owner().complete(empty.code(emptyAuth)) }
            val expired = World(); val url = expired.install(); expired.now += 600_001
            refused("OAUTH_STATE") { expired.owner().complete(expired.setup(url)) }
            refused("OAUTH_STATE") { expired.owner().resume(expired.custody) }
        }
        group("invalid issuance preserves known credentials without discovery") {
            val changes = listOf<(JSONObject) -> Unit>({ it.put("scope", "repo") }, { it.remove("refresh_token") },
                { it.put("expires_in", 28_801) }, { it.put("refresh_token_expires_in", 15_897_601) },
                { it.put("account_id", 97) }, { it.put("token_type", "MAC") })
            changes.forEach { change ->
                val w = World(); w.tokenShape = change
                refused("OAUTH_RESPONSE") { w.owner().complete(w.code(w.authorize())) }
                yes(w.row().opt("phase") == "refused" && w.row().opt("access") == "ghu_fixture" && w.users == 0, "Unusable response held in custody")
            }
        }
        group("lost code response is never exchanged again, including Forget") {
            val w = World(); w.tokenFailure = true; val callback = w.code(w.authorize())
            refused("OAUTH_NETWORK") { w.owner().complete(callback) }
            refused("OAUTH_STATE") { w.owner().complete(callback) }
            yes(w.exchanges == 1 && w.row().opt("phase") == "issuing", "Unknown exchange stays fenced")
            val calls = w.calls.size; val outcome = w.owner().forget(w.custody)
            yes(w.calls.size == calls && outcome.localRemoved && !outcome.revoked && outcome.providerActionRequired, "Forget removes local custody without guessing revoke")
        }
        group("identity recovery reuses sealed pair without another exchange") {
            val w = World(); w.identityFailure = true
            refused("OAUTH_NETWORK") { w.owner().complete(w.code(w.authorize())) }
            yes(w.row().getString("refresh") == "ghr_fixture" && w.row().getString("phase") == "issued", "Pair remains after identity failure")
            w.identityFailure = false
            yes(w.owner().repositories(w.custody).single().accountId == 97L && w.exchanges == 1, "Discovery safely resumes")
            val rotated = World(); val selected = rotated.selected(); rotated.owner().approved(rotated.custody)
            rotated.now += 3_600_001; rotated.identityFailure = true
            refused("OAUTH_NETWORK") { rotated.owner().bearer(rotated.custody, selected) }
            yes(rotated.owner().resume(rotated.custody).uri == null, "Approved rotation resumes identity without a callback route")
            rotated.identityFailure = false
            yes(rotated.owner().bearer(rotated.custody, selected) == "ghu_rotated" && rotated.refreshes == 1, "Identity recovery does not rotate again")
            rotated.owner().forget(rotated.custody)
            yes(rotated.owner().unfinished(listOf(rotated.custody)).single().kind == UnfinishedKind.FORGET, "Interrupted public removal remains a Forget recovery")
        }
        group("uncertain refresh family cannot be retried or used") {
            val w = World(); val selected = w.selected(); w.owner().approved(w.custody); w.now += 3_600_001; w.refreshFailure = true
            refused("OAUTH_NETWORK") { w.owner().bearer(w.custody, selected) }
            refused("OAUTH_CUSTODY") { w.owner().bearer(w.custody, selected) }
            yes(w.refreshes == 1 && w.row().getString("refresh") == "ghr_fixture", "Source retained but unusable after uncertainty")
            yes(w.owner().unfinished(listOf(w.custody)).single().kind == UnfinishedKind.FORGET, "Unknown rotation offers recovery")
            val calls = w.calls.size; w.owner().forget(w.custody)
            yes(w.calls.size == calls, "Forget never rotates uncertain family")
        }
        group("rotated identities cannot drift and invalid successors retain source") {
            val w = World(); val selected = w.selected(); w.now += 3_600_001; w.userId = 12
            refused("AUTHORITY") { w.owner().bearer(w.custody, selected) }
            yes(w.row().getString("access") == "ghu_rotated" && w.row().getString("phase") == "refused", "Unusable successor remains sealed")
            val invalid = World(); val before = invalid.selected(); invalid.now += 3_600_001; invalid.tokenShape = { it.remove("refresh_token") }
            refused("OAUTH_RESPONSE") { invalid.owner().bearer(invalid.custody, before) }
            val retained = invalid.row().getJSONArray("retained")
            yes((0 until retained.length()).map { retained.getString(it) }.toSet() == setOf("ghu_fixture", "ghr_fixture", "ghu_rotated"), "Known source and partial successor retained")
        }
        group("installation hint cannot authorize a different or broad grant") {
            val changes = listOf<(JSONObject) -> Unit>({ it.put("app_id", 74) }, { it.put("app_slug", "other") },
                { it.put("repository_selection", "all") }, { it.getJSONObject("permissions").put("issues", "read") },
                { it.put("suspended_at", "2026-12-03") })
            changes.forEach { change ->
                val w = World(); w.installationShape = change
                refused("AUTHORITY") { w.owner().complete(w.code(w.authorize())) }
                yes(w.owner().selected(w.custody) == null, "Unproved installation cannot bind destination")
            }
            val duplicate = World(); duplicate.duplicateInstallations = true
            refused("RESPONSE") { duplicate.owner().complete(duplicate.code(duplicate.authorize())) }
        }
        group("exactly one writable repository belongs to the verified account") {
            for (count in listOf(0, 2)) {
                val w = World(); w.repoCount = count; w.signedIn()
                refused("AUTHORITY") { w.owner().repositories(w.custody) }
                yes(w.owner().selected(w.custody) == null, "Ambiguous or empty repository set is not bound")
            }
            listOf<Pair<String, (JSONObject) -> Unit>>("AUTHORITY" to { it.getJSONObject("owner").put("id", 98) },
                "PERMISSION" to { it.getJSONObject("permissions").put("push", false) }, "PERMISSION" to { it.put("archived", true) },
                "PERMISSION" to { it.remove("disabled") }, "RESPONSE" to { it.put("node_id", 123) }).forEach { (code, change) ->
                val w = World(); w.repositoryShape = change; w.signedIn()
                refused(code) { w.owner().repositories(w.custody) }
            }
        }
        group("complete installation pages require a stable count and unique IDs") {
            val w = World(); w.pageInstallations = true; w.signedIn()
            yes(w.installPages == 2 && w.owner().repositories(w.custody).size == 1, "Selected App can occur after the first page")
            val bad = World(); bad.pageInstallations = true; bad.badPageTotal = true
            refused("RESPONSE") { bad.owner().complete(bad.code(bad.authorize())) }
        }
        group("admission loss cannot discard already issued siblings") {
            val w = World(); val callback = w.code(w.authorize()); var allowed = true
            w.beforeTokenReturn = { allowed = false }
            refused("PRO_REQUIRED") {
                CredentialAdmission.withAdmission({ if (!allowed) throw Refusal("PRO_REQUIRED", "fixture admission ended") }) { w.owner().complete(callback) }
            }
            yes(w.row().getString("access") == "ghu_fixture" && w.row().getString("refresh") == "ghr_fixture" && w.users == 0,
                "Response pair reaches custody before next admission check")
        }
        group("failed custody fences this process before any identity request") {
            val w = World(); val callback = w.code(w.authorize()); w.failIssuedWrite = true
            refused("STORAGE") { w.owner().complete(callback) }
            refused("OAUTH_CUSTODY") { w.owner().repositories(w.custody) }
            yes(w.users == 0 && w.exchanges == 1, "Failed custody cannot escape through another owner")
        }
        return JSONObject().put("checks", checks).put("groups", JSONArray(groups)).put("liveAccount", false).put("installedAppLink", false)
    }
}

fun main() { println(GitHubSignInCases.run()) }
