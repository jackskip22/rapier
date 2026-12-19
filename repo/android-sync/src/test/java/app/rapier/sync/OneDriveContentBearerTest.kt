package app.rapier.sync

import java.net.URLDecoder
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class OneDriveContentBearerTest {
    private val tag = "aRDQ2NDhGMDZDOTFEOUQzRCE1NDkyNy4w"
    private val host = "https://contoso.files.1drv.com/blob"
    private class Seen(val url: String, val bearer: Boolean)

    private fun exchange(seen: MutableList<Seen>, downloadUrl: String, needsBearer: Boolean, alwaysRefuses: Boolean = false) = object : Exchange {
        override fun abort() {}
        override fun send(request: Exchange.Request, sink: java.io.OutputStream, maxBytes: Long): Exchange.Response {
            request.admission?.invoke()
            val url = URLDecoder.decode(request.url, "UTF-8")
            val bearer = request.headers.any { it.first.equals("Authorization", true) }
            seen.add(Seen(url, bearer))
            if (!url.startsWith("https://graph.microsoft.com/")) {
                if (alwaysRefuses || (needsBearer && !bearer)) return Exchange.Response(401, emptyMap(), 0)
                sink.write("hello".toByteArray()); return Exchange.Response(200, emptyMap(), 5)
            }
            val body: JSONObject = when {
                url.contains("/special/approot") -> folder("D4648F06C91D9D3D!101", "Rapier", null)
                url.contains(":/Notes") -> folder("D4648F06C91D9D3D!102", "Notes", "D4648F06C91D9D3D!101")
                url.contains(":/Hello.md") -> JSONObject().put("id", "D4648F06C91D9D3D!103").put("name", "Hello.md").put("file", JSONObject())
                    .put("eTag", tag).put("size", 5).put("parentReference", JSONObject().put("id", "D4648F06C91D9D3D!102").put("driveId", "d4648f06c91d9d3d"))
                    .put("@microsoft.graph.downloadUrl", downloadUrl)
                else -> return Exchange.Response(404, emptyMap(), 0)
            }
            val bytes = body.toString().toByteArray(Charsets.UTF_8); sink.write(bytes)
            return Exchange.Response(200, mapOf("content-type" to "application/json"), bytes.size.toLong())
        }
    }
    private fun folder(id: String, name: String, parent: String?) = JSONObject().put("id", id).put("name", name).put("folder", JSONObject())
        .put("parentReference", JSONObject().put("driveId", "d4648f06c91d9d3d").apply { if (parent != null) put("id", parent) })

    @Test fun todayTheDownloadGoesWithoutTheBearer() {
        val seen = mutableListOf<Seen>()
        val read = OneDrivePlainStore("Notes", { "fixture-token" }, exchange(seen, host, needsBearer = false)).get("notes", "Hello.md")!!
        assertEquals("hello", String(read.bytes))
        assertEquals(listOf(false), seen.filter { !it.url.startsWith("https://graph.microsoft.com/") }.map { it.bearer })
        assertTrue(seen.filter { it.url.startsWith("https://graph.microsoft.com/") }.all { it.bearer })
    }

    @Test fun afterTheRetirementTheHostsOwn401AsksOnceMoreWithTheBearer() {
        val seen = mutableListOf<Seen>()
        val read = OneDrivePlainStore("Notes", { "fixture-token" }, exchange(seen, host, needsBearer = true)).get("notes", "Hello.md")!!
        assertEquals("hello", String(read.bytes))
        assertEquals(listOf(false, true), seen.filter { !it.url.startsWith("https://graph.microsoft.com/") }.map { it.bearer })
    }

    @Test fun aHostThatStillRefusesWithTheBearerFailsAfterOneRetry() {
        val seen = mutableListOf<Seen>()
        val store = OneDrivePlainStore("Notes", { "fixture-token" }, exchange(seen, host, needsBearer = true, alwaysRefuses = true))
        val refusal = try { store.get("notes", "Hello.md"); null } catch (e: Refusal) { e }
        assertEquals("AUTH", refusal?.code)
        assertEquals(2, seen.count { !it.url.startsWith("https://graph.microsoft.com/") })
    }

    @Test fun anOutsideHostIsRefusedBeforeAnyRequestAndNeverSeesTheBearer() {
        val seen = mutableListOf<Seen>()
        val store = OneDrivePlainStore("Notes", { "fixture-token" }, exchange(seen, "https://files.evil.example/blob", needsBearer = true))
        val refusal = try { store.get("notes", "Hello.md"); null } catch (e: Refusal) { e }
        assertNotNull(refusal)
        assertTrue(seen.none { it.url.contains("evil.example") })
    }
}
