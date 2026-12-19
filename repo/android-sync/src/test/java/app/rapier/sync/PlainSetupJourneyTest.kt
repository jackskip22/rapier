package app.rapier.sync

import android.app.Application
import android.content.Intent
import android.net.Uri
import java.io.File
import java.net.URI
import java.util.Base64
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
class PlainSetupJourneyTest {
    class Callback : OAuthCallbackActivity() {
        override val provider get() = current.service.id
        override val registered get() = current.redirect
        companion object { lateinit var current: ProviderRegistration }
    }
    private fun registrations() = listOf(
        DropboxRegistration("test-public-client", URI("https://example.test/sync/dropbox"), true),
        ProviderRegistration(OAuthServices.ONEDRIVE, "11111111-2222-4333-8444-555555555555", URI("https://example.test/sync/onedrive")),
    )
    private fun callback(registration: ProviderRegistration, raw: String, action: String = Intent.ACTION_VIEW): Intent? {
        Callback.current = registration
        val intent = Intent(action, Uri.parse(raw))
        val controller = Robolectric.buildActivity(Callback::class.java, intent).create()
        return try {
            val activity = controller.get()
            assertTrue(activity.isFinishing)
            assertNull(activity.intent.data)
            shadowOf(activity).nextStartedActivity
        } finally { controller.destroy() }
    }
    @Test fun onlyTheExactRegisteredCallbackReachesSetup() {
        for (registration in registrations()) {
            val raw = registration.redirect.toString() + "?code=fixture&state=fixture"
            val forwarded = callback(registration, raw)!!
            assertEquals(ProviderSetupActivity::class.java.name, forwarded.component!!.className)
            assertEquals(registration.service.id, forwarded.getStringExtra("provider"))
            assertEquals(raw, forwarded.dataString)
            assertNull(callback(registration, raw, Intent.ACTION_SEND))
            assertNull(callback(registration, registration.redirect.toString() + "/else?code=fixture"))
            assertNull(callback(registration, raw.replace(registration.redirect.scheme + ":", "wrong:")))
            assertNull(callback(registration, registration.redirect.toString() + "?code=" + "x".repeat(OAuthCallbackActivity.MAX_CALLBACK)))
        }
    }
    @Test fun restartedSignInKeepsItsFolderAndConsumesItsCallbackOnce() {
        for (registration in registrations()) journey(registration.service, registration)
    }
    @Test fun driveSignInDoesNotApproveWithoutStrongEtag() {
        val root = File(RuntimeEnvironment.getApplication().noBackupFilesDir, "drive-approval-${Durable.random()}")
        val destinations = PlainDestinations(root)
        var probeName = ""
        fun probe(v2: Boolean) = JSONObject().put("id", "probe-id").put(if (v2) "title" else "name", probeName)
            .put("mimeType", "application/octet-stream").put("parents", org.json.JSONArray().put(if (v2) JSONObject().put("id", "folder-fixture") else "folder-fixture"))
            .put("headRevisionId", "probe-head").put("version", "1").put(if (v2) "fileSize" else "size", "3")
            .also { if (v2) it.put("labels", JSONObject().put("trashed", false)) else it.put("trashed", false) }
        val exchange = object : Exchange {
            override fun send(request: Exchange.Request, sink: java.io.OutputStream, maxBytes: Long): Exchange.Response {
                val uri = URI(request.url)
                var headers = mapOf("Content-Type" to "application/json")
                val body = when {
                    request.method == "GET" && uri.path == "/drive/v3/files/folder-fixture" -> JSONObject().put("id", "folder-fixture").put("mimeType", "application/vnd.google-apps.folder")
                    request.method == "GET" && uri.path == "/drive/v3/files" -> {
                        assertTrue(uri.rawQuery.contains(".rapier-sync"))
                        JSONObject().put("files", org.json.JSONArray()).put("incompleteSearch", false)
                    }
                    request.method == "GET" && uri.path.endsWith("/generateIds") -> JSONObject().put("ids", org.json.JSONArray().put("probe-id"))
                    request.method == "POST" && uri.path == "/upload/drive/v3/files" -> {
                        probeName = JSONObject(String(request.bodyBytes!!)).getString("name")
                        assertTrue(probeName.startsWith(".rapier-plain-check-"))
                        headers = headers + ("Location" to "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=probe")
                        JSONObject()
                    }
                    request.method == "PUT" && uri.path == "/upload/drive/v3/files" -> {
                        assertArrayEquals(byteArrayOf(0, 13, 10), request.bodyBytes)
                        probe(false)
                    }
                    request.method == "GET" && uri.path == "/drive/v2/files/probe-id" -> probe(true)
                    else -> error("Unexpected request before capability proof: ${request.method} $uri")
                }
                val bytes = body.toString().toByteArray()
                sink.write(bytes)
                return Exchange.Response(200, headers, bytes.size.toLong())
            }
            override fun abort() {}
        }
        try {
            DrivePlainStore("Chosen folder", { "fixture-access" }, exchange, "folder-fixture").use { store ->
                val refusal = assertThrows(Refusal::class.java) {
                    PlainPlaces.approve(destinations, "drive", "fixture-custody", "Chosen folder", true, store)
                }
                assertEquals("CONDITIONAL", refusal.code)
                assertTrue(destinations.approved().isEmpty())
            }
        } finally { root.deleteRecursively() }
    }
    private fun <D : OAuthDestination> journey(service: OAuthService<D>, registration: ProviderRegistration) {
        val context = RuntimeEnvironment.getApplication()
        val base = File(context.noBackupFilesDir, "setup-${service.id}-${Durable.random()}").also { it.mkdirs() }
        val slots = File(base, "slots").also { it.mkdir() }; val monitor = Any()
        val folderId = if (service.id == "dropbox") "id:folder-fixture" else "folder-fixture"
        fun slot(name: String) = object : CredentialSlot {
            override val monitor = monitor
            private val file = File(slots, name)
            override fun read() = file.takeIf { it.exists() }?.readBytes()
            override fun write(bytes: ByteArray) = Durable.JVM.write(file, bytes)
            override fun remove() { file.delete(); Durable.JVM.syncDirectory(slots) }
        }
        var exchanges = 0
        val http = object : ProviderOAuth {
            override fun token(form: String): ByteArray {
                exchanges++
                assertTrue(form.contains("code_verifier=")); assertFalse(form.contains("client_secret"))
                val body = JSONObject().put("access_token", "fixture-access").put("refresh_token", "fixture-refresh")
                    .put("token_type", "Bearer").put("expires_in", 3600).put("scope", service.scopes.joinToString(" "))
                if (service.id == "dropbox") body.put("account_id", "dbid:fixture")
                else {
                    val issuer = if (service.id == "drive") "https://accounts.google.com" else "https://login.microsoftonline.com/11111111-2222-4333-8444-555555555555/v2.0"
                    val claims = JSONObject().put("aud", registration.clientId).put("iss", issuer).put("sub", "fixture").toString()
                    body.put("id_token", "e30." + Base64.getUrlEncoder().withoutPadding().encodeToString(claims.toByteArray()) + ".fixture")
                }
                return body.toString().toByteArray()
            }
            override fun revoke(access: String) { assertEquals("fixture-access", access) }
        }
        fun owner() = PlainSignIn(service, base, ::slot, http) { _, folder, bearer ->
            assertEquals("Chosen folder", folder); assertEquals("fixture-access", bearer()); folderId
        }
        try {
            val (id, url) = owner().begin("Chosen folder", registration, true)
            assertEquals(ProviderCustodyPhase.WAITING, owner().status(id).custody.phase)
            val state = Uri.parse(url.toString()).getQueryParameter("state")!!
            assertNull(owner().complete(URI(registration.redirect.toString() + "?code=fixture&state=wrong")))
            assertEquals(0, exchanges)
            val raw = registration.redirect.toString() + "?code=fixture&state=" + state
            val delivered = callback(registration, raw)!!
            assertEquals(id, owner().complete(URI(delivered.dataString!!)))
            assertEquals(1, exchanges)
            assertEquals(folderId, owner().folderId(id))
            assertEquals(ProviderCustodyPhase.ENROLLED, owner().status(id).custody.phase)
            assertNull(owner().complete(URI(raw)))
            assertEquals(1, exchanges)
            assertTrue(owner().forget(id).localRemoved)
            assertEquals(ProviderCustodyPhase.EMPTY, owner().status(id).custody.phase)
        } finally { base.deleteRecursively() }
    }
}
