package app.rapier

import android.app.Application
import android.os.Bundle
import android.os.ParcelFileDescriptor
import app.rapier.sync.IRapierPro
import app.rapier.sync.IRapierSync
import app.rapier.sync.SyncProtocol
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.ByteArrayOutputStream
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class RapierSyncPlainSessionTest {
    private val id = "a".repeat(32)
    private val marker = "b".repeat(32)
    private val entitlement = object : IRapierPro.Stub() {
        override fun hasProEntitlement(major: Int) = Bundle().apply { putBoolean("ok", true) }
    }
    private open inner class Peer : IRapierSync.Stub() {
        var required = emptyList<String>()
        var authorized = false
        var destinations = arrayOf("$id/dropbox/$marker")
        var readReply = Bundle().apply { putBoolean("ok", true); putBoolean("missing", true) }
        override fun negotiate(major: Int, minor: Int, capabilities: Array<out String>): Bundle {
            required = capabilities.toList()
            return Bundle().apply {
                putBoolean("ok", true); putInt("protocolMajor", major); putInt("protocolMinor", minor)
                putStringArray("capabilities", SyncProtocol.TRANSFER.toTypedArray())
            }
        }
        override fun authorize(major: Int, callback: IRapierPro): Bundle {
            authorized = true
            return Bundle().apply { putBoolean("ok", true) }
        }
        override fun plainStatus(major: Int) = Bundle().apply { putBoolean("ok", true); putStringArray("destinations", destinations) }
        override fun plainGet(major: Int, destination: String, area: String, name: String) = readReply
        override fun plainList(major: Int, destination: String, area: String): Bundle = error("unused")
        override fun plainPut(major: Int, destination: String, area: String, name: String, bytes: ParcelFileDescriptor, size: Long, digest: String, ifAbsent: Boolean, ifRev: String?): Bundle = error("unused")
        override fun plainRemove(major: Int, destination: String, area: String, name: String, ifRev: String): Bundle = error("unused")
        override fun plainEnqueue(major: Int, destination: String, area: String, name: String, bytes: ParcelFileDescriptor, size: Long, digest: String, ifAbsent: Boolean, ifRev: String?, operationId: String, op: String, batchId: String, batchIndex: Int, batchSize: Int, dependencies: String): Bundle = error("unused")
        override fun plainOutbox(major: Int, destination: String): Bundle = error("unused")
        override fun plainOutboxGet(major: Int, destination: String, operationId: String): Bundle = error("unused")
        override fun plainOutboxAcknowledge(major: Int, destination: String, operationId: String, sha256: String, disposition: String): Bundle = error("unused")
        override fun detach(major: Int, controlId: String, generation: Long): Bundle = error("unused")
        override fun plainOutboxRetire(major: Int, destinationId: String, operationId: String, sha256: String): Bundle = error("unused")
        override fun plainBatchCommit(major: Int, destinationId: String, batchId: String, operationIds: Array<out String>): Bundle = error("unused")
        override fun plainBatchRetire(major: Int, destinationId: String, batchId: String, operationIds: Array<out String>, sha256s: Array<out String>): Bundle = error("unused")
        override fun plainLocate(major: Int, destinationId: String, area: String, id: String, operationId: String?): Bundle = error("unused")
        override fun plainMove(major: Int, destinationId: String, area: String, from: String, to: String, id: String, ifRev: String, operationId: String): Bundle = error("unused")
        override fun plainGitHubBatchCommit(major: Int, destinationId: String, batchId: String, operationIds: Array<out String>, place: String, expectedHead: String): Bundle = error("unused")
        override fun plainGitHubCensus(major: Int, destinationId: String): Bundle = error("unused")
        override fun signingPut(major: Int, id: String, provider: String, origin: String, statusToken: String, filename: String, expiresAt: Long): Bundle = error("unused")
        override fun signingRemove(major: Int, id: String): Bundle = error("unused")
        override fun resume(major: Int, destinationId: String, controlId: String, generation: Long): Bundle = error("unused")
        override fun pause(major: Int, controlId: String, generation: Long): Bundle = error("unused")
    }
    @Test fun negotiatesPlainFilesAndAuthorizesBeforeReadingApprovedDestinations() {
        val peer = Peer()
        val session = RapierSyncSession.negotiate(peer, entitlement)
        assertEquals(listOf("pro.entitlement", "plain.files", "retry.explicit"), peer.required)
        assertTrue(peer.authorized)
        assertEquals(listOf(Triple(id, "dropbox", marker)), session.plainDestinations())
        peer.destinations = emptyArray()
        assertTrue(session.plainDestinations().isEmpty())
    }
    @Test fun refusesDuplicateOrUnrecognizedDestinationReplies() {
        val peer = Peer(); val session = RapierSyncSession.negotiate(peer, entitlement)
        for (destinations in listOf(arrayOf("$id/dropbox/$marker", "$id/drive/$marker"), arrayOf("$id/vault/$marker"), arrayOf("$id/dropbox"), arrayOf("$id/dropbox/changed"))) {
            peer.destinations = destinations
            assertEquals("PROTOCOL", assertThrows(RapierSyncSession.Refused::class.java) { session.plainDestinations() }.code)
        }
    }
    @Test fun readsExactPlainBytesAndRefusesDigestMismatch() {
        val peer = Peer(); val session = RapierSyncSession.negotiate(peer, entitlement)
        val bytes = "\ufeff# Ordinary note\r\nExact α 😀\r\n".toByteArray()
        val file = File(RuntimeEnvironment.getApplication().cacheDir, "sync-plain-proof").apply { writeBytes(bytes) }
        val hash = java.security.MessageDigest.getInstance("SHA-256").digest(bytes).toHex()
        fun reply(digest: String) = Bundle().apply {
            putBoolean("ok", true); putParcelable("file", ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY))
            putLong("size", bytes.size.toLong()); putString("sha256", digest); putString("rev", "revision-1")
        }
        peer.readReply = reply(hash)
        val output = ByteArrayOutputStream()
        assertEquals(hash, session.plainGet(id, "notes", "Ordinary.md", output)!!.sha256)
        assertArrayEquals(bytes, output.toByteArray())
        peer.readReply = reply("0".repeat(64))
        assertEquals("DIGEST", assertThrows(RapierSyncSession.Refused::class.java) { session.plainGet(id, "notes", "Ordinary.md", ByteArrayOutputStream()) }.code)
    }
    @Test fun githubCohortKeepsItsCanonicalPlaceAndHeadAcrossAndroidDescriptors() {
        val place = SyncProtocol.gitHubPlace(id, marker, "12", "feature/native", "Team/Notes \u2028α 😀")
        assertEquals("[\"companion\",\"$id\",\"$marker\",[\"github\",\"12\",\"feature/native\",\"Team/Notes \u2028α 😀\",\"$marker\"],\"notes\"]", place)
        val head = "c".repeat(40); val batch = "d".repeat(32); val operation = "e".repeat(32)
        var captured: Pair<String, String>? = null; var commits = 0; var pages = 0
        val census = org.json.JSONObject().put("place", place).put("expectedHead", head).put("areas",
            org.json.JSONObject().put("notes", org.json.JSONArray().put(org.json.JSONObject()
                .put("name", "Note.md").put("rev", "f".repeat(40)).put("size", 7L)))
                .put("attachments", org.json.JSONArray()).put("audio", org.json.JSONArray()))
        var publication = org.json.JSONObject().put("id", batch).put("place", place).put("expectedHead", head)
            .put("commit", "1".repeat(40)).put("tree", "2".repeat(40)).put("receipts", org.json.JSONArray().put(
                org.json.JSONObject().put("id", operation).put("rev", org.json.JSONObject.NULL).put("sha256", org.json.JSONObject.NULL)))
        fun descriptor(value: org.json.JSONObject): Bundle {
            val bytes = value.toString().toByteArray(Charsets.UTF_8)
            val file = File(RuntimeEnvironment.getApplication().cacheDir, "github-cohort-page-" + pages++).apply { writeBytes(bytes) }
            return Bundle().apply {
                putBoolean("ok", true); putParcelable("page", ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY))
                putLong("size", bytes.size.toLong())
            }
        }
        val peer = object : Peer() {
            override fun negotiate(major: Int, minor: Int, capabilities: Array<out String>) =
                super.negotiate(major, minor, capabilities).apply {
                    putStringArray("capabilities", (SyncProtocol.TRANSFER + SyncProtocol.PLAIN_OUTBOX +
                        SyncProtocol.PLAIN_BATCH_RETIRE + SyncProtocol.PLAIN_GITHUB_BATCH).toTypedArray())
                }
            override fun plainGitHubCensus(major: Int, destinationId: String) = descriptor(census)
            override fun plainGitHubBatchCommit(major: Int, destinationId: String, batchId: String,
                operationIds: Array<out String>, place: String, expectedHead: String): Bundle {
                commits++; captured = place to expectedHead
                assertEquals(id, destinationId); assertArrayEquals(arrayOf(operation), operationIds)
                return Bundle().apply { putBoolean("ok", true); putBoolean("committed", true); putString("batchId", batchId); putInt("count", operationIds.size) }
            }
            override fun plainOutbox(major: Int, destination: String) = descriptor(org.json.JSONObject()
                .put("jobs", org.json.JSONArray()).put("retirements", org.json.JSONArray())
                .put("publications", org.json.JSONArray().put(publication)))
        }
        val session = RapierSyncSession.negotiate(peer, entitlement)
        assertEquals(place, session.plainGitHubCensus(id).getString("place"))
        assertEquals(1, session.plainGitHubBatchCommit(id, batch, listOf(operation), place, head).getInt("count"))
        assertEquals(place to head, captured)
        val receipt = session.plainOutboxPage(id).getJSONArray("publications").getJSONObject(0)
            .getJSONArray("receipts").getJSONObject(0)
        assertTrue(receipt.has("rev") && receipt.isNull("rev") && receipt.has("sha256") && receipt.isNull("sha256"))
        assertEquals("PROTOCOL", assertThrows(RapierSyncSession.Refused::class.java) {
            session.plainGitHubBatchCommit(id, batch, listOf(operation), place.replace("/", "\\/"), head)
        }.code)
        assertEquals("An alternate JSON spelling never crosses Binder", 1, commits)
        publication = org.json.JSONObject(publication.toString()).put("receipts", org.json.JSONArray().put(
            org.json.JSONObject().put("id", operation).put("rev", org.json.JSONObject.NULL).put("sha256", "3".repeat(64))))
        assertEquals("PROTOCOL", assertThrows(RapierSyncSession.Refused::class.java) { session.plainOutboxPage(id) }.code)
    }
    @Test fun admitsOffloadedSettingsDependenciesAcrossEnqueueAndOutbox() {
        val assetSha = "9".repeat(64); val manifestBytes = """{"version":1,"records":{}}""".toByteArray()
        val manifestSha = java.security.MessageDigest.getInstance("SHA-256").digest(manifestBytes).toHex()
        val manifestFile = File(RuntimeEnvironment.getApplication().cacheDir, "settings-manifest-proof").apply { writeBytes(manifestBytes) }
        val batch = "d".repeat(32); val operation = "e".repeat(32)
        val dep = org.json.JSONArray().put(org.json.JSONObject().put("area", ".rapier-settings").put("name", assetSha).put("sha256", assetSha).put("size", 2_621_440L))
        var pages = 0
        val peer = object : Peer() {
            override fun negotiate(major: Int, minor: Int, capabilities: Array<out String>) =
                super.negotiate(major, minor, capabilities).apply {
                    putStringArray("capabilities", (SyncProtocol.TRANSFER + SyncProtocol.PLAIN_OUTBOX + SyncProtocol.PLAIN_BATCH_RETIRE).toTypedArray())
                }
            override fun plainEnqueue(major: Int, destination: String, area: String, name: String, bytes: ParcelFileDescriptor, size: Long, digest: String,
                ifAbsent: Boolean, ifRev: String?, operationId: String, op: String, batchId: String, batchIndex: Int, batchSize: Int, dependencies: String): Bundle {
                bytes.close()
                return Bundle().apply {
                    putBoolean("ok", true); putBoolean("queued", false); putString("operationId", operationId); putString("op", op)
                    putString("state", "staged"); putString("sha256", digest); putLong("size", size)
                    putString("batchId", batchId); putInt("batchIndex", batchIndex); putInt("batchSize", batchSize)
                }
            }
            override fun plainOutbox(major: Int, destination: String): Bundle {
                val job = org.json.JSONObject().put("operationId", operation).put("op", "put").put("area", "notes").put("name", ".rapier-settings.json")
                    .put("size", manifestBytes.size.toLong()).put("sha256", manifestSha).put("ifAbsent", true).put("state", "queued")
                    .put("batchId", batch).put("batchIndex", 0).put("batchSize", 1).put("dependencies", dep)
                val body = org.json.JSONObject().put("jobs", org.json.JSONArray().put(job)).put("retirements", org.json.JSONArray()).toString().toByteArray(Charsets.UTF_8)
                val file = File(RuntimeEnvironment.getApplication().cacheDir, "settings-outbox-page-" + pages++).apply { writeBytes(body) }
                return Bundle().apply {
                    putBoolean("ok", true); putParcelable("page", ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)); putLong("size", body.size.toLong())
                }
            }
        }
        val session = RapierSyncSession.negotiate(peer, entitlement)
        assertEquals(1, session.validateDependencies(dep.toString()).length())
        assertEquals("staged", session.plainEnqueue(id, "notes", ".rapier-settings.json", manifestFile, manifestBytes.size.toLong(), manifestSha,
            true, null, operation, "put", batch, 0, 1, dep.toString()).getString("state"))
        assertEquals(".rapier-settings", session.plainOutboxPage(id).getJSONArray("jobs").getJSONObject(0)
            .getJSONArray("dependencies").getJSONObject(0).getString("area"))
        for (badArea in listOf("notes", ".rapier/history")) {
            val bad = org.json.JSONArray().put(org.json.JSONObject().put("area", badArea).put("name", assetSha).put("sha256", assetSha).put("size", 1L))
            assertEquals("PROTOCOL", assertThrows(RapierSyncSession.Refused::class.java) { session.validateDependencies(bad.toString()) }.code)
        }
        val duplicate = org.json.JSONArray().put(dep.getJSONObject(0)).put(dep.getJSONObject(0))
        assertEquals("PROTOCOL", assertThrows(RapierSyncSession.Refused::class.java) { session.validateDependencies(duplicate.toString()) }.code)
        val nonHex = org.json.JSONArray().put(org.json.JSONObject().put("area", ".rapier-settings").put("name", "font.ttf").put("sha256", assetSha).put("size", 1L))
        assertEquals("AUTHORITY", assertThrows(RapierSyncSession.Refused::class.java) { session.validateDependencies(nonHex.toString()) }.code)
    }
    @Test fun admitsOffloadedSettingsAreaInGitHubCensusAndValidatesEntries() {
        val place = SyncProtocol.gitHubPlace(id, marker, "12", "main", "Notes")
        val head = "c".repeat(40); val assetSha = "9".repeat(64)
        var pages = 0
        fun descriptor(value: org.json.JSONObject): Bundle {
            val bytes = value.toString().toByteArray(Charsets.UTF_8)
            val file = File(RuntimeEnvironment.getApplication().cacheDir, "github-settings-census-" + pages++).apply { writeBytes(bytes) }
            return Bundle().apply {
                putBoolean("ok", true); putParcelable("page", ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY))
                putLong("size", bytes.size.toLong())
            }
        }
        var currentCensus = org.json.JSONObject().put("place", place).put("expectedHead", head).put("areas",
            org.json.JSONObject().put("notes", org.json.JSONArray())
                .put("attachments", org.json.JSONArray())
                .put("audio", org.json.JSONArray())
                .put(".rapier-settings", org.json.JSONArray().put(
                    org.json.JSONObject().put("name", assetSha).put("rev", "f".repeat(40)).put("size", 2_621_440L))))
        val peer = object : Peer() {
            override fun negotiate(major: Int, minor: Int, capabilities: Array<out String>) =
                super.negotiate(major, minor, capabilities).apply {
                    putStringArray("capabilities", (SyncProtocol.TRANSFER + SyncProtocol.PLAIN_OUTBOX +
                        SyncProtocol.PLAIN_BATCH_RETIRE + SyncProtocol.PLAIN_GITHUB_BATCH).toTypedArray())
                }
            override fun plainGitHubCensus(major: Int, destinationId: String) = descriptor(currentCensus)
        }
        val session = RapierSyncSession.negotiate(peer, entitlement)
        val accepted = session.plainGitHubCensus(id)
        assertEquals(assetSha, accepted.getJSONObject("areas").getJSONArray(".rapier-settings").getJSONObject(0).getString("name"))

        currentCensus = org.json.JSONObject().put("place", place).put("expectedHead", head).put("areas",
            org.json.JSONObject().put("notes", org.json.JSONArray())
                .put("attachments", org.json.JSONArray())
                .put("audio", org.json.JSONArray())
                .put(".rapier-settings", org.json.JSONArray().put(
                    org.json.JSONObject().put("name", "not-a-sha").put("rev", "f".repeat(40)).put("size", 10L))))
        assertEquals("AUTHORITY", assertThrows(RapierSyncSession.Refused::class.java) { session.plainGitHubCensus(id) }.code)

        currentCensus = org.json.JSONObject().put("place", place).put("expectedHead", head).put("areas",
            org.json.JSONObject().put("notes", org.json.JSONArray())
                .put("attachments", org.json.JSONArray())
                .put("audio", org.json.JSONArray())
                .put(".rapier/history", org.json.JSONArray()))
        assertEquals("PROTOCOL", assertThrows(RapierSyncSession.Refused::class.java) { session.plainGitHubCensus(id) }.code)
    }

    @Test fun handsASigningLinkToTheCompanionOnlyWhenItOffersSigningPending() {
        var put: List<Any>? = null; var removed: String? = null
        fun peer(offered: Boolean) = object : Peer() {
            override fun negotiate(major: Int, minor: Int, capabilities: Array<out String>) =
                super.negotiate(major, minor, capabilities).apply {
                    putInt("protocolMinor", if (offered) 6 else 5)
                    putStringArray("capabilities", (SyncProtocol.TRANSFER + if (offered) listOf(SyncProtocol.SIGNING_PENDING) else emptyList()).toTypedArray())
                }
            override fun signingPut(major: Int, id: String, provider: String, origin: String, statusToken: String, filename: String, expiresAt: Long): Bundle {
                put = listOf(id, provider, origin, statusToken, filename, expiresAt)
                return Bundle().apply { putBoolean("ok", true); putString("id", id); putBoolean("ask", true) }
            }
            override fun signingRemove(major: Int, id: String): Bundle { removed = id; return Bundle().apply { putBoolean("ok", true); putString("id", id) } }
        }
        val session = RapierSyncSession.negotiate(peer(true), entitlement)
        assertTrue(session.signingPut("abcdefgh12345678", "icloud", "https://rapier.website", "token-123456", "Lease.pdf", 1_800_000_000_000L))
        assertEquals(listOf<Any>("abcdefgh12345678", "icloud", "https://rapier.website", "token-123456", "Lease.pdf", 1_800_000_000_000L), put)
        session.signingRemove("abcdefgh12345678"); assertEquals("abcdefgh12345678", removed)
        val old = RapierSyncSession.negotiate(peer(false), entitlement)
        assertEquals("CAPABILITY", assertThrows(RapierSyncSession.Refused::class.java) { old.signingPut("abcdefgh12345678", "icloud", "https://rapier.website", "token-123456", "x", 1L) }.code)
    }
}
