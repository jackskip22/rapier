package app.rapier.sync

import java.io.File
import java.io.OutputStream
import java.net.URI
import java.nio.file.Files
import java.security.SecureRandom
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class CloudflareDeviceKeysTest {
    private val accountId = "a".repeat(32)
    private val workspaceId = "11111111-1111-4111-8111-111111111111"
    private val endpoint = "https://rapier-sync.testsub.workers.dev"
    private val redirect = URI("https://rapier.website/sync/cloudflare")
    private val registration = CloudflareRegistration(
        "cf-android-client",
        redirect,
        listOf("account.read", "workers.write", "offline_access"),
    )

    private class MemorySlot : CredentialSlot {
        override val monitor = Any()
        private var data: ByteArray? = null
        override fun read(): ByteArray? = synchronized(monitor) { data?.clone() }
        override fun write(bytes: ByteArray) = synchronized(monitor) { data = bytes.clone() }
        override fun remove() = synchronized(monitor) { data = null }
    }

    @Test
    fun setupMintsWorkerDeviceKeyRevokesOAuthAndSyncsWithZeroCloudflareApiCalls() {
        assertEquals("5", CloudflareSetup.WORKER_VERSION)
        val base = Files.createTempDirectory("cf-android-devkeys").toFile()
        val slots = HashMap<String, MemorySlot>()
        fun slot(name: String): CredentialSlot = slots.getOrPut(name) { MemorySlot() }

        val activeOAuth = HashSet<String>()
        val revokedOAuth = ArrayList<String>()
        var oauthReachable = true
        val http = CloudflareTokenPost { url, form ->
            check(oauthReachable) { "OAuth unreachable" }
            if (url == CloudflareOAuthHttp.REVOKE_ENDPOINT) {
                val token = form.substringAfter("token=").substringBefore("&")
                activeOAuth.remove(token)
                revokedOAuth.add(token)
                ByteArray(0)
            } else {
                val access = "cf-access-1"
                val refresh = "cf-refresh-1"
                activeOAuth.add(access)
                activeOAuth.add(refresh)
                JSONObject()
                    .put("access_token", access)
                    .put("refresh_token", refresh)
                    .put("token_type", "Bearer")
                    .put("expires_in", 3600)
                    .put("scope", "account.read workers.write offline_access")
                    .toString().toByteArray(Charsets.UTF_8)
            }
        }

        val devices = LinkedHashMap<String, Pair<CloudflareSetup.DeviceRow, String>>()
        val files = HashMap<String, Pair<ByteArray, String>>()
        var apiCalls = 0
        var apiReachable = true
        var workerVersion = "4"

        fun exchange(): Exchange = object : Exchange {
            override fun abort() {}
            override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
                val uri = URI(request.url)
                val headers = request.headers.toMap()
                val bearer = headers["Authorization"]?.removePrefix("Bearer ").orEmpty()
                fun reply(status: Int, body: ByteArray, extra: Map<String, String> = emptyMap()): Exchange.Response {
                    sink.write(body)
                    return Exchange.Response(status, mapOf("X-Rapier-Workspace" to workspaceId) + extra, body.size.toLong())
                }
                if (uri.host == "api.cloudflare.com") {
                    apiCalls++
                    if (!apiReachable) return Exchange.Response(503, emptyMap(), 0)
                    if (bearer !in activeOAuth) return Exchange.Response(401, emptyMap(), 0)
                    val path = uri.path
                    return when {
                        request.method == "GET" && path == "/client/v4/accounts" ->
                            reply(200, JSONObject().put("success", true).put("result", JSONArray().put(JSONObject().put("id", accountId).put("name", "Personal"))).toString().toByteArray())
                        request.method == "GET" && path.endsWith("/settings") ->
                            reply(200, JSONObject().put("success", true).put("result", JSONObject().put("bindings", JSONArray()
                                .put(JSONObject().put("type", "plain_text").put("name", "RAPIER_ACCOUNT_ID").put("text", accountId))
                                .put(JSONObject().put("type", "plain_text").put("name", "RAPIER_SYNC_WORKER_VERSION").put("text", workerVersion))
                                .put(JSONObject().put("type", "durable_object_namespace").put("name", "FILES").put("class_name", "CloudflareSyncFiles"))
                            )).toString().toByteArray())
                        request.method == "GET" && path.endsWith("/workers/subdomain") ->
                            reply(200, JSONObject().put("success", true).put("result", JSONObject().put("subdomain", "testsub")).toString().toByteArray())
                        request.method == "PUT" && path.endsWith("/scripts/rapier-sync") -> {
                            workerVersion = "5"
                            reply(200, JSONObject().put("success", true).put("result", JSONObject().put("id", "rapier-sync")).toString().toByteArray())
                        }
                        request.method == "POST" && path.endsWith("/subdomain") ->
                            reply(200, JSONObject().put("success", true).put("result", JSONObject().put("enabled", true)).toString().toByteArray())
                        else -> Exchange.Response(404, emptyMap(), 0)
                    }
                }
                if (uri.path == "/health") {
                    return reply(200, JSONObject().put("ok", true).put("service", "rapier-cloudflare-sync").put("version", workerVersion)
                        .put("storage", "sqlite").put("workspaceId", workspaceId).toString().toByteArray())
                }
                val validKey = devices.values.any { it.second == bearer }
                if (bearer !in activeOAuth && !validKey) {
                    return Exchange.Response(401, emptyMap(), 0)
                }
                if (uri.path == "/workspace/devices") {
                    if (request.method == "POST") {
                        val body = JSONObject(String(sent(request), Charsets.UTF_8))
                        val id = "22222222-2222-4222-8222-" + (100000000000L + devices.size).toString()
                        val raw = ByteArray(32).also { SecureRandom().nextBytes(it) }
                        val key = "rpk_" + Base64.getUrlEncoder().withoutPadding().encodeToString(raw)
                        val row = CloudflareSetup.DeviceRow(id, body.optString("name", "Android phone"), 1000L, 1000L, true)
                        devices[id] = row to key
                        return reply(200, JSONObject()
                            .put("device", JSONObject().put("id", id).put("name", row.name).put("createdAt", 1000L).put("lastSeen", 1000L))
                            .put("deviceKey", key).toString().toByteArray())
                    }
                    if (request.method == "GET") {
                        val arr = JSONArray()
                        for ((row, key) in devices.values) {
                            arr.put(JSONObject().put("id", row.id).put("name", row.name).put("createdAt", row.createdAt).put("lastSeen", row.lastSeen).put("current", key == bearer))
                        }
                        return reply(200, JSONObject().put("devices", arr).toString().toByteArray())
                    }
                    if (request.method == "DELETE") {
                        val id = uri.query.substringAfter("id=")
                        val removed = devices.remove(id) != null
                        return reply(if (removed) 200 else 404, JSONObject().put("removed", removed).toString().toByteArray())
                    }
                }
                if (uri.path == "/workspace/files") {
                    val q = uri.rawQuery.orEmpty()
                    if (q.startsWith("prefix=")) {
                        return reply(200, JSONObject().put("files", JSONArray()).put("complete", true).put("seq", 0).toString().toByteArray(), mapOf("X-Rapier-Sequence" to "0"))
                    }
                    val path = java.net.URLDecoder.decode(q.substringAfter("path="), "UTF-8")
                    if (request.method == "PUT") {
                        val tag = "etag-${files.size + 1}"
                        files[path] = sent(request) to tag
                        return reply(200, JSONObject().put("etag", tag).toString().toByteArray(), mapOf("ETag" to "\"$tag\""))
                    }
                    val held = files[path] ?: return reply(404, "{}".toByteArray())
                    return reply(200, held.first, mapOf("ETag" to "\"${held.second}\""))
                }
                return Exchange.Response(404, emptyMap(), 0)
            }
        }

        val noSync = FileDurability { }
        val custody = "c".repeat(32)
        val (_, authUri) = NativeCloudflare.beginPlain(base, "Rapier Notes", registration, true, ::slot, http, custody, durability = noSync)
        val state = authUri.rawQuery.substringAfter("state=").substringBefore("&")
        val placeId = NativeCloudflare.completePlain(
            base,
            URI("$redirect?code=ok-code&state=$state"),
            true,
            slot = ::slot,
            http = http,
            exchange = ::exchange,
            deviceName = "Pixel 9",
            durability = noSync,
        )

        assertEquals("5", workerVersion)
        assertNull("OAuth slot must be dropped after device-key mint", slot("cloudflare-$custody").read())
        assertTrue("Both OAuth tokens revoked", revokedOAuth.isNotEmpty() && activeOAuth.isEmpty())
        assertTrue(NativeCloudflare.connectedPlain(base, custody, ::slot, noSync))

        apiReachable = false
        oauthReachable = false
        val apiBefore = apiCalls

        val listed = NativeCloudflare.listDevices(base, custody, ::slot, ::exchange, noSync)
        assertEquals(1, listed.size)
        assertEquals("Pixel 9", listed.single().name)
        assertTrue(listed.single().current)

        val place = PlainDestinations(File(base, "plain"), noSync).approved().single { it.id == placeId }
        val store = NativeCloudflare.openPlain(base, place, ::slot, ::exchange, noSync)
        store.put("notes", "Note.md", "# Hello\n".toByteArray(), PlainCondition.IfAbsent) {}
        assertEquals(apiBefore, apiCalls)

        devices.clear()
        val authError = try { store.list("notes"); null } catch (e: Refusal) { e }
        assertEquals("AUTH", authError?.code)
        assertFalse(NativeCloudflare.connectedPlain(base, custody, ::slot, noSync))
    }

    private fun sent(request: Exchange.Request): ByteArray = request.bodyBytes ?: request.body?.readBytes() ?: ByteArray(0)
}
