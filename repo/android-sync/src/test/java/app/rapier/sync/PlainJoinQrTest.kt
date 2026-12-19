package app.rapier.sync

import android.app.Application
import android.graphics.Color
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = Application::class)
class PlainJoinQrTest {
    private fun token(json: JSONObject): String =
        "https://rapier.website/#join=" + Base64.getUrlEncoder().withoutPadding().encodeToString(json.toString().toByteArray(Charsets.UTF_8))

    private fun bitmapDigest(text: String, expectedSize: Int): String {
        val bmp = PlainJoinQr.renderBitmap(text, scale = 1, margin = 0)
        try {
            assertEquals(expectedSize, bmp.width)
            assertEquals(expectedSize, bmp.height)
            val rows = buildString {
                for (r in 0 until expectedSize) {
                    if (r > 0) append('\n')
                    for (c in 0 until expectedSize) {
                        val px = bmp.getPixel(c, r)
                        assertTrue("QR modules must be strictly black or white", px == Color.BLACK || px == Color.WHITE)
                        append(if (px == Color.BLACK) '1' else '0')
                    }
                }
            }
            return SyncPolicy.digest(rows.toByteArray(Charsets.UTF_8))
        } finally {
            bmp.recycle()
        }
    }

    @Test fun r2JurisdictionRoundTripsWithoutClobberingToDefault() {
        val acct = "a".repeat(32)
        for (jurisdiction in listOf("default", "eu", "fedramp")) {
            val place = PlainDestination("1".repeat(32), "r2", "$acct $jurisdiction my-bucket", "Work Notes", "b".repeat(32))
            val coords = mapOf("accountId" to acct, "jurisdiction" to jurisdiction, "bucket" to "my-bucket")
            val url = PlainJoinQr.encodeJoinUrl(place, coords)
            assertTrue(url.startsWith("https://rapier.website/#join="))
            val expectedHost = if (jurisdiction == "default") "$acct.r2.cloudflarestorage.com" else "$acct.$jurisdiction.r2.cloudflarestorage.com"
            val rawJson = String(Base64.getUrlDecoder().decode(url.substringAfter("#join=")), Charsets.UTF_8)
            val parsed = JSONObject(rawJson)
            assertEquals("https://$expectedHost", parsed.getString("e"))

            val decoded = PlainJoinQr.decodeJoinUrl(url)
            assertNotNull("Valid R2 $jurisdiction join URL must decode", decoded)
            assertEquals("r2", decoded!!.service)
            assertEquals("Work Notes", decoded.folder)
            assertEquals(acct, decoded.fields["accountId"])
            assertEquals("my-bucket", decoded.fields["bucket"])
            assertEquals(jurisdiction, decoded.fields["jurisdiction"])
        }
    }

    @Test fun decodeJoinUrlMatchesWebStrictValidationAndRejectsTamperedFields() {
        val dav = PlainJoinQr.decodeJoinUrl(
            "https://rapier.website/#join=eyJ2IjoxLCJwIjoid2ViZGF2IiwiZiI6Ik5vdGVzIiwiZSI6Imh0dHBzOi8vZGF2LmV4YW1wbGUub3JnL2ZpbGVzLyIsInUiOiJhbGV4In0",
        )
        assertNotNull(dav)
        assertEquals("webdav", dav!!.service)
        assertEquals("Notes", dav.folder)
        assertEquals("https://dav.example.org/files/", dav.fields["endpoint"])
        assertEquals("alex", dav.fields["username"])

        val rejected = listOf(
            JSONObject().put("v", "1").put("p", "webdav").put("f", "Notes").put("e", "https://dav.example.org/"),
            JSONObject().put("v", 2).put("p", "webdav").put("f", "Notes").put("e", "https://dav.example.org/"),
            JSONObject().put("v", 1).put("p", "webdav").put("f", "Notes").put("e", "https://dav.example.org/").put("password", "secret"),
            JSONObject().put("v", 1).put("p", "s3").put("f", "Notes").put("b", "my-bucket").put("secretAccessKey", "secret"),
            JSONObject().put("v", 1).put("p", "s3").put("f", "Notes").put("e", "http://evil.example/").put("b", "my-bucket"),
            JSONObject().put("v", 1).put("p", "s3").put("f", "Notes").put("e", "https://u:p@s3.example.org/").put("b", "my-bucket"),
            JSONObject().put("v", 1).put("p", "webdav").put("f", "Notes").put("e", "https://dav.example.org/").put("srv", "http://evil.example/"),
            JSONObject().put("v", 1).put("p", "s3").put("f", "Notes").put("s", "evil-preset").put("b", "my-bucket"),
            JSONObject().put("v", 1).put("p", "s3").put("f", "Notes").put("b", 12345),
            JSONObject().put("v", 1).put("p", "webdav").put("f", "Notes").put("e", "https://dav.example.org/").put("u", true),
            JSONObject().put("v", 1).put("p", "webdav").put("f", JSONArray().put("Notes")).put("e", "https://dav.example.org/"),
            JSONObject().put("v", 1).put("p", "webdav").put("f", "Notes\nInjected").put("e", "https://dav.example.org/"),
            JSONObject().put("v", 1).put("p", "s3").put("f", "Notes").put("s", "r2").put("a", "bad/account").put("b", "my-bucket"),
        )
        for (bad in rejected) {
            assertNull("Must reject tampered join payload: $bad", PlainJoinQr.decodeJoinUrl(token(bad)))
        }
    }

    @Test fun renderBitmapMatchesWebQrMatrixBitForBitAcrossVersionsAndQuietZone() {
        val vectors = listOf(
            Triple("https://rapier.website/#join=demo", 29, "8f8d3f6c0fc5aa7319e0c7776456778cb73e31e8c4de6dacbcc1473e508cb9a0"),
            Triple(
                "https://rapier.website/#join=eyJ2IjoxLCJwIjoid2ViZGF2IiwiZiI6Ik5vdGVzIiwiZSI6Imh0dHBzOi8vZGF2LmV4YW1wbGUub3JnL2ZpbGVzLyIsInUiOiJhbGV4In0",
                45,
                "44183bf73c7afe8d7d576cfe4f7655895fe2d61c7be194318a12f32d9404b8d1",
            ),
            Triple(
                "https://rapier.website/#join=eyJ2IjoxLCJwIjoiczMiLCJmIjoiV29yayBBcmNoaXZlIEZvbGRlciBXaXRoIExvbmdlciBOYW1lIiwicyI6InIyIiwiZSI6Imh0dHBzOi8vYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWEuZXUucjIuY2xvdWRmbGFyZXN0b3JhZ2UuY29tLyIsImEiOiJhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYSIsImIiOiJteS1yYXBpZXItbm90ZXMtZXUtYnVja2V0IiwiciI6ImF1dG8ifQ",
                65,
                "94d5e91c36d8f28027ee3b9846671a3cb3851a26d83553911139249627590e85",
            ),
        )
        for ((url, size, expectedHash) in vectors) {
            assertEquals("QR bitmap for $url must match web qr-code.mjs bit-for-bit", expectedHash, bitmapDigest(url, size))
        }

        val padded = PlainJoinQr.renderBitmap("https://rapier.website/#join=demo")
        try {
            assertEquals((29 + 6) * 8, padded.width)
            assertEquals((29 + 6) * 8, padded.height)
            assertEquals(Color.WHITE, padded.getPixel(0, 0))
            assertEquals(Color.BLACK, padded.getPixel(3 * 8, 3 * 8))
        } finally {
            padded.recycle()
        }

        val tooLarge = assertThrows(Refusal::class.java) {
            PlainJoinQr.renderBitmap("https://rapier.website/#join=" + "a".repeat(700))
        }
        assertEquals("TOO_LARGE", tooLarge.code)
    }
}
