package app.rapier

import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.nio.file.Files

class ShareInboxPruneTest {
    @Test fun acceptedBatchesGoAfterAWeekAndOpenOnesStay() {
        val noBackup = Files.createTempDirectory("rapier-share-prune").toFile()
        try {
            val inbox = NativeShareInbox(noBackup)
            val taken = "00000000-0000-4000-8000-000000000001"; val open = "00000000-0000-4000-8000-000000000002"
            for (batch in listOf(taken, open)) inbox.stage(batch, listOf(NativeShareInbox.Input("a.txt", "text/plain") { "words".byteInputStream() }))
            val entry = inbox.list().single { it.id.startsWith(taken) }
            inbox.ack(entry.id, entry.digest)
            val week = 8L * 24 * 3600 * 1000
            for (batch in listOf(taken, open)) File(noBackup, "shared-notes/$batch/manifest").setLastModified(System.currentTimeMillis() - week)
            assertEquals(listOf("$open:0"), inbox.list().map { it.id })
            assertFalse("an accepted batch a week old is removed", File(noBackup, "shared-notes/$taken").exists())
            assertTrue("a batch still waiting keeps its bytes", File(noBackup, "shared-notes/$open/0.bytes").isFile)
            assertTrue(inbox.contains(open) && !inbox.contains(taken))
        } finally { noBackup.deleteRecursively() }
    }

    @Test fun aFreshAcceptedBatchStillAnswersARecreatedLaunch() {
        val noBackup = Files.createTempDirectory("rapier-share-prune").toFile()
        try {
            val inbox = NativeShareInbox(noBackup); val batch = "00000000-0000-4000-8000-000000000003"
            inbox.stage(batch, listOf(NativeShareInbox.Input("a.txt", "text/plain") { "words".byteInputStream() }))
            inbox.list().single().let { inbox.ack(it.id, it.digest) }
            assertTrue(inbox.list().isEmpty() && inbox.contains(batch))
        } finally { noBackup.deleteRecursively() }
    }

    @Test fun damagedBatchManifestDoesNotBrickHealthyIncomingShares() {
        val noBackup = Files.createTempDirectory("rapier-share-corrupt").toFile()
        try {
            val inbox = NativeShareInbox(noBackup)
            val damaged = "00000000-0000-4000-8000-000000000004"
            val healthy = "00000000-0000-4000-8000-000000000005"
            inbox.stage(damaged, listOf(NativeShareInbox.Input("broken.txt", "text/plain") { "x".byteInputStream() }))
            inbox.stage(healthy, listOf(NativeShareInbox.Input("good.md", "text/markdown") { "kept words".byteInputStream() }))
            File(noBackup, "shared-notes/$damaged/manifest").writeBytes(byteArrayOf(0, 0))
            val listed = inbox.list()
            assertEquals(listOf("$healthy:0"), listed.map { it.id })
            assertEquals("kept words", String(inbox.read("$healthy:0", 0, 10), Charsets.UTF_8))
        } finally { noBackup.deleteRecursively() }
    }
}
