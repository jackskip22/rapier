package app.rapier.sync

import android.app.Application
import android.content.Intent
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import java.io.File
import java.io.OutputStream
import java.net.URI
import java.net.URLDecoder
import java.nio.file.Files
import java.security.SecureRandom
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = Application::class)
class CloudflareR2StepTest {
    private val accountId = "a".repeat(32)
    private val workspaceId = "11111111-1111-4111-8111-111111111111"
    private val endpoint = "https://rapier-sync.testsub.workers.dev"
    private val redirect = URI("https://rapier.website/sync/cloudflare")
    private val baseRegistration = CloudflareRegistration(
        "cf-android-client",
        redirect,
        listOf("account.read", "workers.write", "offline_access"),
    )
    private val expectedNotice =
        "Our guard keeps R2 inside its free tier as well as we can. We cannot promise you will never be charged. " +
            "R2 is the one part of a Cloudflare account that can charge a card. " +
            "Cloudflare spending limits cover Workers and Durable Objects only. R2 has budget alerts by email."
    private val noSync = FileDurability { }

    private class MemorySlot : CredentialSlot {
        override val monitor = Any()
        private var data: ByteArray? = null
        override fun read(): ByteArray? = synchronized(monitor) { data?.clone() }
        override fun write(bytes: ByteArray) = synchronized(monitor) { data = bytes.clone() }
        override fun remove() = synchronized(monitor) { data = null }
    }

    private class FakeCloudflareWorld(
        private val accountId: String,
        private val workspaceId: String,
    ) {
        val activeOAuth = LinkedHashMap<String, Set<String>>()
        val revokedOAuth = ArrayList<String>()
        var oauthReachable = true
        var apiReachable = true
        var apiCalls = 0
        var workerVersion = "5"
        var workerHasR2 = false
        var bucketExists = false
        var r2DashboardEnabled = true
        var forceApiErrorStatus: Int? = null
        var lastDeployMetadata: JSONObject? = null
        var deployCount = 0

        val devices = LinkedHashMap<String, Pair<CloudflareSetup.DeviceRow, String>>()
        val files = HashMap<String, Pair<ByteArray, String>>()
        var doUsedBytes = 500_000_000L
        var doLimitBytes = 4_294_967_296L
        var r2UsedBytes = 0L
        var r2GuardOn = true
        val storagePutBodies = ArrayList<String>()
        private var tokenSeq = 0

        val http = CloudflareTokenPost { url, form ->
            check(oauthReachable) { "OAuth unreachable" }
            if (url == CloudflareOAuthHttp.REVOKE_ENDPOINT) {
                val token = URLDecoder.decode(form.substringAfter("token=").substringBefore("&"), "UTF-8")
                activeOAuth.remove(token)
                revokedOAuth.add(token)
                ByteArray(0)
            } else {
                val code = URLDecoder.decode(form.substringAfter("code=").substringBefore("&"), "UTF-8")
                val granted = if (code.contains("r2")) {
                    setOf("account.read", "workers.write", "offline_access", CloudflareSetup.R2_SCOPE)
                } else {
                    setOf("account.read", "workers.write", "offline_access")
                }
                tokenSeq++
                val access = "cf-access-$tokenSeq"
                val refresh = "cf-refresh-$tokenSeq"
                activeOAuth[access] = granted
                activeOAuth[refresh] = granted
                JSONObject()
                    .put("access_token", access)
                    .put("refresh_token", refresh)
                    .put("token_type", "Bearer")
                    .put("expires_in", 3600)
                    .put("scope", granted.joinToString(" "))
                    .toString().toByteArray(Charsets.UTF_8)
            }
        }

        private fun sent(request: Exchange.Request): ByteArray =
            request.bodyBytes ?: request.body?.readBytes() ?: ByteArray(0)

        private fun parseMultipartMetadata(bytes: ByteArray): JSONObject? {
            val text = String(bytes, Charsets.UTF_8)
            val marker = "name=\"metadata\"\r\nContent-Type: application/json\r\n\r\n"
            val start = text.indexOf(marker)
            if (start < 0) return null
            val rest = text.substring(start + marker.length)
            val end = rest.indexOf("\r\n--")
            if (end < 0) return null
            return JSONObject(rest.substring(0, end))
        }

        private fun storagePayload(): ByteArray = JSONObject()
            .put("doUsedBytes", doUsedBytes)
            .put("doLimitBytes", doLimitBytes)
            .put("files", files.size)
            .put("r2Enabled", workerHasR2)
            .put("r2GuardOn", r2GuardOn)
            .put("r2FreeBytes", 10_000_000_000L)
            .put("r2GuardBytes", 9_500_000_000L)
            .put("r2UsedBytes", r2UsedBytes)
            .put("r2Month", "2026-12")
            .put("r2ClassA", 12L)
            .put("r2GuardClassA", 900_000L)
            .put("r2FreeClassA", 1_000_000L)
            .put("r2ClassB", 34L)
            .put("r2GuardClassB", 9_000_000L)
            .put("r2FreeClassB", 10_000_000L)
            .toString().toByteArray(Charsets.UTF_8)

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
                    val forced = forceApiErrorStatus
                    if (forced != null) return Exchange.Response(forced, emptyMap(), 0)
                    val scopes = activeOAuth[bearer] ?: return Exchange.Response(401, emptyMap(), 0)
                    val path = uri.path
                    val expectedBucket = CloudflareSetup.r2BucketName(accountId)
                    return when {
                        request.method == "GET" && path == "/client/v4/accounts" ->
                            reply(200, JSONObject().put("success", true).put("result", JSONArray().put(JSONObject().put("id", accountId).put("name", "Personal"))).toString().toByteArray())
                        request.method == "GET" && path.endsWith("/settings") -> {
                            val bindings = JSONArray()
                                .put(JSONObject().put("type", "plain_text").put("name", "RAPIER_ACCOUNT_ID").put("text", accountId))
                                .put(JSONObject().put("type", "plain_text").put("name", "RAPIER_SYNC_WORKER_VERSION").put("text", workerVersion))
                                .put(JSONObject().put("type", "durable_object_namespace").put("name", "FILES").put("class_name", "CloudflareSyncFiles"))
                                .put(JSONObject().put("type", "durable_object_namespace").put("name", "SHARDS").put("class_name", "CloudflareSyncShard"))
                            if (workerHasR2) {
                                bindings.put(JSONObject().put("type", "r2_bucket").put("name", "R2").put("bucket_name", expectedBucket))
                            }
                            reply(200, JSONObject().put("success", true).put("result", JSONObject().put("bindings", bindings)).toString().toByteArray())
                        }
                        request.method == "GET" && path.endsWith("/workers/subdomain") ->
                            reply(200, JSONObject().put("success", true).put("result", JSONObject().put("subdomain", "testsub")).toString().toByteArray())
                        request.method == "GET" && path == "/client/v4/accounts/$accountId/r2/buckets/$expectedBucket" -> {
                            if (CloudflareSetup.R2_SCOPE !in scopes) {
                                reply(403, JSONObject().put("success", false).put("errors", JSONArray().put(JSONObject().put("code", 10000).put("message", "Forbidden"))).toString().toByteArray())
                            } else if (!r2DashboardEnabled) {
                                reply(403, JSONObject().put("success", false).put("errors", JSONArray().put(JSONObject().put("code", 10042).put("message", "Please enable R2"))).toString().toByteArray())
                            } else if (!bucketExists) {
                                reply(404, JSONObject().put("success", false).put("errors", JSONArray().put(JSONObject().put("code", 10006).put("message", "Not found"))).toString().toByteArray())
                            } else {
                                reply(200, JSONObject().put("success", true).put("result", JSONObject().put("name", expectedBucket)).toString().toByteArray())
                            }
                        }
                        request.method == "POST" && path == "/client/v4/accounts/$accountId/r2/buckets" -> {
                            if (CloudflareSetup.R2_SCOPE !in scopes) {
                                reply(403, JSONObject().put("success", false).put("errors", JSONArray().put(JSONObject().put("code", 10000))).toString().toByteArray())
                            } else if (!r2DashboardEnabled) {
                                reply(403, JSONObject().put("success", false).put("errors", JSONArray().put(JSONObject().put("code", 10042))).toString().toByteArray())
                            } else {
                                val req = JSONObject(String(sent(request), Charsets.UTF_8))
                                assertEquals(expectedBucket, req.getString("name"))
                                assertEquals("Standard", req.getString("storageClass"))
                                bucketExists = true
                                reply(200, JSONObject().put("success", true).put("result", JSONObject().put("name", expectedBucket)).toString().toByteArray())
                            }
                        }
                        request.method == "PUT" && path.endsWith("/scripts/rapier-sync") -> {
                            deployCount++
                            val meta = parseMultipartMetadata(sent(request))
                            lastDeployMetadata = meta
                            val bindings = meta?.optJSONArray("bindings")
                            var hasR2 = false
                            if (bindings != null) {
                                for (i in 0 until bindings.length()) {
                                    if (bindings.optJSONObject(i)?.optString("name") == "R2") hasR2 = true
                                }
                            }
                            workerHasR2 = hasR2
                            workerVersion = "5"
                            reply(200, JSONObject().put("success", true).put("result", JSONObject().put("id", "rapier-sync")).toString().toByteArray())
                        }
                        request.method == "POST" && path.endsWith("/subdomain") ->
                            reply(200, JSONObject().put("success", true).put("result", JSONObject().put("enabled", true)).toString().toByteArray())
                        else -> Exchange.Response(404, emptyMap(), 0)
                    }
                }
                if (uri.path == "/health") {
                    return reply(200, JSONObject()
                        .put("ok", true)
                        .put("service", "rapier-cloudflare-sync")
                        .put("version", workerVersion)
                        .put("storage", "sqlite")
                        .put("r2", workerHasR2)
                        .put("workspaceId", workspaceId).toString().toByteArray())
                }
                val validKey = devices.values.any { it.second == bearer }
                if (!activeOAuth.containsKey(bearer) && !validKey) {
                    return Exchange.Response(401, emptyMap(), 0)
                }
                if (uri.path == "/workspace/storage") {
                    if (request.method == "GET") return reply(200, storagePayload())
                    if (request.method == "PUT") {
                        val raw = String(sent(request), Charsets.UTF_8)
                        storagePutBodies.add(raw)
                        val body = JSONObject(raw)
                        if (body.length() != 1 || body.opt("guardOn") !is Boolean) {
                            return reply(400, JSONObject().put("error", "invalid_body").toString().toByteArray())
                        }
                        r2GuardOn = body.getBoolean("guardOn")
                        return reply(200, storagePayload())
                    }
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
                    val path = URLDecoder.decode(q.substringAfter("path="), "UTF-8")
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
    }

    private fun setupInitialPlain(
        base: File,
        custody: String,
        slot: (String) -> CredentialSlot,
        world: FakeCloudflareWorld,
    ): String {
        val (_, authUri) = NativeCloudflare.beginPlain(base, "Rapier Notes", baseRegistration, true, slot, world.http, custody, durability = noSync)
        val state = authUri.rawQuery.substringAfter("state=").substringBefore("&")
        return NativeCloudflare.completePlain(
            base,
            URI("$redirect?code=plain-code&state=$state"),
            true,
            slot = slot,
            http = world.http,
            exchange = world::exchange,
            deviceName = "Pixel 9",
            durability = noSync,
        )
    }

    @Test
    fun enableR2CreatesBucketRedeploysV5WithoutMigrationsAndRefusesDashboardOrScopeErrors() {
        assertEquals("workers-r2.write", CloudflareSetup.R2_SCOPE)
        assertEquals(expectedNotice, CloudflareSetup.R2_NOTICE)

        val world = FakeCloudflareWorld(accountId, workspaceId)
        world.activeOAuth["tok-no-r2"] = setOf("account.read", "workers.write")
        world.activeOAuth["tok-r2"] = setOf("account.read", "workers.write", CloudflareSetup.R2_SCOPE)

        val scopeRefusal = try {
            CloudflareSetup.enableR2({ "tok-no-r2" }, world.exchange(), requestedAccountId = accountId)
            null
        } catch (e: Refusal) { e }
        assertEquals("R2_SCOPE_REQUIRED", scopeRefusal?.code)
        assertFalse(world.bucketExists)
        assertFalse(world.workerHasR2)

        world.r2DashboardEnabled = false
        val dashRefusal = try {
            CloudflareSetup.enableR2({ "tok-r2" }, world.exchange(), requestedAccountId = accountId)
            null
        } catch (e: Refusal) { e }
        assertEquals("R2_NOT_ENABLED", dashRefusal?.code)
        assertFalse(world.bucketExists)

        world.r2DashboardEnabled = true
        val res = CloudflareSetup.enableR2({ "tok-r2" }, world.exchange(), requestedAccountId = accountId)
        assertEquals(accountId, res.accountId)
        assertEquals(CloudflareSetup.r2BucketName(accountId), res.bucketName)
        assertEquals(endpoint, res.endpoint)
        assertTrue(res.r2)
        assertTrue(world.bucketExists)
        assertTrue(world.workerHasR2)
        assertEquals(1, world.deployCount)
        assertNotNull(world.lastDeployMetadata)
        assertFalse("v5 R2 redeploy must not carry Durable Object migrations", world.lastDeployMetadata!!.has("migrations"))
        assertEquals(5, world.lastDeployMetadata!!.getJSONArray("bindings").length())

        CloudflareSetup.enableR2({ "tok-r2" }, world.exchange(), requestedAccountId = accountId)
        assertEquals(1, world.deployCount)
    }

    @Test
    fun nativeR2SignInEnablesR2MintsNewDeviceKeyDropsOAuthAndControlsStorageGuard() {
        val base = Files.createTempDirectory("cf-r2-complete").toFile()
        val slots = HashMap<String, MemorySlot>()
        fun slot(name: String): CredentialSlot = slots.getOrPut(name) { MemorySlot() }
        val world = FakeCloudflareWorld(accountId, workspaceId)
        val custody = "c".repeat(32)

        setupInitialPlain(base, custody, ::slot, world)
        assertNull("Initial setup drops OAuth", slot("cloudflare-$custody").read())
        val firstDeviceId = world.devices.keys.single()

        world.apiReachable = false
        world.oauthReachable = false
        val apiBefore = world.apiCalls
        val before = NativeCloudflare.storageStatus(base, custody, ::slot, world::exchange, noSync)
        assertFalse(before.r2Enabled)
        assertTrue(before.r2GuardOn)
        assertEquals(500_000_000L, before.doUsedBytes)
        assertEquals(apiBefore, world.apiCalls)

        world.apiReachable = true
        world.oauthReachable = true
        val authUri = NativeCloudflare.beginR2(base, custody, baseRegistration, consent = true, slot = ::slot, http = world.http, durability = noSync)
        val query = authUri.rawQuery
        assertTrue("R2 sign-in must request workers-r2.write scope: $query", query.contains("workers-r2.write"))
        assertEquals("r2", NativeCloudflare.routedPurpose(base, ::slot, noSync))
        val state = query.substringAfter("state=").substringBefore("&")

        val after = NativeCloudflare.completeR2(
            base,
            URI("$redirect?code=r2-code&state=$state"),
            slot = ::slot,
            http = world.http,
            exchange = world::exchange,
            deviceName = "Pixel 9",
            durability = noSync,
        )
        assertTrue(after.r2Enabled)
        assertTrue(after.r2GuardOn)
        assertTrue(world.workerHasR2)
        assertNull("OAuth slot must be dropped again after R2 setup", slot("cloudflare-$custody").read())
        assertNull("Pending route must be cleared after R2 setup", NativeCloudflare.routed(base, ::slot, noSync))
        assertTrue("All OAuth tokens revoked", world.activeOAuth.isEmpty())
        assertEquals(2, world.devices.size)

        world.apiReachable = false
        world.oauthReachable = false
        val listed = NativeCloudflare.listDevices(base, custody, ::slot, world::exchange, noSync)
        val currentId = listed.single { it.current }.id
        assertNotEquals("New device key must be minted", firstDeviceId, currentId)

        val guardOff = NativeCloudflare.configureStorage(base, custody, guardOn = false, slot = ::slot, exchange = world::exchange, durability = noSync)
        assertFalse(guardOff.r2GuardOn)
        val guardOn = NativeCloudflare.configureStorage(base, custody, guardOn = true, slot = ::slot, exchange = world::exchange, durability = noSync)
        assertTrue(guardOn.r2GuardOn)
        assertEquals(listOf("{\"guardOn\":false}", "{\"guardOn\":true}"), world.storagePutBodies)
    }

    @Test
    fun cancelledOrFailedR2SignInLeavesOldDeviceKeyWorking() {
        val base = Files.createTempDirectory("cf-r2-cancel").toFile()
        val slots = HashMap<String, MemorySlot>()
        fun slot(name: String): CredentialSlot = slots.getOrPut(name) { MemorySlot() }
        val world = FakeCloudflareWorld(accountId, workspaceId)
        val custody = "d".repeat(32)

        val placeId = setupInitialPlain(base, custody, ::slot, world)
        val place = PlainDestinations(File(base, "plain"), noSync).approved().single { it.id == placeId }
        val originalDeviceId = world.devices.keys.single()

        fun assertOldDeviceKeyStillWorks() {
            assertTrue(NativeCloudflare.connectedPlain(base, custody, ::slot, noSync))
            val devs = NativeCloudflare.listDevices(base, custody, ::slot, world::exchange, noSync)
            assertEquals(originalDeviceId, devs.single { it.current }.id)
            val st = NativeCloudflare.storageStatus(base, custody, ::slot, world::exchange, noSync)
            assertFalse(st.r2Enabled)
            val store = NativeCloudflare.openPlain(base, place, ::slot, world::exchange, noSync)
            try {
                store.put("notes", "StillWorking-${world.files.size}.md", "# ok\n".toByteArray(), PlainCondition.IfAbsent) {}
            } finally { store.close() }
        }

        NativeCloudflare.beginR2(base, custody, baseRegistration, consent = true, slot = ::slot, http = world.http, durability = noSync)
        assertTrue(
            "An abandoned R2 sign-in must not surface as a destructive unfinished plain-setup recovery row",
            NativeCloudflare.unfinishedPlain(base, listOf(custody), ::slot, noSync).isEmpty(),
        )
        assertOldDeviceKeyStillWorks()
        NativeCloudflare.cancelR2(base, custody, ::slot, world.http, noSync)
        assertNull(slot("cloudflare-$custody").read())
        assertNull(NativeCloudflare.routed(base, ::slot, noSync))
        assertOldDeviceKeyStillWorks()

        val uri2 = NativeCloudflare.beginR2(base, custody, baseRegistration, consent = true, slot = ::slot, http = world.http, durability = noSync)
        val state2 = uri2.rawQuery.substringAfter("state=").substringBefore("&")
        val denied = try {
            NativeCloudflare.completeR2(base, URI("$redirect?error=access_denied&state=$state2"), slot = ::slot, http = world.http, exchange = world::exchange, durability = noSync)
            null
        } catch (e: Refusal) { e }
        assertNotNull(denied)
        assertNull(slot("cloudflare-$custody").read())
        assertNull(NativeCloudflare.routed(base, ::slot, noSync))
        assertOldDeviceKeyStillWorks()

        world.r2DashboardEnabled = false
        val uri3 = NativeCloudflare.beginR2(base, custody, baseRegistration, consent = true, slot = ::slot, http = world.http, durability = noSync)
        val state3 = uri3.rawQuery.substringAfter("state=").substringBefore("&")
        val dashFail = try {
            NativeCloudflare.completeR2(base, URI("$redirect?code=r2-code&state=$state3"), slot = ::slot, http = world.http, exchange = world::exchange, durability = noSync)
            null
        } catch (e: Refusal) { e }
        assertEquals("R2_NOT_ENABLED", dashFail?.code)
        assertNull(slot("cloudflare-$custody").read())
        assertTrue("Temporary OAuth grant must be revoked on R2 failure", world.activeOAuth.isEmpty())
        assertNull(NativeCloudflare.routed(base, ::slot, noSync))
        assertOldDeviceKeyStillWorks()
    }

    @Test
    fun plainSetupScreenShowsStorageUsageR2NoticeAutoOpenAndTwoStepLimitSwitch() {
        val main = SetupProFixture().apply { granted = true }
        val base = main.app.noBackupFilesDir
        val slots = HashMap<String, MemorySlot>()
        fun slot(name: String): CredentialSlot = slots.getOrPut(name) { MemorySlot() }
        val world = FakeCloudflareWorld(accountId, workspaceId)
        val custody = "e".repeat(32)
        setupInitialPlain(base, custody, ::slot, world)

        fun allViews(view: View): List<View> =
            listOf(view) + if (view is ViewGroup) (0 until view.childCount).flatMap { allViews(view.getChildAt(it)) } else emptyList()
        fun chosen(screen: PlainSetupScreen) = PlainSetupScreen::class.java.getDeclaredField("chosen")
            .apply { isAccessible = true }.get(screen) as LinearLayout
        fun buttons(root: View) = allViews(root).filterIsInstance<Button>()
        fun labels(root: View) = allViews(root).filter { it is TextView && it !is Button }.map { (it as TextView).text.toString() }

        val controller = Robolectric.buildActivity(FixtureProviderSetupActivity::class.java).setup()
        val activity = controller.get()
        val screen = setupScreen(activity)
        try {
            screen.cloudflareExchange = world::exchange
            screen.cloudflareHttp = world.http
            screen.cloudflareRegistration = { baseRegistration }
            screen.cloudflareSlots = ::slot

            world.doUsedBytes = 500_000_000L
            screen.refresh()
            finishSetupWork(screen)
            assertTrue(labels(chosen(screen)).any { it.contains("of 5 GB free Cloudflare storage.") })
            assertFalse(labels(chosen(screen)).any { it == expectedNotice })
            val moreBtn = buttons(chosen(screen)).single { it.text.toString() == "More storage with R2" }
            moreBtn.performClick()
            finishSetupWork(screen)
            assertTrue("Exact R2 notice must be shown before Turn on R2", labels(chosen(screen)).contains(expectedNotice))
            assertTrue(buttons(chosen(screen)).any { it.text.toString() == "Turn on R2" })
            buttons(chosen(screen)).single { it.text.toString() == "Not now" }.performClick()
            finishSetupWork(screen)
            assertFalse(labels(chosen(screen)).contains(expectedNotice))

            world.doUsedBytes = 3_600_000_000L
            screen.resetR2DismissedForTest()
            screen.refresh()
            finishSetupWork(screen)
            assertTrue("R2 notice must auto-open at >= 80% DO usage", labels(chosen(screen)).contains(expectedNotice))

            buttons(chosen(screen)).single { it.text.toString() == "Turn on R2" }.performClick()
            finishSetupWork(screen)
            val browserIntent = shadowOf(activity).nextStartedActivity
            assertNotNull("Turn on R2 must open browser sign-in", browserIntent)
            assertEquals(Intent.ACTION_VIEW, browserIntent.action)
            val launchedUri = URI(browserIntent.dataString!!)
            assertTrue(launchedUri.rawQuery.contains("workers-r2.write"))
            val state = launchedUri.rawQuery.substringAfter("state=").substringBefore("&")

            screen.complete(CloudflareSetup.SERVICE, "$redirect?code=r2-code&state=$state")
            finishSetupWork(screen)
            assertTrue(world.workerHasR2)
            assertTrue(labels(chosen(screen)).any { it.contains("of 5 GB free Cloudflare storage.") })
            assertTrue(labels(chosen(screen)).any { it.contains("of 10 GB free R2 storage.") })

            buttons(chosen(screen)).single { it.text.toString() == "R2 limit on" }.performClick()
            finishSetupWork(screen)
            assertTrue(world.storagePutBodies.isEmpty())
            assertTrue(labels(chosen(screen)).contains("Without the limit R2 can pass its free tier and Cloudflare can charge your card."))
            assertTrue(labels(chosen(screen)).contains(expectedNotice))
            buttons(chosen(screen)).single { it.text.toString() == "Keep limit on" }.performClick()
            finishSetupWork(screen)
            assertTrue("Keep limit on must send nothing", world.storagePutBodies.isEmpty())

            buttons(chosen(screen)).single { it.text.toString() == "R2 limit on" }.performClick()
            finishSetupWork(screen)
            buttons(chosen(screen)).single { it.text.toString() == "Turn limit off" }.performClick()
            finishSetupWork(screen)
            assertEquals(listOf("{\"guardOn\":false}"), world.storagePutBodies)

            buttons(chosen(screen)).single { it.text.toString() == "R2 limit off" }.performClick()
            finishSetupWork(screen)
            assertEquals(listOf("{\"guardOn\":false}", "{\"guardOn\":true}"), world.storagePutBodies)
            assertTrue(buttons(chosen(screen)).any { it.text.toString() == "R2 limit on" })
        } finally {
            controller.pause().stop().destroy()
        }
    }
}
