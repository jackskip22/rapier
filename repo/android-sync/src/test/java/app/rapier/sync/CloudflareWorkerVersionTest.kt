package app.rapier.sync

import java.io.OutputStream
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = android.app.Application::class)
class CloudflareWorkerVersionTest {
    private val account = "1234567890abcdef1234567890abcdef"
    private val scriptPath = "/client/v4/accounts/$account/workers/scripts/rapier-sync"

    private class Fake(private val version: String, private val account: String, private val scriptPath: String, private val r2Bucket: String? = null) : Exchange {
        val sent = mutableListOf<Pair<String, String>>()
        var deployed: String? = null
        override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
            val path = request.url.removePrefix(SyncPolicy.API_ORIGIN)
            sent += request.method to path
            if (request.method == "PUT" && path == scriptPath) deployed = String(request.bodyBytes ?: ByteArray(0), Charsets.UTF_8)
            val body = when {
                path.startsWith("/client/v4/accounts?") -> JSONObject().put("success", true)
                    .put("result", JSONArray().put(JSONObject().put("id", account).put("name", "Local account")))
                path == "$scriptPath/settings" -> JSONObject().put("success", true).put("result", JSONObject().put("bindings", JSONArray()
                    .put(JSONObject().put("type", "plain_text").put("name", "RAPIER_ACCOUNT_ID").put("text", account))
                    .put(JSONObject().put("type", "plain_text").put("name", "RAPIER_SYNC_WORKER_VERSION").put("text", version))
                    .put(JSONObject().put("type", "durable_object_namespace").put("name", "FILES").put("class_name", "CloudflareSyncFiles"))
                    .also { rows -> if (version.toInt() >= CloudflareSetup.SHARDED_WORKER_VERSION) rows.put(JSONObject().put("type", "durable_object_namespace").put("name", "SHARDS").put("class_name", "CloudflareSyncShard")) }
                    .also { rows -> if (r2Bucket != null) rows.put(JSONObject().put("type", "r2_bucket").put("name", "R2").put("bucket_name", r2Bucket)) }))
                path == "/client/v4/accounts/$account/workers/subdomain" -> JSONObject().put("success", true).put("result", JSONObject().put("subdomain", "local-account"))
                path == "$scriptPath/subdomain" -> JSONObject().put("success", true).put("result", JSONObject().put("enabled", true))
                else -> return Exchange.Response(404, emptyMap(), 0)
            }.toString().toByteArray(Charsets.UTF_8)
            sink.write(body)
            return Exchange.Response(200, emptyMap(), body.size.toLong())
        }
        override fun abort() {}
    }

    @Test fun aNewerWorkerIsCurrentAndNeverRedeployed() {
        val newer = (CloudflareSetup.WORKER_VERSION.toInt() + 1).toString()
        for (create in listOf(true, false)) {
            val exchange = Fake(newer, account, scriptPath)
            val result = CloudflareSetup.ensureWorker({ "token" }, exchange, create = create)
            assertEquals("https://rapier-sync.local-account.workers.dev", result.endpoint)
            assertFalse("no deployment, create=$create", exchange.sent.any { it.first == "PUT" && it.second == scriptPath })
        }
    }

    @Test fun anOlderWorkerStillUpgradesInPlace() {
        val exchange = Fake((CloudflareSetup.WORKER_VERSION.toInt() - 1).toString(), account, scriptPath)
        try { CloudflareSetup.ensureWorker({ "token" }, exchange, create = true) } catch (_: Refusal) {   }
        assertTrue(exchange.sent.any { it.first == "PUT" && it.second == scriptPath })
    }

    private val bucket get() = "rapier-sync-" + account.take(16)

    @Test fun aWorkerWithTheirOwnR2BucketIsCurrentAndKept() {
        val exchange = Fake(CloudflareSetup.WORKER_VERSION, account, scriptPath, r2Bucket = bucket)
        for (create in listOf(true, false)) {
            val result = CloudflareSetup.ensureWorker({ "token" }, exchange, create = create)
            assertEquals("https://rapier-sync.local-account.workers.dev", result.endpoint)
        }
        assertFalse("an R2 Worker is recognized and not redeployed", exchange.sent.any { it.first == "PUT" && it.second == scriptPath })
    }

    @Test fun anR2BindingForSomeoneElsesBucketIsRefused() {
        val exchange = Fake(CloudflareSetup.WORKER_VERSION, account, scriptPath, r2Bucket = "someone-elses")
        try { CloudflareSetup.ensureWorker({ "token" }, exchange, create = true); throw AssertionError("expected a refusal") }
        catch (error: Refusal) { assertEquals("AUTHORITY", error.code) }
        assertFalse(exchange.sent.any { it.first == "PUT" })
    }
}
