package app.rapier.sync

import java.io.OutputStream
import org.junit.Assert.assertTrue
import org.junit.Test

class S3AddressingTest {
    private class Recording : Exchange {
        val sent = mutableListOf<Exchange.Request>()
        override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
            sent += request; return Exchange.Response(404, emptyMap(), 0)
        }
        override fun abort() {}
    }

    private fun first(endpoint: String, bucket: String): Exchange.Request {
        val exchange = Recording()
        val store = S3PlainStore(endpoint, bucket, "us-east-1", "Notes", { S3Key("fixture", "fixture") }, exchange)
        try { store.get("notes", "A.md") } catch (_: Refusal) {   }
        assertTrue("$endpoint sent a request", exchange.sent.isNotEmpty())
        return exchange.sent.first()
    }

    @Test fun awsEndpointsUseTheBucketHost() {
        for (endpoint in listOf("https://s3.amazonaws.com", "https://s3.us-east-1.amazonaws.com", "https://s3.dualstack.eu-west-1.amazonaws.com",
            "https://s3-eu-west-1.amazonaws.com", "https://s3.cn-north-1.amazonaws.com.cn")) {
            val request = first(endpoint, "rapier-notes")
            val host = "rapier-notes." + endpoint.removePrefix("https://")
            assertTrue("$endpoint: ${request.url}", request.url.startsWith("https://$host/Notes/"))
        }
    }

    @Test fun otherStoresAndDottedBucketsKeepPathStyle() {
        for ((endpoint, bucket) in listOf("https://minio.example.com" to "rapier-notes", "https://0123456789abcdef.r2.cloudflarestorage.com" to "rapier-notes",
            "https://s3.amazonaws.com.evil.example" to "rapier-notes", "https://s3.amazonaws.com" to "notes.example.com")) {
            val request = first(endpoint, bucket)
            assertTrue("$endpoint $bucket: ${request.url}", request.url.startsWith("$endpoint/$bucket/Notes/"))
        }
    }
}
