package app.rapier.sync

import java.net.URLDecoder
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class OneDrivePersonalTest {
    private val tag = "aRDQ2NDhGMDZDOTFEOUQzRCE1NDkyNy4w"
    private fun row(id: String, name: String, parent: String?, file: Boolean) = JSONObject().put("id", id).put("name", name)
        .put(if (file) "file" else "folder", JSONObject()).apply {
            if (parent != null) put("parentReference", JSONObject().put("id", parent).put("driveId", "d4648f06c91d9d3d"))
            else put("parentReference", JSONObject().put("driveId", "d4648f06c91d9d3d"))
            if (file) { put("eTag", tag); put("size", 5) }
        }
    private fun exchange(urls: MutableList<String>) = object : Exchange {
        override fun abort() {}
        override fun send(request: Exchange.Request, sink: java.io.OutputStream, maxBytes: Long): Exchange.Response {
            request.admission?.invoke()
            val url = URLDecoder.decode(request.url, "UTF-8"); urls.add(url)
            val body: JSONObject = when {
                url.contains("/special/approot") -> row("D4648F06C91D9D3D!101", "Rapier", null, false)
                url.contains(":/Notes") -> row("D4648F06C91D9D3D!102", "Notes", "D4648F06C91D9D3D!101", false)
                url.contains("/delta") -> JSONObject()
                    .put("value", JSONArray().put(row("D4648F06C91D9D3D!102", "Notes", "D4648F06C91D9D3D!101", false))
                        .put(row("D4648F06C91D9D3D!103", "Hello.md", "D4648F06C91D9D3D!102", true)))
                    .put("@odata.deltaLink", "https://graph.microsoft.com/v1.0/me/drive/root/delta?token=1230919asd190410jlka")
                else -> return Exchange.Response(404, emptyMap(), 0)
            }
            val bytes = body.toString().toByteArray(Charsets.UTF_8); sink.write(bytes)
            return Exchange.Response(200, mapOf("content-type" to "application/json"), bytes.size.toLong())
        }
    }

    @Test fun aPersonalAccountsUnquotedETagAndGraphsDriveLevelDeltaLinkList() {
        val urls = mutableListOf<String>()
        val store = OneDrivePlainStore("Notes", { "fixture-token" }, exchange(urls))
        val files = store.list("notes")
        assertEquals(listOf("Hello.md"), files.map { it.name })
        assertEquals(tag, files.single().rev)
        assertTrue(urls.joinToString("\n"), urls.any { it.contains("/items/D4648F06C91D9D3D!102/delta") })
    }

    @Test fun tempauthRetirementRetriesFileAndUploadHostsOnceWithBearer() {
        var retired = false
        var denyBearer = false
        var downloadUrl = "https://my.microsoftpersonalcontent.com/personal/hello"
        var uploadUrl = "https://contoso.sharepoint.com/upload/session"
        val fileAuth = mutableListOf<String?>()
        val hello = "hello".toByteArray(Charsets.UTF_8)
        val big = ByteArray(5 * 1024 * 1024 + 5) { 42 }
        val ex = object : Exchange {
            override fun abort() {}
            override fun send(request: Exchange.Request, sink: java.io.OutputStream, maxBytes: Long): Exchange.Response {
                val uri = java.net.URI(request.url)
                val auth = request.headers.firstOrNull { it.first.equals("Authorization", ignoreCase = true) }?.second
                if (uri.host != "graph.microsoft.com") {
                    fileAuth.add(auth)
                    if (retired && auth == null) return Exchange.Response(401, emptyMap(), 0)
                    if (!retired && auth != null) return Exchange.Response(400, emptyMap(), 0)
                    if (retired && (denyBearer || auth != "Bearer fixture-token")) return Exchange.Response(401, emptyMap(), 0)
                    val out = if (request.method == "GET") hello else row("D4648F06C91D9D3D!109", "Big.bin", "D4648F06C91D9D3D!102", true).put("size", big.size).toString().toByteArray(Charsets.UTF_8)
                    sink.write(out)
                    return Exchange.Response(if (request.method == "GET") 200 else 201, mapOf("content-type" to "application/json"), out.size.toLong())
                }
                val url = URLDecoder.decode(request.url, "UTF-8")
                val body: JSONObject = when {
                    url.contains("/special/approot") -> row("D4648F06C91D9D3D!101", "Rapier", null, false)
                    url.contains(":/createUploadSession") -> JSONObject().put("uploadUrl", uploadUrl)
                    url.contains(":/Hello.md") -> row("D4648F06C91D9D3D!103", "Hello.md", "D4648F06C91D9D3D!102", true).put("@microsoft.graph.downloadUrl", downloadUrl)
                    url.contains(":/Notes") -> row("D4648F06C91D9D3D!102", "Notes", "D4648F06C91D9D3D!101", false)
                    else -> return Exchange.Response(404, emptyMap(), 0)
                }
                val bytes = body.toString().toByteArray(Charsets.UTF_8); sink.write(bytes)
                return Exchange.Response(200, mapOf("content-type" to "application/json"), bytes.size.toLong())
            }
        }
        val store = OneDrivePlainStore("Notes", { "fixture-token" }, ex)
        assertArrayEquals(hello, store.get("notes", "Hello.md")!!.bytes)
        assertEquals(listOf<String?>(null), fileAuth)
        fileAuth.clear()
        assertEquals(tag, store.put("notes", "Big.bin", big, PlainCondition.IfAbsent))
        assertEquals(listOf<String?>(null), fileAuth)

        retired = true; fileAuth.clear()
        assertArrayEquals(hello, store.get("notes", "Hello.md")!!.bytes)
        assertEquals(listOf(null, "Bearer fixture-token"), fileAuth)
        fileAuth.clear()
        assertEquals(tag, store.put("notes", "Big.bin", big, PlainCondition.IfAbsent))
        assertEquals(listOf(null, "Bearer fixture-token"), fileAuth)

        denyBearer = true; fileAuth.clear()
        try { store.get("notes", "Hello.md"); fail("Expected AUTH") } catch (e: Refusal) { assertEquals("AUTH", e.code); assertFalse(e.message!!.contains("fixture-token")) }
        assertEquals(listOf(null, "Bearer fixture-token"), fileAuth)

        denyBearer = false; fileAuth.clear()
        downloadUrl = "https://evil.example/hello"
        try { store.get("notes", "Hello.md"); fail("Expected AUTHORITY") } catch (e: Refusal) { assertEquals("AUTHORITY", e.code) }
        uploadUrl = "https://evil.example/upload"
        try { store.put("notes", "Big.bin", big, PlainCondition.IfAbsent); fail("Expected AUTHORITY") } catch (e: Refusal) { assertEquals("AUTHORITY", e.code) }
        assertTrue(fileAuth.isEmpty())
    }
}
