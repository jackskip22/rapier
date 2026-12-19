package app.rapier.sync

import android.app.Application
import java.io.File
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = Application::class)
class SigningNoticeTest {
    private object Plain : SigningSeal {
        override fun seal(bytes: ByteArray) = bytes.reversedArray()
        override fun open(bytes: ByteArray) = bytes.reversedArray()
    }
    private val now = 1_800_000_000_000L
    private fun link(id: String = "abcdefgh12345678", provider: String = "icloud", origin: String = "https://rapier.website", expires: Long = now + 86_400_000L) =
        SigningNoticePolicy.admit(id, provider, origin, "token-123456", "Lease.pdf", expires, now).copy(expiresAt = expires)
    private fun store(): SigningNoticeStore = SigningNoticeStore(File.createTempFile("signing", ".bin").apply { delete() }, Plain)
    private fun refused(block: () -> Unit) = assertEquals("PROTOCOL", assertThrows(Refusal::class.java, block).code)

    @Test fun policyAdmitsOnlyAStatusReadOfALink() {
        link(); link(provider = "cloudflare", origin = "https://sign.example.workers.dev")
        refused { link(provider = "icloud", origin = "https://evil.example") }
        refused { link(origin = "http://rapier.website") }
        refused { link(provider = "dropbox") }
        refused { link(id = "no") }
        refused { link(expires = now - 1) }
        refused { link(expires = now + 40L * 86_400_000L) }
        refused { SigningNoticePolicy.admit("abcdefgh12345678", "icloud", "https://rapier.website", "short", "x", now + 1000, now) }
    }

    @Test fun theStoreSealsItsEntriesAndKeepsAtMostTwenty() {
        val s = store()
        s.replace((1..25).map { link(id = "link%08d".format(it)) })
        assertEquals(20, s.list().size)
        val raw = File(s.javaClass.getDeclaredField("file").apply { isAccessible = true }.get(s).toString()).readBytes()
        assertFalse(String(raw).contains("token-123456"))
        s.remove("link00000001"); assertEquals(19, s.list().size)
    }

    @Test fun aSignedLinkIsReportedOnceThenDroppedWhenItExpires() {
        val s = store(); s.replace(listOf(link(), link(id = "waiting12345678"), link(id = "gone12345678", provider = "cloudflare", origin = "https://w.example"), link(id = "denied1234567")))
        val seen = ArrayList<String>()
        val ask = { url: String, token: String ->
            seen.add(url); assertEquals("token-123456", token)
            when {
                url.endsWith("/abcdefgh12345678") -> SigningAnswer(200, "{\"status\":\"Signed\"}")
                url.endsWith("/waiting12345678") -> SigningAnswer(200, "{\"status\":\"Waiting\"}")
                url.endsWith("/gone12345678") -> SigningAnswer(404, null)
                else -> SigningAnswer(403, null)
            }
        }
        val signed = SigningNoticeCheck.run(s, now, ask)
        assertEquals(listOf("abcdefgh12345678"), signed.map { it.id })
        assertEquals(listOf("abcdefgh12345678", "waiting12345678"), s.list().map { it.id })
        s.markNotified("abcdefgh12345678")
        seen.clear()
        assertTrue(SigningNoticeCheck.run(s, now, ask).isEmpty())
        assertFalse(seen.any { it.endsWith("/abcdefgh12345678") })
        assertTrue(SigningNoticeCheck.run(s, now + 2 * 86_400_000L, ask).isEmpty())
        assertTrue(s.list().isEmpty())
    }

    @Test fun theNotificationDialogIsAskedForOnceAndOnlyWhereTheSystemAsks() {
        val context = org.robolectric.RuntimeEnvironment.getApplication()
        assertTrue(SigningNoticeAsk.needed(context))
        SigningNoticeAsk.mark(context)
        assertFalse(SigningNoticeAsk.needed(context))
    }

    @Test fun anUnreachableServiceLeavesTheLinkForNextTime() {
        val s = store(); s.replace(listOf(link()))
        assertTrue(SigningNoticeCheck.run(s, now) { _, _ -> null }.isEmpty())
        assertEquals(1, s.list().size)
    }
}
