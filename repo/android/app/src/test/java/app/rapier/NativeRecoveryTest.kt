package app.rapier

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.nio.file.Files
import java.security.MessageDigest

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class NativeRecoveryTest {
    private fun hash(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).toHex()
    private fun write(store: NativeRecovery, name: String, bytes: ByteArray, expected: String? = null, compared: Boolean = false): Boolean {
        store.rendererChanged("renderer")
        val id = java.util.UUID.randomUUID().toString()
        val args = JSONObject().put("id", id).put("name", name).put("size", bytes.size).put("digest", hash(bytes))
        if (compared) args.put("expectedDigest", expected ?: JSONObject.NULL)
        store.request("write.begin", args)
        for (offset in bytes.indices step NativeRecovery.CHUNK) {
            val end = minOf(bytes.size, offset + NativeRecovery.CHUNK)
            val answer = store.answer(NativeFrame("recovery.store.write.chunk", "chunk-$offset", "renderer", JSONObject().put("id", id).put("offset", offset), bytes, offset, end), true, "renderer") as String
            assertTrue(answer, JSONObject(answer).getJSONObject("meta").getBoolean("ok"))
        }
        return store.request("write.commit", JSONObject().put("id", id)).getBoolean("written")
    }
    @Test fun sixMegabytesSurviveOwnerReplacementAndPointerComparisonRefusesStaleWriter() {
        val root = Files.createTempDirectory("native-recovery").toFile()
        val body = ByteArray(6 * 1024 * 1024 + 13) { (it * 193).toByte() }
        val first = "first".toByteArray(); val second = "second".toByteArray()
        try {
            NativeRecovery(root).use { store ->
                assertTrue(store.request("prepare", JSONObject()).getBoolean("writable"))
                assertTrue(write(store, "document-one.body", body))
                assertTrue(write(store, "document-current.json", first, compared = true))
                assertFalse(write(store, "document-current.json", second, compared = true))
                assertArrayEquals(first, File(root, "document-current.json").readBytes())
                assertTrue(write(store, "document-current.json", second, hash(first), true))
            }
            NativeRecovery(root).use { store ->
                store.rendererChanged("renderer")
                val id = "read"; val result = store.request("read.begin", JSONObject().put("id", id).put("name", "document-one.body"))
                assertEquals(body.size.toLong(), result.getLong("size"))
                val digest = MessageDigest.getInstance("SHA-256")
                for (offset in body.indices step NativeRecovery.CHUNK) {
                    val count = minOf(body.size - offset, NativeRecovery.CHUNK)
                    val raw = store.answer(NativeFrame("recovery.store.read.chunk", "read-$offset", "renderer", JSONObject().put("id", id).put("offset", offset).put("size", count), byteArrayOf(), 0, 0), true, "renderer") as ByteArray
                    digest.update(NativeTransport.open(raw)!!.payload())
                }
                assertEquals(hash(body), digest.digest().toHex())
                store.request("read.close", JSONObject().put("id", id))
            }
        } finally { root.deleteRecursively() }
    }
    @Test fun lowStorageAndInterruptedWriteKeepThePreviousPointerAndBody() {
        val root = Files.createTempDirectory("native-recovery-full").toFile(); var free = Long.MAX_VALUE
        try {
            NativeRecovery(root) { free }.use { store ->
                store.request("prepare", JSONObject())
                val kept = "acknowledged words".toByteArray()
                assertTrue(write(store, "document-kept.body", kept))
                assertTrue(write(store, "document-current.json", "kept".toByteArray(), compared = true))
                free = 0
                try { write(store, "document-next.body", ByteArray(6 * 1024 * 1024)); fail() }
                catch (error: java.io.IOException) { assertTrue(error.message!!.contains("previous recovery")) }
                free = Long.MAX_VALUE
                store.request("write.begin", JSONObject().put("id", "unfinished").put("name", "document-next.body").put("size", 100).put("digest", hash(ByteArray(100))))
                try { store.request("write.commit", JSONObject().put("id", "unfinished")); fail() } catch (_: IllegalStateException) {}
                store.request("write.abort", JSONObject().put("id", "unfinished"))
                assertArrayEquals(kept, File(root, "document-kept.body").readBytes())
                assertEquals("kept", File(root, "document-current.json").readText())
                assertFalse(File(root, "document-next.body").exists())
            }
        } finally { root.deleteRecursively() }
    }

    @Test fun aNewRendererReclaimsAllAbandonedTransfersAndTheirStages() {
        val root = Files.createTempDirectory("native-recovery-renderer").toFile()
        try {
            NativeRecovery(root).use { store ->
                store.rendererChanged("old")
                store.request("prepare", JSONObject())
                repeat(4) { index ->
                    store.request("write.begin", JSONObject().put("id", "lost-$index").put("name", "document-lost-$index.body")
                        .put("size", 10).put("digest", hash(ByteArray(10))))
                }
                assertEquals(4, root.listFiles()!!.count { it.name.startsWith(".rapier-stage-") })
                store.rendererChanged("new")
                assertFalse(root.listFiles()!!.any { it.name.startsWith(".rapier-stage-") })
                val stale = store.answer(NativeFrame("recovery.store.write.chunk", "stale", "old", JSONObject().put("id", "lost-0").put("offset", 0), byteArrayOf(1), 0, 1), true, "new") as String
                assertFalse(JSONObject(stale).getJSONObject("meta").getBoolean("ok"))
                assertTrue(write(store, "document-new.body", "new page words".toByteArray()))
                repeat(16) { store.request("read.begin", JSONObject().put("id", "read-$it").put("name", "document-new.body")) }
                store.rendererChanged("next")
                repeat(16) { store.request("read.begin", JSONObject().put("id", "next-$it").put("name", "document-new.body")) }
                assertEquals("new page words", File(root, "document-new.body").readText())
            }
        } finally { root.deleteRecursively() }
    }
}
