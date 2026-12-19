package app.rapier.sync

import android.app.Application
import android.content.Intent
import android.net.Uri
import java.io.File
import java.io.OutputStream
import java.net.URI
import java.net.URLDecoder
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = Application::class)
class WorkspaceSignInTest {
    private val resource = "https://workspace.example"
    private val server = "https://team.cloudflareaccess.com"

    private class Http(val resource: String, val server: String) : Exchange {
        val calls = mutableListOf<Exchange.Request>(); var revoke = true; val files = linkedMapOf<String, Pair<ByteArray, String>>(); var n = 0
        override fun abort() {}
        private fun form(text: String) = text.split('&').associate { val p = it.split('=', limit = 2); URLDecoder.decode(p[0], "UTF-8") to URLDecoder.decode(p.getOrElse(1) { "" }, "UTF-8") }
        override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
            request.admission?.invoke(); calls += request
            var status = 200; val headers = mutableMapOf<String, String>()
            val url = URI(request.url)
            val body: ByteArray = when {
                request.url == "$resource/.well-known/cloudflare-access-protected-resource/" ->
                    JSONObject().put("protected", true).put("resource", resource).put("authorization_servers", JSONArray(listOf(server))).toString().toByteArray()
                request.url == "$server/.well-known/oauth-authorization-server" -> JSONObject().put("issuer", server)
                    .put("authorization_endpoint", "$server/cdn-cgi/access/oauth/authorization").put("token_endpoint", "$server/cdn-cgi/access/oauth/token")
                    .put("revocation_endpoint", "$server/cdn-cgi/access/oauth/revoke").put("registration_endpoint", "$server/cdn-cgi/access/oauth/registration")
                    .put("token_endpoint_auth_methods_supported", JSONArray(listOf("none"))).put("grant_types_supported", JSONArray(listOf("authorization_code", "refresh_token")))
                    .put("response_types_supported", JSONArray(listOf("code"))).put("code_challenge_methods_supported", JSONArray(listOf("S256"))).toString().toByteArray()
                request.url == "$server/cdn-cgi/access/oauth/registration" -> JSONObject(String(request.bodyBytes!!)).put("client_id", "public-client").toString().toByteArray()
                request.url == "$server/cdn-cgi/access/oauth/token" -> {
                    assertEquals(resource, form(String(request.bodyBytes!!))["resource"])
                    JSONObject().put("access_token", "opaque-access").put("refresh_token", "opaque-refresh").put("resource", "$resource/")
                        .put("token_type", "Bearer").put("expires_in", 900).toString().toByteArray()
                }
                request.url == "$server/cdn-cgi/access/oauth/revoke" -> { if (!revoke) status = 503; ByteArray(0) }
                url.path == "/workspace/files" -> {
                    assertTrue(request.headers.contains("Authorization" to "Bearer opaque-access"))
                    assertTrue(request.headers.none { it.first.equals("Cookie", true) })
                    val q = form(url.rawQuery)
                    if (q.containsKey("prefix")) JSONObject().put("files", JSONArray(files.map { (p, f) -> JSONObject().put("path", p).put("bytes", f.first.size).put("etag", f.second) })).put("complete", true).toString().toByteArray()
                    else {
                        val path = q.getValue("path"); val tags = request.headers.toMap()
                        when (request.method) {
                            "PUT" -> if (tags["If-None-Match"] == "*" && path in files || tags["If-Match"]?.let { it != "\"${files[path]?.second}\"" } == true) status = 412
                                else files[path] = request.bodyBytes!!.copyOf() to "e${++n}"
                            "DELETE" -> status = if (files[path] == null) 404 else if (tags["If-Match"] != "\"${files[path]!!.second}\"") 412 else { files.remove(path); 204 }
                        }
                        if (status == 200) files[path]?.let { headers["ETag"] = "\"${it.second}\"" } ?: run { status = 404 }
                        if (request.method == "GET") files[path]?.first ?: ByteArray(0) else ByteArray(0)
                    }
                }
                else -> error("unexpected request ${request.url}")
            }
            sink.write(body); headers["Content-Length"] = body.size.toString()
            return Exchange.Response(status, headers, body.size.toLong())
        }
    }

    private class World {
        val base: File = File(RuntimeEnvironment.getApplication().noBackupFilesDir, "w" + System.nanoTime()).also { it.mkdirs() }
        val slots = File(base, "slots").also { it.mkdirs() }; val monitor = Any()
        fun slot(name: String) = object : CredentialSlot {
            override val monitor = this@World.monitor
            private val file = File(slots, name)
            override fun read() = if (file.isFile) file.readBytes() else null
            override fun write(bytes: ByteArray) { file.writeBytes(bytes) }
            override fun remove() { file.delete() }
        }
        val http = Http("https://workspace.example", "https://team.cloudflareaccess.com")
        fun access(qualified: Boolean = true) = NativeAccess(base, slot = ::slot, exchange = { http }, qualified = qualified, durability = Durable.JVM)
    }
    private fun refuses(action: () -> Unit): Refusal = try { action(); throw AssertionError("not refused") } catch (e: Refusal) { e }
    private fun callback(sign: URI, issuer: String = server): String {
        val state = sign.rawQuery.split('&').first { it.startsWith("state=") }.substringAfter('=')
        return AccessProtocol.REDIRECT.toString() + "?" + AccessProtocol.form("state" to URLDecoder.decode(state, "UTF-8"), "code" to "one-shot", "iss" to issuer)
    }

    @Test fun unqualifiedIsUnavailableAndSendsNothing() {
        val w = World(); val access = w.access(qualified = false)
        assertEquals("unavailable", access.status())
        assertEquals("UNAVAILABLE", refuses { access.selectWorkspace(resource) }.code)
        assertTrue(w.http.calls.isEmpty())
    }

    @Test fun selectedThenAuthorizingThenSignedInThenApproved() {
        val w = World(); val access = w.access()
        assertEquals("unselected", access.status())
        access.selectWorkspace(resource); assertEquals("selected", access.status())
        val sign = access.signIn(); assertEquals("authorizing", access.status())
        assertEquals("$server/cdn-cgi/access/oauth/authorization", sign.scheme + "://" + sign.host + sign.path)
        assertTrue(sign.rawQuery.contains("resource=") && sign.rawQuery.contains("code_challenge_method=S256") && !sign.rawQuery.contains("scope="))
        assertTrue(sign.rawQuery.contains("redirect_uri=" + java.net.URLEncoder.encode(AccessProtocol.REDIRECT.toString(), "UTF-8")))
        access.finishSignIn(callback(sign)); assertEquals("signed-in", access.status())
        val id = access.approve(true)
        val place = PlainDestinations(File(w.base, "plain")).approved().single()
        assertEquals(id, place.id); assertEquals("workspace", place.service)
        val store = w.access().open(place)
        val rev = store.put("notes", "a.md", "# a\n".toByteArray(), PlainCondition.IfAbsent)
        store.beginPoll(); assertEquals(listOf("a.md"), store.list("notes").map { it.name })
        assertTrue(store.remove("notes", "a.md", rev)); assertFalse("notes/a.md" in w.http.files)
    }

    @Test fun aWrongIssuerOrReplayedReturnIsRefused() {
        val w = World(); val access = w.access(); access.selectWorkspace(resource); val sign = access.signIn()
        assertEquals("OAUTH_ISSUER", refuses { access.finishSignIn(callback(sign, "https://other.cloudflareaccess.com")) }.code)
        assertTrue(w.http.calls.none { it.url.endsWith("/token") })
        val good = callback(sign)
        refuses { access.finishSignIn(good) }
        assertTrue(w.http.calls.none { it.url.endsWith("/token") })
    }

    @Test fun signOutRemovesTheDestinationOrKeepsItUntilRevoked() {
        val w = World(); val access = w.access(); access.selectWorkspace(resource); access.finishSignIn(callback(access.signIn())); access.approve(true)
        w.http.revoke = false
        val pending = w.access().signOut()
        assertFalse(pending.localRemoved); assertEquals(2, pending.pendingTokens)
        assertEquals("revocation-pending", w.access().status())
        assertEquals(1, PlainDestinations(File(w.base, "plain")).approved().size)
        w.http.revoke = true
        assertTrue(w.access().signOut().localRemoved)
        assertTrue(PlainDestinations(File(w.base, "plain")).approved().isEmpty())
        val after = w.access(); assertEquals("paused", after.status()); after.resume(); assertEquals("unselected", after.status())
    }

    @Test fun theCallbackDoorStaysShutUntilQualified() {
        org.junit.Assume.assumeFalse(BuildConfig.WORKSPACE_QUALIFIED)
        assertFalse(BuildConfig.WORKSPACE_QUALIFIED)
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(AccessProtocol.REDIRECT.toString() + "?state=s&code=c&iss=$server"))
        val controller = Robolectric.buildActivity(WorkspaceCallbackActivity::class.java, intent).create()
        try { assertNull(shadowOf(controller.get()).nextStartedActivity) } finally { controller.destroy() }
    }
}
