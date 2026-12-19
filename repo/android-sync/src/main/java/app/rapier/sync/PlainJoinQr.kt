package app.rapier.sync

import android.graphics.Bitmap
import android.graphics.Color
import java.net.URI
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.util.Base64
import kotlin.math.abs
import kotlin.math.floor
import org.json.JSONObject

internal object PlainJoinQr {
    data class DecodedJoin(val service: String, val folder: String, val fields: Map<String, String>)

    private val ALLOWED_KEYS = setOf("v", "p", "f", "s", "e", "srv", "a", "b", "r", "u")
    private val ALLOWED_PRESETS = setOf("other", "nextcloud", "owncloud", "r2", "aws", "tigris")
    private val ACCOUNT_ID = Regex("^[a-z0-9][a-z0-9.-]{0,63}$", RegexOption.IGNORE_CASE)
    private val CTRL = Regex("[\\x00-\\x1f\\x7f]")
    private val TOKEN = Regex("^[A-Za-z0-9_-]{4,2048}$")
    private val ECC_L = arrayOf(
        intArrayOf(),
        intArrayOf(26, 7, 1, 19, 0, 0), intArrayOf(44, 10, 1, 34, 0, 0), intArrayOf(70, 15, 1, 55, 0, 0),
        intArrayOf(100, 20, 1, 80, 0, 0), intArrayOf(134, 26, 1, 108, 0, 0), intArrayOf(172, 18, 2, 68, 0, 0),
        intArrayOf(196, 20, 2, 78, 0, 0), intArrayOf(242, 24, 2, 97, 0, 0), intArrayOf(292, 30, 2, 116, 0, 0),
        intArrayOf(346, 18, 2, 68, 2, 69), intArrayOf(404, 20, 4, 81, 0, 0), intArrayOf(466, 24, 2, 92, 2, 93),
        intArrayOf(532, 26, 4, 107, 0, 0), intArrayOf(581, 30, 3, 115, 1, 116), intArrayOf(655, 22, 5, 87, 1, 88),
        intArrayOf(733, 24, 5, 98, 1, 99),
    )
    private val ALIGN = arrayOf(
        intArrayOf(), intArrayOf(), intArrayOf(6, 18), intArrayOf(6, 22), intArrayOf(6, 26), intArrayOf(6, 30),
        intArrayOf(6, 34), intArrayOf(6, 22, 38), intArrayOf(6, 24, 42), intArrayOf(6, 26, 46), intArrayOf(6, 28, 50),
        intArrayOf(6, 30, 54), intArrayOf(6, 32, 58), intArrayOf(6, 34, 62), intArrayOf(6, 26, 46, 66),
        intArrayOf(6, 26, 48, 70), intArrayOf(6, 26, 50, 74),
    )
    private val EXP = IntArray(512)
    private val LOG = IntArray(256)
    init {
        var x = 1
        for (i in 0 until 255) {
            EXP[i] = x; EXP[i + 255] = x; LOG[x] = i
            x = x shl 1
            if ((x and 0x100) != 0) x = x xor 0x11d
        }
    }
    private fun gfMul(a: Int, b: Int) = if (a != 0 && b != 0) EXP[LOG[a] + LOG[b]] else 0

    private fun cleanHttps(raw: String?): String? {
        val trimmed = raw?.trim()?.takeIf { it.isNotEmpty() && it.length <= 512 } ?: return null
        val uri = try { URI(trimmed) } catch (_: Exception) { return null }
        if (!uri.scheme.equals("https", ignoreCase = true) || uri.userInfo != null || uri.rawUserInfo != null ||
            uri.rawQuery != null || uri.rawFragment != null || uri.host.isNullOrBlank()) return null
        return uri.toASCIIString()
    }

    private fun r2JurisdictionFromEndpoint(endpoint: String?): String {
        val host = try { if (endpoint == null) "" else URI(endpoint).host?.lowercase().orEmpty() } catch (_: Exception) { "" }
        return when {
            host.endsWith(".eu.r2.cloudflarestorage.com") -> "eu"
            host.endsWith(".fedramp.r2.cloudflarestorage.com") -> "fedramp"
            else -> "default"
        }
    }

    fun encodeJoinUrl(place: PlainDestination, coords: Map<String, String>): String {
        val folder = place.folder.replace(CTRL, "").trim()
        if (folder.isEmpty() || folder.length > 256) throw Refusal("DESTINATION", "Choose the folder first.")
        val json = JSONObject().put("v", 1).put("f", folder)
        when (place.service) {
            "webdav" -> {
                json.put("p", "webdav")
                cleanHttps(coords["endpoint"])?.let { json.put("e", it) } ?: throw Refusal("DESTINATION", "No WebDAV address saved.")
                coords["username"]?.trim()?.takeIf { it.isNotEmpty() && it.length <= 128 }?.let { json.put("u", it) }
            }
            "s3" -> {
                json.put("p", "s3")
                cleanHttps(coords["endpoint"])?.let { json.put("e", it) }
                coords["bucket"]?.trim()?.takeIf { it.isNotEmpty() && it.length <= 128 }?.let { json.put("b", it) }
                coords["region"]?.trim()?.takeIf { it.isNotEmpty() && it.length <= 64 }?.let { json.put("r", it) }
            }
            "r2" -> {
                json.put("p", "s3").put("s", "r2").put("r", "auto")
                val jurisdiction = coords["jurisdiction"]?.trim()?.lowercase()?.takeIf { it in setOf("default", "eu", "fedramp") } ?: "default"
                coords["accountId"]?.trim()?.lowercase()?.takeIf { ACCOUNT_ID.matches(it) }?.let {
                    json.put("a", it)
                    val host = "$it." + (if (jurisdiction == "default") "" else "$jurisdiction.") + "r2.cloudflarestorage.com"
                    json.put("e", "https://$host")
                }
                coords["bucket"]?.trim()?.takeIf { it.isNotEmpty() && it.length <= 128 }?.let { json.put("b", it) }
            }
            else -> throw Refusal("CAPABILITY", "Only WebDAV, S3, and R2 support join links.")
        }
        val token = Base64.getUrlEncoder().withoutPadding().encodeToString(json.toString().toByteArray(Charsets.UTF_8))
        return "https://rapier.website/#join=$token"
    }

    fun decodeJoinUrl(input: String): DecodedJoin? {
        var token = input.trim().takeIf { it.length in 6..4096 } ?: return null
        val idx = token.indexOf("#join=")
        if (idx >= 0) token = token.substring(idx + 6) else if (token.startsWith("join=")) token = token.substring(5)
        val amp = token.indexOf('&')
        if (amp >= 0) token = token.substring(0, amp)
        if (!TOKEN.matches(token)) return null
        val obj = try {
            val rawBytes = Base64.getUrlDecoder().decode(token)
            val text = Charsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(rawBytes)).toString()
            JSONObject(text)
        } catch (_: Exception) { return null }
        if (obj.opt("v") != 1) return null
        val names = obj.keys()
        while (names.hasNext()) if (names.next() !in ALLOWED_KEYS) return null
        fun exactString(key: String): Pair<Boolean, String?> {
            if (!obj.has(key)) return true to null
            val raw = obj.opt(key)
            return if (raw is String) true to raw else false to null
        }
        val (pOk, pRaw) = exactString("p"); if (!pOk || pRaw !in setOf("webdav", "s3")) return null
        val (fOk, fRaw) = exactString("f")
        val f = if (fOk && fRaw != null && fRaw.length <= 256 && !CTRL.containsMatchIn(fRaw)) fRaw.trim() else ""
        if (f.isEmpty()) return null
        val (sOk, sRaw) = exactString("s"); if (!sOk) return null
        if (sRaw != null && sRaw !in ALLOWED_PRESETS) return null
        val (eOk, eRaw) = exactString("e"); if (!eOk) return null
        val ep = if (eRaw != null) cleanHttps(eRaw) ?: return null else null
        val (srvOk, srvRaw) = exactString("srv"); if (!srvOk) return null
        val srv = if (srvRaw != null) cleanHttps(srvRaw) ?: return null else null

        val fields = linkedMapOf<String, String>()
        if (pRaw == "webdav") {
            val (uOk, uRaw) = exactString("u"); if (!uOk) return null
            if (uRaw != null) {
                val u = uRaw.trim()
                if (u.isEmpty() || uRaw.length > 128) return null
                fields["username"] = u
            }
            val endpoint = ep ?: srv ?: return null
            fields["endpoint"] = endpoint
            return DecodedJoin("webdav", f, fields)
        }
        val (aOk, aRaw) = exactString("a"); if (!aOk) return null
        val acct = if (aRaw != null) {
            if (!ACCOUNT_ID.matches(aRaw)) return null
            aRaw.lowercase()
        } else ""
        val (bOk, bRaw) = exactString("b"); if (!bOk) return null
        val bucket = if (bRaw != null) {
            val trimmed = bRaw.trim()
            if (trimmed.isEmpty() || bRaw.length > 128) return null
            trimmed
        } else ""
        val (rOk, rRaw) = exactString("r"); if (!rOk) return null
        val region = if (rRaw != null) {
            val trimmed = rRaw.trim()
            if (trimmed.isEmpty() || rRaw.length > 64) return null
            trimmed
        } else ""
        if (sRaw == "r2" && acct.isNotEmpty()) {
            fields["accountId"] = acct
            if (bucket.isNotEmpty()) fields["bucket"] = bucket
            fields["jurisdiction"] = r2JurisdictionFromEndpoint(ep)
            return DecodedJoin("r2", f, fields)
        }
        if (ep != null) fields["endpoint"] = ep
        if (bucket.isNotEmpty()) fields["bucket"] = bucket
        if (region.isNotEmpty()) fields["region"] = region
        if (ep == null && acct.isEmpty() && bucket.isEmpty()) return null
        return DecodedJoin("s3", f, fields)
    }

    private fun rsEncode(data: IntArray, ecLen: Int): IntArray {
        var gen = intArrayOf(1)
        for (i in 0 until ecLen) {
            val next = IntArray(gen.size + 1)
            for (j in gen.indices) {
                next[j] = next[j] xor gen[j]
                next[j + 1] = next[j + 1] xor gfMul(gen[j], EXP[i])
            }
            gen = next
        }
        val rem = IntArray(ecLen)
        for (b in data) {
            val factor = b xor rem[0]
            System.arraycopy(rem, 1, rem, 0, ecLen - 1)
            rem[ecLen - 1] = 0
            for (j in 0 until ecLen) rem[j] = rem[j] xor gfMul(gen[j + 1], factor)
        }
        return rem
    }

    private fun maskBit(mask: Int, r: Int, c: Int): Boolean = when (mask) {
        0 -> (r + c) % 2 == 0
        1 -> r % 2 == 0
        2 -> c % 3 == 0
        3 -> (r + c) % 3 == 0
        4 -> (r / 2 + c / 3) % 2 == 0
        5 -> ((r * c) % 2) + ((r * c) % 3) == 0
        6 -> (((r * c) % 2) + ((r * c) % 3)) % 2 == 0
        else -> (((r + c) % 2) + ((r * c) % 3)) % 2 == 0
    }

    private fun formatBits(mask: Int): Int {
        val data = (0b01 shl 3) or mask
        var rem = data shl 10
        for (i in 14 downTo 10) if (((rem ushr i) and 1) != 0) rem = rem xor (0x537 shl (i - 10))
        return ((data shl 10) or rem) xor 0x5412
    }

    private fun penalty(grid: IntArray, n: Int): Int {
        var score = 0
        fun linePenalty(horizontal: Boolean) {
            for (i in 0 until n) {
                var runColor = if (horizontal) grid[i * n] else grid[i]
                var runLen = 1
                var h = 0
                for (j in 0 until n) {
                    val v = if (horizontal) grid[i * n + j] else grid[j * n + i]
                    if (j > 0) {
                        if (v == runColor) {
                            runLen++
                            if (runLen == 5) score += 3 else if (runLen > 5) score += 1
                        } else {
                            runColor = v
                            runLen = 1
                        }
                    }
                    h = ((h shl 1) or (if (v != 0) 1 else 0)) and 0x7ff
                    if (j >= 10 && (h == 0b10111010000 || h == 0b00001011101)) score += 40
                }
            }
        }
        linePenalty(true)
        linePenalty(false)
        for (r in 0 until n - 1) for (c in 0 until n - 1) {
            val v = grid[r * n + c]
            if (v == grid[r * n + c + 1] && v == grid[(r + 1) * n + c] && v == grid[(r + 1) * n + c + 1]) score += 3
        }
        var dark = 0
        for (v in grid) if (v != 0) dark++
        score += floor(abs((dark * 20.0) / (n * n) - 10.0)).toInt() * 10
        return score
    }

    fun renderBitmap(text: String, scale: Int = 8, margin: Int = 3): Bitmap {
        val bytes = text.toByteArray(Charsets.UTF_8)
        var ver = 1
        while (ver <= 16) {
            val row = ECC_L[ver]
            val cap = row[2] * row[3] + row[4] * row[5]
            val hBits = 4 + if (ver < 10) 8 else 16
            if ((hBits + bytes.size * 8 + 7) / 8 <= cap) break
            ver++
        }
        if (ver > 16) throw Refusal("TOO_LARGE", "Join link is too long for a QR code.")
        val spec = ECC_L[ver]
        val totalCw = spec[0]; val ecLen = spec[1]; val b1 = spec[2]; val d1 = spec[3]; val b2 = spec[4]; val d2 = spec[5]
        val dataCap = b1 * d1 + b2 * d2
        val bits = ArrayList<Int>(dataCap * 8)
        fun push(v: Int, len: Int) { for (i in len - 1 downTo 0) bits.add((v ushr i) and 1) }
        push(0b0100, 4); push(bytes.size, if (ver < 10) 8 else 16)
        for (b in bytes) push(b.toInt() and 0xff, 8)
        push(0, minOf(4, dataCap * 8 - bits.size))
        while (bits.size % 8 != 0) bits.add(0)
        val data = IntArray(dataCap)
        for (i in 0 until bits.size / 8) {
            var v = 0; for (b in 0 until 8) v = (v shl 1) or bits[i * 8 + b]; data[i] = v
        }
        var pad = 0
        for (i in bits.size / 8 until dataCap) { data[i] = if (pad == 0) 0xec else 0x11; pad = pad xor 1 }
        val blocks = ArrayList<IntArray>(); val ecs = ArrayList<IntArray>()
        var off = 0
        for (i in 0 until b1 + b2) {
            val len = if (i < b1) d1 else d2
            val slice = data.copyOfRange(off, off + len); off += len
            blocks.add(slice); ecs.add(rsEncode(slice, ecLen))
        }
        val cw = IntArray(totalCw); var pos = 0
        for (c in 0 until maxOf(d1, d2)) for (blk in blocks) if (c < blk.size) cw[pos++] = blk[c]
        for (c in 0 until ecLen) for (ec in ecs) cw[pos++] = ec[c]

        val n = ver * 4 + 17
        val base = IntArray(n * n); val fn = BooleanArray(n * n)
        fun setFn(r: Int, c: Int, dark: Boolean) {
            if (r in 0 until n && c in 0 until n) { fn[r * n + c] = true; base[r * n + c] = if (dark) 1 else 0 }
        }
        fun finder(r0: Int, c0: Int) {
            for (dr in -1..7) for (dc in -1..7) {
                val in7 = dr in 0..6 && dc in 0..6
                val dark = in7 && (dr == 0 || dr == 6 || dc == 0 || dc == 6 || (dr in 2..4 && dc in 2..4))
                setFn(r0 + dr, c0 + dc, dark)
            }
        }
        finder(0, 0); finder(0, n - 7); finder(n - 7, 0)
        for (i in 8 until n - 8) { setFn(6, i, i % 2 == 0); setFn(i, 6, i % 2 == 0) }
        val pts = ALIGN[ver]
        for (i in pts.indices) for (j in pts.indices) {
            if ((i == 0 && j == 0) || (i == 0 && j == pts.lastIndex) || (i == pts.lastIndex && j == 0)) continue
            for (dr in -2..2) for (dc in -2..2) setFn(pts[i] + dr, pts[j] + dc, maxOf(abs(dr), abs(dc)) != 1)
        }
        setFn(4 * ver + 9, 8, true)
        for (i in 0 until 9) if (i != 6) { fn[8 * n + i] = true; fn[i * n + 8] = true }
        for (i in 0 until 8) { fn[8 * n + (n - 1 - i)] = true; fn[(n - 1 - i) * n + 8] = true }
        if (ver >= 7) {
            var rem = ver shl 12
            for (i in 17 downTo 12) if (((rem ushr i) and 1) != 0) rem = rem xor (0x1f25 shl (i - 12))
            val vb = (ver shl 12) or rem
            for (i in 0 until 18) {
                val bit = ((vb ushr i) and 1) == 1; val r = i / 3; val c = n - 11 + (i % 3)
                setFn(r, c, bit); setFn(c, r, bit)
            }
        }
        var bitIdx = 0; var upward = true; var right = n - 1
        while (right >= 1) {
            if (right == 6) right = 5
            for (step in 0 until n) {
                val r = if (upward) n - 1 - step else step
                for (dc in 0..1) {
                    val c = right - dc
                    if (fn[r * n + c]) continue
                    val bi = bitIdx ushr 3
                    base[r * n + c] = if (bi < cw.size) ((cw[bi] ushr (7 - (bitIdx and 7))) and 1) else 0
                    bitIdx++
                }
            }
            upward = !upward; right -= 2
        }
        fun stampFormat(grid: IntArray, mask: Int) {
            val fb = formatBits(mask)
            for (i in 0..5) grid[8 * n + i] = (fb ushr (14 - i)) and 1
            grid[8 * n + 7] = (fb ushr 8) and 1; grid[8 * n + 8] = (fb ushr 7) and 1; grid[7 * n + 8] = (fb ushr 6) and 1
            for (i in 9..14) grid[(14 - i) * n + 8] = (fb ushr (14 - i)) and 1
            for (i in 0..7) grid[8 * n + (n - 1 - i)] = (fb ushr i) and 1
            for (i in 8..14) grid[(n - 15 + i) * n + 8] = (fb ushr i) and 1
        }
        var best = base
        var bestScore = Int.MAX_VALUE
        for (m in 0 until 8) {
            val cand = base.copyOf()
            for (r in 0 until n) for (c in 0 until n) if (!fn[r * n + c] && maskBit(m, r, c)) cand[r * n + c] = cand[r * n + c] xor 1
            stampFormat(cand, m)
            val sc = penalty(cand, n)
            if (sc < bestScore) { bestScore = sc; best = cand }
        }

        val span = (n + margin * 2) * scale
        val pixels = IntArray(span * span) { Color.WHITE }
        for (r in 0 until n) for (c in 0 until n) if (best[r * n + c] == 1) {
            val y0 = (r + margin) * scale; val x0 = (c + margin) * scale
            for (dy in 0 until scale) for (dx in 0 until scale) pixels[(y0 + dy) * span + (x0 + dx)] = Color.BLACK
        }
        return Bitmap.createBitmap(pixels, span, span, Bitmap.Config.ARGB_8888)
    }
}
