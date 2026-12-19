package app.rapier.sync

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.OutputStream
import java.net.URI
import java.net.URLDecoder
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject


private val custody = "a".repeat(32)
private fun fields(query: String?) = (query ?: "").split('&').filter { it.isNotEmpty() }.associate {
    val pair = it.split('=', limit = 2); URLDecoder.decode(pair[0], "UTF-8") to URLDecoder.decode(pair.getOrElse(1) { "" }, "UTF-8")
}
private fun b64(text: String) = Base64.getUrlEncoder().withoutPadding().encodeToString(text.toByteArray())
private fun idToken(iss: String, aud: Any, sub: String) = b64("{\"alg\":\"RS256\"}") + "." + b64(JSONObject().put("iss", iss).put("aud", aud).put("sub", sub).toString()) + ".c2lnbmF0dXJl"

private val MONITOR = Any()
private class MemorySlot(private val file: File, override val monitor: Any = MONITOR) : CredentialSlot {
    override fun read(): ByteArray? = file.takeIf { it.isFile }?.readBytes()
    override fun write(bytes: ByteArray) = Durable.JVM.write(file, bytes)
    override fun remove() { file.delete() }
}

private class Tokens : ProviderOAuth {
    val forms = mutableListOf<Map<String, String>>()
    val revoked = mutableListOf<String>()
    var reply: (Map<String, String>) -> JSONObject = { JSONObject() }
    override fun token(form: String): ByteArray { val f = fields(form); forms += f; return reply(f).toString().toByteArray() }
    override fun revoke(access: String) { revoked += access }
}

private class Rest(val handler: (Exchange.Request, OutputStream) -> Exchange.Response) : Exchange {
    val requests = mutableListOf<Exchange.Request>()
    override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response { requests += request; return handler(request, sink) }
    override fun abort() {}
}
private fun reply(sink: OutputStream, status: Int, body: String = "", headers: Map<String, String> = emptyMap()): Exchange.Response {
    val bytes = body.toByteArray(); sink.write(bytes); return Exchange.Response(status, headers + ("Content-Length" to bytes.size.toString()), bytes.size.toLong())
}

fun main(args: Array<String>) {
    val work = File(args.single()).apply { mkdirs() }
    var checks = 0
    val cells = linkedSetOf<String>()
    fun yes(value: Boolean, label: String) { if (!value) throw AssertionError(label); checks++ }
    fun refuses(code: String, label: String, block: () -> Unit) {
        val got = try { block(); null } catch (e: Refusal) { e.code }
        yes(got == code, "$label: refused as $got, not $code")
    }
    var now = 1_000_000L
    val driveClient = "123456789012-abcdefghij0123456789.apps.googleusercontent.com"
    val oneDriveClient = "0f0e0d0c-1b1a-2c2b-3d3c-4f4e4d4c4b4a"
    val driveRedirect = URI("app.rapier.sync:/oauth2redirect")
    val oneDriveRedirect = URI("https://rapier.website/sync/onedrive")
    val google = "https://accounts.google.com"; val microsoft = "https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0"
    val driveScope = "openid https://www.googleapis.com/auth/drive.file"

    val drive = ProviderRegistration(OAuthServices.DRIVE, driveClient, driveRedirect)
    val oneDrive = ProviderRegistration(OAuthServices.ONEDRIVE, oneDriveClient, oneDriveRedirect)
    refuses("NOT_CONFIGURED", "a Drive client id that is not Google's") { ProviderRegistration(OAuthServices.DRIVE, "fixture-client", driveRedirect) }
    refuses("NOT_CONFIGURED", "a OneDrive app-scheme redirect") { ProviderRegistration(OAuthServices.ONEDRIVE, oneDriveClient, driveRedirect) }
    refuses("NOT_CONFIGURED", "a Dropbox app-scheme redirect") { DropboxRegistration("fixture-client", driveRedirect, true) }
    refuses("NOT_CONFIGURED", "an app scheme with an authority") { ProviderRegistration(OAuthServices.DRIVE, driveClient, URI("app.rapier.sync://host/oauth2redirect")) }
    refuses("NOT_CONFIGURED", "a cleartext redirect") { ProviderRegistration(OAuthServices.ONEDRIVE, oneDriveClient, URI("http://rapier.website/sync/onedrive")) }
    refuses("NOT_CONFIGURED", "a Cloudflare app-scheme redirect") { CloudflareRegistration("client", driveRedirect, listOf("r2.read")) }
    cells += "P4-PROVIDERS-01/registration"

    fun account(service: OAuthService<*>, name: String, tokens: Tokens) = when (service) {
        OAuthServices.DRIVE -> ProviderAccount(OAuthServices.DRIVE, custody, MemorySlot(File(work, name)), tokens) { now }
        else -> ProviderAccount(OAuthServices.ONEDRIVE, custody, MemorySlot(File(work, name)), tokens) { now }
    }
    fun callback(uri: URI, redirect: URI) = URI("$redirect?state=${fields(uri.rawQuery).getValue("state")}&code=one-shot")
    val driveTokens = Tokens()
    val googleAccount = ProviderAccount(OAuthServices.DRIVE, custody, MemorySlot(File(work, "drive")), driveTokens) { now }
    val started = googleAccount.begin(drive, true)
    val asked = fields(started.rawQuery)
    yes(started.host == "accounts.google.com" && asked["scope"] == driveScope && asked["access_type"] == "offline" &&
        asked["redirect_uri"] == driveRedirect.toString() && asked["code_challenge_method"] == "S256" && "client_secret" !in asked, "Google is asked for drive.file and identity, by PKCE, with no secret")
    driveTokens.reply = { JSONObject().put("access_token", "g-access-1").put("refresh_token", "g-refresh-1").put("token_type", "Bearer").put("expires_in", 3599)
        .put("scope", driveScope).put("id_token", idToken(google, driveClient, "1170")) }
    googleAccount.complete(callback(started, driveRedirect))
    yes(driveTokens.forms.single()["code_verifier"]!!.length == 43 && driveTokens.forms.single()["redirect_uri"] == driveRedirect.toString(), "the code is exchanged once, with its verifier")
    val driveDestination = googleAccount.enroll { v, bearer -> yes(v == custody && bearer() == "g-access-1", "enrollment gets the bound custody and the saved bearer"); "folder-1" }
    yes(driveDestination == DriveDestination("0".repeat(32), "google:1170", "folder-1", custody), "the destination binds the ID token's subject and the enrolled folder")
    yes(googleAccount.bearer(driveDestination.withId("1".repeat(32))) == "g-access-1", "the bearer serves its own destination")
    refuses("AUTHORITY", "another Google account's destination") { googleAccount.bearer(driveDestination.copy(account = "google:9999")) }
    now += 4_000_000
    driveTokens.reply = { JSONObject().put("access_token", "g-access-2").put("token_type", "Bearer").put("expires_in", 3599).put("id_token", idToken(google, driveClient, "1170")) }
    yes(googleAccount.bearer(driveDestination) == "g-access-2" && driveTokens.forms.last()["refresh_token"] == "g-refresh-1" && "scope" !in driveTokens.forms.last(), "a refresh keeps the grant and asks Google for no new scope")
    now += 4_000_000
    driveTokens.reply = { JSONObject().put("access_token", "g-access-3").put("token_type", "Bearer").put("expires_in", 3599).put("id_token", idToken(google, driveClient, "2222")) }
    refuses("OAUTH_RESPONSE", "a refresh naming another Google account") { googleAccount.bearer(driveDestination) }
    yes(driveTokens.revoked.contains("g-access-3"), "an access token issued for the wrong account is revoked, not kept")
    cells += "P4-DRIVE-01/sign-in"

    val bad = listOf(
        "no ID token" to JSONObject().put("scope", driveScope),
        "another audience" to JSONObject().put("scope", driveScope).put("id_token", idToken(google, "other.apps.googleusercontent.com", "1170")),
        "another issuer" to JSONObject().put("scope", driveScope).put("id_token", idToken("https://evil.test", driveClient, "1170")),
        "Drive unticked" to JSONObject().put("scope", "openid").put("id_token", idToken(google, driveClient, "1170")),
        "a broader grant" to JSONObject().put("scope", "$driveScope https://www.googleapis.com/auth/drive").put("id_token", idToken(google, driveClient, "1170")),
        "an unreadable ID token" to JSONObject().put("scope", driveScope).put("id_token", "not.a.token"),
    )
    for ((index, case) in bad.withIndex()) {
        val tokens = Tokens(); val owner = account(OAuthServices.DRIVE, "drive-bad-$index", tokens)
        val uri = owner.begin(drive, true)
        tokens.reply = { case.second.put("access_token", "bad-access-$index").put("refresh_token", "bad-refresh-$index").put("token_type", "Bearer").put("expires_in", 3599) }
        refuses(if (case.first == "Drive unticked" || case.first == "a broader grant") "OAUTH_SCOPE" else "OAUTH_RESPONSE", case.first) { owner.complete(callback(uri, driveRedirect)) }
        yes(tokens.revoked == listOf("bad-access-$index"), "${case.first}: the issued grant was revoked")
    }
    cells += "P4-DRIVE-01/refused-grants"

    val forgetTokens = Tokens(); val leaving = account(OAuthServices.DRIVE, "drive-forget", forgetTokens)
    val leavingUri = leaving.begin(drive, true)
    forgetTokens.reply = { JSONObject().put("access_token", "f-access").put("refresh_token", "f-refresh").put("token_type", "Bearer").put("expires_in", 3599).put("scope", driveScope).put("id_token", idToken(google, driveClient, "1170")) }
    leaving.complete(callback(leavingUri, driveRedirect))
    val forgot = leaving.forget()
    yes(forgot.revoked && forgot.localRemoved && forgetTokens.revoked == listOf("f-access") && !File(work, "drive-forget").exists(), "Forget revokes the Google grant, then removes custody")
    cells += "P4-DRIVE-01/forget"

    val msTokens = Tokens(); val ms = ProviderAccount(OAuthServices.ONEDRIVE, custody, MemorySlot(File(work, "onedrive")), msTokens) { now }
    val msUri = ms.begin(oneDrive, true); val msAsked = fields(msUri.rawQuery)
    yes(msUri.host == "login.microsoftonline.com" && msAsked["scope"] == "openid offline_access https://graph.microsoft.com/Files.ReadWrite.AppFolder" && msAsked["response_mode"] == "query", "Microsoft is asked for the app folder only")
    msTokens.reply = { JSONObject().put("access_token", "m-access-1").put("refresh_token", "m-refresh-1").put("token_type", "Bearer").put("expires_in", 3599)
        .put("scope", "https://graph.microsoft.com/Files.ReadWrite.AppFolder openid profile email").put("id_token", idToken(microsoft, oneDriveClient, "AAAAAAAAAAAAAAAAAAAAAMdN")) }
    ms.complete(callback(msUri, oneDriveRedirect))
    val msDestination = ms.enroll { _, _ -> "D0C!101" }
    yes(msDestination == OneDriveDestination("0".repeat(32), "microsoft:AAAAAAAAAAAAAAAAAAAAAMdN", "D0C!101", custody), "the OneDrive destination binds the subject and the custody folder")
    now += 4_000_000
    msTokens.reply = { JSONObject().put("access_token", "m-access-2").put("refresh_token", "m-refresh-2").put("token_type", "Bearer").put("expires_in", 3599)
        .put("scope", "Files.ReadWrite.AppFolder").put("id_token", idToken(microsoft, oneDriveClient, "AAAAAAAAAAAAAAAAAAAAAMdN")) }
    yes(ms.bearer(msDestination) == "m-access-2" && msTokens.forms.last()["scope"] == "openid offline_access https://graph.microsoft.com/Files.ReadWrite.AppFolder", "a refresh asks Microsoft for the same scopes and takes its rotation")
    run {
        val tokens = Tokens(); val owner = account(OAuthServices.ONEDRIVE, "onedrive-broad", tokens); val uri = owner.begin(oneDrive, true)
        tokens.reply = { JSONObject().put("access_token", "broad").put("refresh_token", "broad-r").put("token_type", "Bearer").put("expires_in", 3599)
            .put("scope", "https://graph.microsoft.com/Files.ReadWrite.All openid").put("id_token", idToken(microsoft, oneDriveClient, "X")) }
        refuses("OAUTH_SCOPE", "a broader Microsoft grant") { owner.complete(callback(uri, oneDriveRedirect)) }
        yes(tokens.revoked.isEmpty() && !File(work, "onedrive-broad").exists(), "Microsoft has no revocation: the broader grant is dropped from this device, never used")
    }
    val msForgot = ms.forget()
    yes(!msForgot.revoked && msForgot.localRemoved && msForgot.providerActionRequired && msTokens.revoked.isEmpty() && !File(work, "onedrive").exists(),
        "Forget removes OneDrive custody and says the person must remove access at Microsoft; nothing is claimed revoked")
    refuses("OAUTH_UNREVOCABLE", "a OneDrive revocation call") { ProviderOAuthHttp(OAuthServices.ONEDRIVE, Rest { _, _ -> error("no network") }).revoke("x") }
    cells += "P4-ONEDRIVE-01/sign-in"

    run {
        val box = File(work, "setup").apply { mkdirs() }
        val destinations = DestinationStore(File(box, "destinations"))
        val dropboxKept = destinations.approve { DropboxDestination(it, "dbid:kept", "id:kept", custody) }
        val tokens = Tokens()
        val setup = ProviderSetup(OAuthServices.ONEDRIVE, MemorySlot(File(box, "onedrive-pending-route")),
            { v -> ProviderAccount(OAuthServices.ONEDRIVE, v, MemorySlot(File(box, "onedrive-$v")), tokens) { now } }, destinations) { _, _ -> "D0C!202" }
        yes(setup.status(custody).actions == setOf(ProviderSetupAction.BEGIN), "a fresh custody can begin")
        val uri = setup.begin(custody, oneDrive, true)
        yes(setup.status(custody).actions.contains(ProviderSetupAction.WAIT_FOR_CALLBACK), "setup waits for its callback")
        tokens.reply = { JSONObject().put("access_token", "s-access").put("refresh_token", "s-refresh").put("token_type", "Bearer").put("expires_in", 3599)
            .put("scope", "Files.ReadWrite.AppFolder openid").put("id_token", idToken(microsoft, oneDriveClient, "SUBJECT")) }
        val id = setup.complete(callback(uri, oneDriveRedirect))
        yes(destinations.resolve(id) == OneDriveDestination(id, "microsoft:SUBJECT", "D0C!202", custody) && setup.status(custody).approvedDestinationId == id, "the callback approves the enrolled folder")
        refuses("OAUTH_STATE", "a replayed callback") { setup.complete(callback(uri, oneDriveRedirect)) }
        val outcome = setup.forget(custody)
        yes(outcome.localRemoved && !File(box, "onedrive-pending-route").exists() && setup.status(custody).actions == setOf(ProviderSetupAction.BEGIN), "forget leaves nothing to resume")
        refuses("NOT_CONFIGURED", "the forgotten approval") { destinations.resolve(id) }
        yes((destinations.resolve(dropboxKept) as DropboxDestination).account == "dbid:kept", "the custody's Dropbox binding is untouched")
    }
    run {
        val store = DestinationStore(File(work, "bindings"))
        val a = store.approve { DriveDestination(it, "google:1", "f1", custody) }; val b = store.approve { OneDriveDestination(it, "microsoft:1", "D!1", custody) }
        yes(store.resolve(a) is DriveDestination && store.resolve(b) is OneDriveDestination && a != b, "Drive and OneDrive bindings keep their kind")
        refuses("CONFIG", "a Drive account that is not Google's") { DriveDestination("1".repeat(32), "dbid:x", "f1", custody) }
    }
    cells += "P4-PROVIDERS-01/setup"

    run {
        val posts = mutableListOf<String>()
        val cloudflare = CloudflareAccount(MemorySlot(File(work, "cloudflare")), { endpoint, form ->
            posts += endpoint
            if (endpoint == CloudflareOAuthHttp.TOKEN_ENDPOINT) JSONObject().put("access_token", "c-access").put("refresh_token", "c-refresh").put("token_type", "bearer")
                .put("expires_in", 3600).put("scope", "r2.read r2.write").toString().toByteArray() else ByteArray(0)
        }) { now }
        val registration = CloudflareRegistration("cloudflare-public-client", URI("https://rapier.website/sync/cloudflare"), listOf("r2.read", "r2.write"))
        yes(cloudflare.status() == CloudflareStatus(CloudflarePhase.EMPTY), "no Cloudflare sign-in yet")
        val place = R2Destination("0".repeat(32), "c".repeat(32), "notes-bucket", custody)
        refuses("CONSENT", "sign-in without account-wide consent") { cloudflare.begin(registration, place, false) }
        val uri = cloudflare.begin(registration, place, true)
        yes(cloudflare.status() == CloudflareStatus(CloudflarePhase.WAITING, "c".repeat(32), "notes-bucket"), "the screen sees the sign-in waiting, and for which bucket")
        cloudflare.complete(URI("https://rapier.website/sync/cloudflare?state=${fields(uri.rawQuery).getValue("state")}&code=one-shot"))
        yes(cloudflare.status().phase == CloudflarePhase.ACTIVE && cloudflare.approvedDestination() == place, "the callback leaves an active grant for exactly that bucket")
        yes(cloudflare.forget().revoked && cloudflare.status() == CloudflareStatus(CloudflarePhase.EMPTY) && posts.count { it == CloudflareOAuthHttp.REVOKE_ENDPOINT } == 2, "Forget revokes both tokens, then nothing is saved")
        File(work, "cloudflare").writeText("damaged")
        yes(cloudflare.status() == CloudflareStatus(CloudflarePhase.RECOVERY), "damaged custody reads as recovery, never as empty")
    }
    cells += "P4-CLOUDFLARE-01/status"

    println(JSONObject().put("checks", checks).put("cells", JSONArray(cells.toList())))
}
