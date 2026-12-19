// SPDX-License-Identifier: AGPL-3.0-only
package app.rapier.sync

import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest
import java.util.TreeMap
import java.util.UUID

class SettingsSyncException(val code: String, message: String) : Exception(message)

sealed class SettingsJson {
    data object Null : SettingsJson()
    data class Bool(val value: Boolean) : SettingsJson()
    data class IntNum(val value: Long) : SettingsJson()
    data class FloatNum(val value: Double) : SettingsJson()
    data class Str(val value: String) : SettingsJson()
    data class Arr(val items: List<SettingsJson>) : SettingsJson()
    data class Obj(val entries: Map<String, SettingsJson>) : SettingsJson()
}

data class SettingsRecord(
    val by: String,
    val n: Long,
    val value: SettingsJson,
)

data class SettingsOver(
    val by: String,
    val n: Long,
)

data class SettingsLedgerEntry(
    val key: String,
    val value: SettingsJson,
    val by: String,
    val n: Long,
    val at: Long,
    val over: SettingsOver,
)

data class SettingsDocument(
    val version: Int = 1,
    val records: Map<String, SettingsRecord> = emptyMap(),
    val blobs: Map<String, SettingsJson.Obj> = emptyMap(),
    val extra: Map<String, SettingsJson> = emptyMap(),
)

object SettingsSync {
    const val FILE_NAME = ".rapier-settings.json"
    const val ASSET_AREA = ".rapier-settings"
    const val INLINE_CAP_BYTES = 2 * 1024 * 1024
    const val MAX_ASSET_BYTES = 16 * 1024 * 1024
    private const val MAX_SAFE_INTEGER = 9007199254740991L
    private const val DAY_MS = 86_400_000L

    val DEVICE_KEYS: Set<String> = setOf("preference/readOnly", "preference/fontSize", "preference/lastMode")
    private val FORBIDDEN_NAMES: Set<String> = setOf("__proto__", "constructor", "prototype")
    private val HASH_HEX = Regex("^[a-f0-9]{64}$")
    private val WRITER_HEX = Regex("^[a-f0-9]{32}$")
    private val STRICT_KNOWN_KEY = Regex(
        "^(?:preference/[A-Za-z][A-Za-z0-9]*|drawing/[A-Za-z][A-Za-z0-9]*|font/f[a-f0-9]{24}|preset/p[a-f0-9]{24}|brush/own/[A-Za-z0-9._-]+|plugin/[a-z][a-z0-9-]{0,31})$"
    )
    private val STRICT_FAMILY_PREFIX = Regex("^(?:credential|font|preset|brush|preference|drawing|plugin)/.*$")
    private val CROSS_PLATFORM_KEY = Regex("^[a-z][a-z0-9-]{0,31}/[A-Za-z0-9][A-Za-z0-9._/-]{0,147}$")

    private val UTF16_KEY_ORDER = Comparator<String> { a, b -> a.compareTo(b) }

    fun travels(key: String): Boolean = !DEVICE_KEYS.contains(key)

    fun isAssetKey(key: String): Boolean =
        key.startsWith("font/") || key.startsWith("brush/") || key.startsWith("preset/")

    fun tick(seen: Long, nowMs: Long): Long {
        val base = if (seen in 1L..MAX_SAFE_INTEGER) seen else 0L
        return maxOf(base + 1L, nowMs)
    }

    fun validKey(key: String): Boolean {
        if (key.length < 3 || key.length > 180 || key.contains("..")) return false
        val parts = key.split('/')
        if (parts.any { it.isEmpty() || FORBIDDEN_NAMES.contains(it) }) return false
        if (STRICT_KNOWN_KEY.matches(key)) return true
        if (STRICT_FAMILY_PREFIX.matches(key)) return false
        return CROSS_PLATFORM_KEY.matches(key)
    }

    fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    fun canonicalJson(value: SettingsJson, depth: Int = 0): String {
        if (depth > 12) throw SettingsSyncException("personal_invalid", "A personal setting exceeds the allowed nesting depth.")
        return when (value) {
            is SettingsJson.Null -> "null"
            is SettingsJson.Bool -> if (value.value) "true" else "false"
            is SettingsJson.IntNum -> value.value.toString()
            is SettingsJson.FloatNum -> ecmaNumberToString(value.value)
            is SettingsJson.Str -> quoteJsonString(value.value)
            is SettingsJson.Arr -> value.items.joinToString(",", prefix = "[", postfix = "]") { canonicalJson(it, depth + 1) }
            is SettingsJson.Obj -> {
                val sorted = TreeMap<String, SettingsJson>(UTF16_KEY_ORDER)
                for ((k, v) in value.entries) {
                    if (FORBIDDEN_NAMES.contains(k)) {
                        throw SettingsSyncException("personal_invalid", "A personal setting contains a forbidden property name.")
                    }
                    sorted[k] = v
                }
                sorted.entries.joinToString(",", prefix = "{", postfix = "}") { (k, v) ->
                    "${quoteJsonString(k)}:${canonicalJson(v, depth + 1)}"
                }
            }
        }
    }

    fun ecmaNumberToString(d: Double): String {
        if (!d.isFinite()) throw SettingsSyncException("personal_invalid", "A personal setting has a non-finite number.")
        if (d == 0.0) return "0"
        val neg = d < 0.0
        val absD = if (neg) -d else d
        val bd = java.math.BigDecimal(java.lang.Double.toString(absD)).stripTrailingZeros()
        val digits = bd.unscaledValue().toString()
        val k = digits.length
        val n = k - bd.scale()
        val body = when {
            n in k..21 -> digits + "0".repeat(n - k)
            n in 1..21 -> digits.substring(0, n) + "." + digits.substring(n)
            n in -5..0 -> "0." + "0".repeat(-n) + digits
            k == 1 -> {
                val exp = n - 1
                digits + "e" + (if (exp >= 0) "+" else "-") + kotlin.math.abs(exp).toString()
            }
            else -> {
                val exp = n - 1
                digits[0] + "." + digits.substring(1) + "e" + (if (exp >= 0) "+" else "-") + kotlin.math.abs(exp).toString()
            }
        }
        return if (neg) "-$body" else body
    }

    fun rawJson(value: SettingsJson, depth: Int = 0): String {
        if (depth > 12) throw SettingsSyncException("personal_invalid", "A personal setting exceeds the allowed nesting depth.")
        return when (value) {
            is SettingsJson.Null -> "null"
            is SettingsJson.Bool -> if (value.value) "true" else "false"
            is SettingsJson.IntNum -> value.value.toString()
            is SettingsJson.FloatNum -> ecmaNumberToString(value.value)
            is SettingsJson.Str -> quoteJsonString(value.value)
            is SettingsJson.Arr -> value.items.joinToString(",", prefix = "[", postfix = "]") { rawJson(it, depth + 1) }
            is SettingsJson.Obj -> {
                val indices = ArrayList<Pair<Long, Map.Entry<String, SettingsJson>>>()
                val strings = ArrayList<Map.Entry<String, SettingsJson>>()
                for (entry in value.entries.entries) {
                    val k = entry.key
                    if (FORBIDDEN_NAMES.contains(k)) {
                        throw SettingsSyncException("personal_invalid", "A personal setting contains a forbidden property name.")
                    }
                    val idx = k.toLongOrNull()
                    if (idx != null && idx in 0L..4294967294L && idx.toString() == k) {
                        indices.add(idx to entry)
                    } else {
                        strings.add(entry)
                    }
                }
                indices.sortBy { it.first }
                val ordered = ArrayList<Map.Entry<String, SettingsJson>>(indices.size + strings.size)
                for ((_, e) in indices) ordered.add(e)
                ordered.addAll(strings)
                ordered.joinToString(",", prefix = "{", postfix = "}") { (k, v) ->
                    "${quoteJsonString(k)}:${rawJson(v, depth + 1)}"
                }
            }
        }
    }

    private fun quoteJsonString(s: String): String {
        val sb = StringBuilder(s.length + 2)
        sb.append('"')
        var i = 0
        while (i < s.length) {
            val c = s[i]
            when {
                c == '"' -> sb.append("\\\"")
                c == '\\' -> sb.append("\\\\")
                c == '\b' -> sb.append("\\b")
                c == '\u000c' -> sb.append("\\f")
                c == '\n' -> sb.append("\\n")
                c == '\r' -> sb.append("\\r")
                c == '\t' -> sb.append("\\t")
                c.code < 0x20 -> sb.append("\\u%04x".format(c.code))
                c.isHighSurrogate() -> {
                    if (i + 1 < s.length && s[i + 1].isLowSurrogate()) {
                        sb.append(c)
                        sb.append(s[i + 1])
                        i++
                    } else {
                        sb.append("\\u%04x".format(c.code))
                    }
                }
                c.isLowSurrogate() -> sb.append("\\u%04x".format(c.code))
                else -> sb.append(c)
            }
            i++
        }
        sb.append('"')
        return sb.toString()
    }

    fun parseJson(bytes: ByteArray, errorCode: String = "unreadable"): SettingsJson {
        val text = try {
            val decoder = Charsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
            decoder.decode(ByteBuffer.wrap(bytes)).toString()
        } catch (_: Exception) {
            throw SettingsSyncException(errorCode, "Personal settings are not valid UTF-8 JSON.")
        }
        return parseJsonText(text, errorCode)
    }

    fun parseJsonText(text: String, errorCode: String = "unreadable"): SettingsJson {
        val parser = JsonReader(text, errorCode)
        val result = parser.readValue(0)
        parser.skipWhitespace()
        if (!parser.eof()) throw SettingsSyncException(errorCode, "Trailing characters after JSON value.")
        return result
    }

    private class JsonReader(private val s: String, private val errorCode: String) {
        private var pos = 0

        fun eof(): Boolean = pos >= s.length

        fun skipWhitespace() {
            while (pos < s.length) {
                when (s[pos]) {
                    ' ', '\t', '\r', '\n' -> pos++
                    else -> return
                }
            }
        }

        private fun fail(msg: String): Nothing = throw SettingsSyncException(errorCode, msg)

        fun readValue(depth: Int): SettingsJson {
            if (depth > 16) fail("JSON nesting too deep.")
            skipWhitespace()
            if (pos >= s.length) fail("Unexpected end of JSON.")
            return when (s[pos]) {
                '{' -> readObject(depth + 1)
                '[' -> readArray(depth + 1)
                '"' -> SettingsJson.Str(readString())
                't' -> {
                    expectLiteral("true")
                    SettingsJson.Bool(true)
                }
                'f' -> {
                    expectLiteral("false")
                    SettingsJson.Bool(false)
                }
                'n' -> {
                    expectLiteral("null")
                    SettingsJson.Null
                }
                '-', in '0'..'9' -> readNumber()
                else -> fail("Unexpected token in JSON.")
            }
        }

        private fun expectLiteral(lit: String) {
            if (!s.regionMatches(pos, lit, 0, lit.length)) fail("Invalid literal in JSON.")
            pos += lit.length
        }

        private fun readString(): String {
            if (s[pos] != '"') fail("Expected string.")
            pos++
            val sb = StringBuilder()
            while (pos < s.length) {
                val c = s[pos++]
                if (c == '"') return sb.toString()
                if (c.code < 0x20) fail("Unescaped control character in JSON string.")
                if (c == '\\') {
                    if (pos >= s.length) fail("Unterminated escape in JSON string.")
                    when (val esc = s[pos++]) {
                        '"' -> sb.append('"')
                        '\\' -> sb.append('\\')
                        '/' -> sb.append('/')
                        'b' -> sb.append('\b')
                        'f' -> sb.append('\u000c')
                        'n' -> sb.append('\n')
                        'r' -> sb.append('\r')
                        't' -> sb.append('\t')
                        'u' -> {
                            if (pos + 4 > s.length) fail("Incomplete unicode escape.")
                            val hex = s.substring(pos, pos + 4)
                            val code = hex.toIntOrNull(16) ?: fail("Invalid unicode escape.")
                            pos += 4
                            sb.append(code.toChar())
                        }
                        else -> fail("Invalid escape character.")
                    }
                } else {
                    sb.append(c)
                }
            }
            fail("Unterminated JSON string.")
        }

        private fun readNumber(): SettingsJson {
            val start = pos
            if (s[pos] == '-') pos++
            if (pos >= s.length) fail("Invalid number.")
            if (s[pos] == '0') {
                pos++
            } else if (s[pos] in '1'..'9') {
                while (pos < s.length && s[pos] in '0'..'9') pos++
            } else {
                fail("Invalid number.")
            }
            var isFloat = false
            if (pos < s.length && s[pos] == '.') {
                isFloat = true
                pos++
                if (pos >= s.length || s[pos] !in '0'..'9') fail("Invalid fraction.")
                while (pos < s.length && s[pos] in '0'..'9') pos++
            }
            if (pos < s.length && (s[pos] == 'e' || s[pos] == 'E')) {
                isFloat = true
                pos++
                if (pos < s.length && (s[pos] == '+' || s[pos] == '-')) pos++
                if (pos >= s.length || s[pos] !in '0'..'9') fail("Invalid exponent.")
                while (pos < s.length && s[pos] in '0'..'9') pos++
            }
            val raw = s.substring(start, pos)
            if (!isFloat) {
                val asLong = raw.toLongOrNull()
                if (asLong != null && asLong in -MAX_SAFE_INTEGER..MAX_SAFE_INTEGER) {
                    return SettingsJson.IntNum(if (asLong == 0L) 0L else asLong)
                }
            }
            val asDouble = raw.toDoubleOrNull() ?: fail("Invalid number.")
            if (!asDouble.isFinite()) fail("Non-finite number.")
            if (asDouble == asDouble.toLong().toDouble() && asDouble >= -MAX_SAFE_INTEGER.toDouble() && asDouble <= MAX_SAFE_INTEGER.toDouble()) {
                return SettingsJson.IntNum(asDouble.toLong())
            }
            return SettingsJson.FloatNum(asDouble)
        }

        private fun readArray(depth: Int): SettingsJson.Arr {
            pos++
            skipWhitespace()
            val list = mutableListOf<SettingsJson>()
            if (pos < s.length && s[pos] == ']') {
                pos++
                return SettingsJson.Arr(list)
            }
            while (true) {
                list.add(readValue(depth))
                skipWhitespace()
                if (pos >= s.length) fail("Unterminated array.")
                when (s[pos++]) {
                    ',' -> continue
                    ']' -> return SettingsJson.Arr(list)
                    else -> fail("Expected ',' or ']' in array.")
                }
            }
        }

        private fun readObject(depth: Int): SettingsJson.Obj {
            pos++
            skipWhitespace()
            val map = LinkedHashMap<String, SettingsJson>()
            if (pos < s.length && s[pos] == '}') {
                pos++
                return SettingsJson.Obj(map)
            }
            while (true) {
                skipWhitespace()
                if (pos >= s.length || s[pos] != '"') fail("Expected object key.")
                val key = readString()
                if (FORBIDDEN_NAMES.contains(key)) fail("Forbidden object key.")
                skipWhitespace()
                if (pos >= s.length || s[pos++] != ':') fail("Expected ':' after key.")
                map[key] = readValue(depth)
                skipWhitespace()
                if (pos >= s.length) fail("Unterminated object.")
                when (s[pos++]) {
                    ',' -> continue
                    '}' -> return SettingsJson.Obj(map)
                    else -> fail("Expected ',' or '}' in object.")
                }
            }
        }
    }

    fun admit(input: Map<String, SettingsRecord>): Map<String, SettingsRecord> {
        if (input.size > 1024) throw SettingsSyncException("personal_invalid", "Personal settings are not a readable collection.")
        val out = TreeMap<String, SettingsRecord>(UTF16_KEY_ORDER)
        for ((key, row) in input) {
            if (DEVICE_KEYS.contains(key)) continue
            if (!validKey(key) || !WRITER_HEX.matches(row.by) || row.n < 1L || row.n > MAX_SAFE_INTEGER) {
                throw SettingsSyncException("personal_invalid", "A personal setting has an invalid revision.")
            }
            val cleanValue: SettingsJson = when {
                isAssetKey(key) -> {
                    if (row.value is SettingsJson.Null) {
                        SettingsJson.Null
                    } else {
                        val obj = row.value as? SettingsJson.Obj
                            ?: throw SettingsSyncException("personal_invalid", "A personal asset has no verified address.")
                        val content = (obj.entries["content"] as? SettingsJson.Str)?.value
                        if (obj.entries.keys != setOf("content") || content == null || !HASH_HEX.matches(content)) {
                            throw SettingsSyncException("personal_invalid", "A personal asset has no verified address.")
                        }
                        SettingsJson.Obj(mapOf("content" to SettingsJson.Str(content)))
                    }
                }
                key.startsWith("plugin/") -> {
                    if (row.value !is SettingsJson.Null && row.value !is SettingsJson.Bool) {
                        throw SettingsSyncException("personal_invalid", "A plug-in setting must be a boolean wish or null.")
                    }
                    row.value
                }
                STRICT_KNOWN_KEY.matches(key) -> {
                    when (val v = row.value) {
                        is SettingsJson.Null, is SettingsJson.Bool, is SettingsJson.IntNum -> v
                        is SettingsJson.FloatNum -> {
                            if (!v.value.isFinite()) throw SettingsSyncException("personal_invalid", "A personal setting has an invalid value.")
                            v
                        }
                        is SettingsJson.Str -> {
                            if (v.value.length > 65536) throw SettingsSyncException("personal_invalid", "A personal setting has an invalid value.")
                            v
                        }
                        else -> throw SettingsSyncException("personal_invalid", "A personal setting has an invalid value.")
                    }
                }
                else -> {
                    val encoded = canonicalJson(row.value)
                    if (encoded.toByteArray(Charsets.UTF_8).size > 262_144) {
                        throw SettingsSyncException("personal_invalid", "A personal setting exceeds the allowed value size.")
                    }
                    parseJsonText(encoded, "personal_invalid")
                }
            }
            out[key] = SettingsRecord(by = row.by, n = row.n, value = cleanValue)
        }
        return out
    }

    fun merge(a: Map<String, SettingsRecord>, b: Map<String, SettingsRecord>): Map<String, SettingsRecord> {
        val left = admit(a)
        val right = admit(b)
        val keys = TreeMap<String, Boolean>(UTF16_KEY_ORDER)
        for (k in left.keys) keys[k] = true
        for (k in right.keys) keys[k] = true
        val out = TreeMap<String, SettingsRecord>(UTF16_KEY_ORDER)
        for (k in keys.keys) {
            val l = left[k]
            val r = right[k]
            out[k] = when {
                l == null -> r!!
                r == null -> l
                r.n > l.n || (r.n == l.n && r.by > l.by) -> r
                else -> l
            }
        }
        return out
    }

    fun referencedBlobs(
        records: Map<String, SettingsRecord>,
        ledger: List<SettingsLedgerEntry> = emptyList(),
    ): Set<String> {
        val needed = linkedSetOf<String>()
        for ((key, row) in records) {
            if (isAssetKey(key)) {
                val content = ((row.value as? SettingsJson.Obj)?.entries?.get("content") as? SettingsJson.Str)?.value
                if (content != null) needed.add(content)
            }
        }
        for (entry in ledger) {
            if (isAssetKey(entry.key)) {
                val content = ((entry.value as? SettingsJson.Obj)?.entries?.get("content") as? SettingsJson.Str)?.value
                if (content != null) needed.add(content)
            }
        }
        return needed
    }

    fun verifyBlobDigest(content: String, body: SettingsJson.Obj): Boolean {
        if (!HASH_HEX.matches(content)) return false
        val bytes = canonicalJson(body).toByteArray(Charsets.UTF_8)
        if (bytes.size > MAX_ASSET_BYTES) return false
        if (sha256Hex(bytes) == content) return true
        val raw = rawJson(body).toByteArray(Charsets.UTF_8)
        return raw.size <= MAX_ASSET_BYTES && sha256Hex(raw) == content
    }

    fun decodeAssetBlob(content: String, bytes: ByteArray): SettingsJson.Obj {
        if (!HASH_HEX.matches(content) || bytes.size > MAX_ASSET_BYTES || sha256Hex(bytes) != content) {
            throw SettingsSyncException("unreadable", "Personal settings asset is unreadable.")
        }
        val parsed = parseJson(bytes, "unreadable") as? SettingsJson.Obj
            ?: throw SettingsSyncException("unreadable", "Personal settings asset must be an object.")
        if (!verifyBlobDigest(content, parsed)) {
            throw SettingsSyncException("unreadable", "Personal settings asset digest mismatch.")
        }
        return parsed
    }

    data class EncodedSettings(val manifest: ByteArray, val assets: Map<String, ByteArray>)

    fun encodeWithAssets(doc: SettingsDocument, inlineCap: Int = INLINE_CAP_BYTES): EncodedSettings {
        val cleanRecords = admit(doc.records)
        val blobsObj = TreeMap<String, SettingsJson>(UTF16_KEY_ORDER)
        val rawAssets = LinkedHashMap<String, ByteArray>()
        for (content in referencedBlobs(cleanRecords)) {
            val body = doc.blobs[content]
                ?: throw SettingsSyncException("personal_invalid", "Personal settings have an incomplete asset.")
            if (!verifyBlobDigest(content, body)) {
                throw SettingsSyncException("personal_invalid", "Personal settings have an incomplete asset.")
            }
            blobsObj[content] = body
            val canonicalBytes = canonicalJson(body).toByteArray(Charsets.UTF_8)
            rawAssets[content] = if (sha256Hex(canonicalBytes) == content) canonicalBytes else rawJson(body).toByteArray(Charsets.UTF_8)
        }
        val recordsObj = TreeMap<String, SettingsJson>(UTF16_KEY_ORDER)
        for ((key, row) in cleanRecords) {
            val rowMap = TreeMap<String, SettingsJson>(UTF16_KEY_ORDER)
            rowMap["by"] = SettingsJson.Str(row.by)
            rowMap["n"] = SettingsJson.IntNum(row.n)
            rowMap["value"] = row.value
            recordsObj[key] = SettingsJson.Obj(rowMap)
        }
        fun buildManifest(): ByteArray {
            val root = TreeMap<String, SettingsJson>(UTF16_KEY_ORDER)
            for ((k, v) in doc.extra) {
                if (k !in setOf("version", "records", "blobs", "ledger") && !FORBIDDEN_NAMES.contains(k)) {
                    root[k] = v
                }
            }
            root["blobs"] = SettingsJson.Obj(blobsObj)
            root["records"] = SettingsJson.Obj(recordsObj)
            root["version"] = SettingsJson.IntNum(1L)
            return canonicalJson(SettingsJson.Obj(root)).toByteArray(Charsets.UTF_8)
        }
        var manifest = buildManifest()
        val offloaded = LinkedHashMap<String, ByteArray>()
        if (inlineCap >= 0 && manifest.size > inlineCap) {
            val order = rawAssets.entries.sortedWith(
                compareByDescending<Map.Entry<String, ByteArray>> { it.value.size }.thenBy { it.key }
            )
            for ((content, raw) in order) {
                if (manifest.size <= inlineCap) break
                blobsObj.remove(content)
                offloaded[content] = raw
                manifest = buildManifest()
            }
        }
        return EncodedSettings(manifest, offloaded)
    }

    fun encode(doc: SettingsDocument): ByteArray = encodeWithAssets(doc, inlineCap = Int.MAX_VALUE).manifest

    fun decode(bytes: ByteArray): SettingsDocument = decode(bytes, emptyMap())

    fun decode(bytes: ByteArray, externalBlobs: Map<String, ByteArray>): SettingsDocument {
        val parsed = parseJson(bytes, "unreadable") as? SettingsJson.Obj
            ?: throw SettingsSyncException("unreadable", "Personal settings root must be an object.")
        val versionNum = (parsed.entries["version"] as? SettingsJson.IntNum)?.value
            ?: throw SettingsSyncException("unreadable", "Personal settings version is invalid.")
        if (versionNum > 1L) {
            throw SettingsSyncException("newer", "This settings file was written by a newer Rapier.")
        }
        if (versionNum != 1L) {
            throw SettingsSyncException("unreadable", "Personal settings do not match version 1.")
        }
        val rawRecordsObj = parsed.entries["records"] as? SettingsJson.Obj
            ?: throw SettingsSyncException("unreadable", "Personal settings records must be an object.")
        val rawBlobsVal = parsed.entries["blobs"]
        val rawBlobsObj = when (rawBlobsVal) {
            null -> SettingsJson.Obj(emptyMap())
            is SettingsJson.Obj -> rawBlobsVal
            else -> throw SettingsSyncException("unreadable", "Personal settings blobs must be an object.")
        }
        val parsedRecords = parseRecordsMap(rawRecordsObj, "unreadable")
        val cleanRecords = try {
            admit(parsedRecords)
        } catch (e: SettingsSyncException) {
            throw SettingsSyncException("unreadable", e.message ?: "Invalid personal setting.")
        }
        val cleanBlobs = TreeMap<String, SettingsJson.Obj>(UTF16_KEY_ORDER)
        for (content in referencedBlobs(cleanRecords)) {
            val inlineVal = rawBlobsObj.entries[content]
            val body = if (inlineVal != null) {
                val obj = inlineVal as? SettingsJson.Obj
                    ?: throw SettingsSyncException("unreadable", "Personal settings have an incomplete asset.")
                if (!verifyBlobDigest(content, obj)) {
                    throw SettingsSyncException("unreadable", "Personal settings have an incomplete asset.")
                }
                obj
            } else {
                val ext = externalBlobs[content]
                    ?: throw SettingsSyncException("unreadable", "Personal settings have an incomplete asset.")
                decodeAssetBlob(content, ext)
            }
            cleanBlobs[content] = body
        }
        val extra = TreeMap<String, SettingsJson>(UTF16_KEY_ORDER)
        for ((k, v) in parsed.entries) {
            if (k in setOf("version", "records", "blobs", "ledger")) continue
            if (FORBIDDEN_NAMES.contains(k)) throw SettingsSyncException("unreadable", "Forbidden property.")
            extra[k] = v
        }
        return SettingsDocument(version = 1, records = cleanRecords, blobs = cleanBlobs, extra = extra)
    }

    fun parseRecordsMap(obj: SettingsJson.Obj, errorCode: String = "personal_invalid"): Map<String, SettingsRecord> {
        val out = TreeMap<String, SettingsRecord>(UTF16_KEY_ORDER)
        for ((key, value) in obj.entries) {
            if (DEVICE_KEYS.contains(key)) continue
            val rowObj = value as? SettingsJson.Obj
                ?: throw SettingsSyncException(errorCode, "Record must be an object.")
            if (rowObj.entries.keys.sorted() != listOf("by", "n", "value")) {
                throw SettingsSyncException(errorCode, "Record fields must be by, n, value.")
            }
            val by = (rowObj.entries["by"] as? SettingsJson.Str)?.value
                ?: throw SettingsSyncException(errorCode, "Record by must be a string.")
            val n = (rowObj.entries["n"] as? SettingsJson.IntNum)?.value
                ?: throw SettingsSyncException(errorCode, "Record n must be a safe integer.")
            val v = rowObj.entries["value"]
                ?: throw SettingsSyncException(errorCode, "Record value missing.")
            out[key] = SettingsRecord(by = by, n = n, value = v)
        }
        return out
    }

    internal fun pruneLedger(entries: List<SettingsLedgerEntry>, nowMs: Long): List<SettingsLedgerEntry> {
        val cutoff90 = nowMs - 90L * DAY_MS
        val cutoff7 = nowMs - 7L * DAY_MS
        val valid = entries.filter { row ->
            validKey(row.key) && travels(row.key) &&
                WRITER_HEX.matches(row.by) && row.n in 1L..MAX_SAFE_INTEGER &&
                WRITER_HEX.matches(row.over.by) && row.over.n in 1L..MAX_SAFE_INTEGER
        }.sortedWith(compareByDescending<SettingsLedgerEntry> { it.at }.thenByDescending { it.n })
        val seenExact = HashSet<String>()
        val seenDay = HashSet<String>()
        val kept = mutableListOf<SettingsLedgerEntry>()
        for (row in valid) {
            if (row.at < cutoff90) continue
            val exactId = "${row.key}\u0000${row.by}\u0000${row.n}"
            if (!seenExact.add(exactId)) continue
            if (row.at < cutoff7) {
                val dayKey = "${row.key}\u0000${Math.floorDiv(row.at, DAY_MS)}"
                if (!seenDay.add(dayKey)) continue
            }
            kept.add(row)
        }
        return kept
    }
}

class SettingsOwner(
    val writer: String = UUID.randomUUID().toString().replace("-", ""),
    initialRecords: Map<String, SettingsRecord> = emptyMap(),
    initialBlobs: Map<String, SettingsJson.Obj> = emptyMap(),
    initialLedger: List<SettingsLedgerEntry> = emptyList(),
    initialDeclinedPlugins: Set<String> = emptySet(),
    private val now: () -> Long = { System.currentTimeMillis() },
    private val validateAsset: (String, SettingsJson.Obj) -> Unit = { _, _ -> },
    private val onApply: (SettingsDocument) -> Unit = {},
) {
    private var records: Map<String, SettingsRecord>
    private val blobs = TreeMap<String, SettingsJson.Obj>(Comparator { a, b -> a.compareTo(b) })
    private var ledgerEntries: List<SettingsLedgerEntry>
    private val declinedPlugins = LinkedHashSet<String>()
    private var extraFields: Map<String, SettingsJson> = emptyMap()

    init {
        if (!Regex("^[a-f0-9]{32}$").matches(writer)) {
            throw SettingsSyncException("personal_invalid", "Personal settings have no local writer.")
        }
        records = SettingsSync.admit(initialRecords)
        blobs.putAll(initialBlobs)
        ledgerEntries = SettingsSync.pruneLedger(initialLedger, now())
        declinedPlugins.addAll(initialDeclinedPlugins)
        pruneUnreferencedBlobs()
    }

    private fun clock(map: Map<String, SettingsRecord> = records): Long =
        map.values.maxOfOrNull { it.n } ?: 0L

    private fun sameValue(a: SettingsJson, b: SettingsJson): Boolean =
        SettingsSync.canonicalJson(a) == SettingsSync.canonicalJson(b)

    private fun pruneUnreferencedBlobs() {
        val needed = SettingsSync.referencedBlobs(records, ledgerEntries)
        blobs.keys.retainAll(needed)
    }

    @Synchronized
    fun set(key: String, value: SettingsJson) {
        if (!SettingsSync.travels(key)) return
        val existing = records[key]
        if (existing != null && sameValue(existing.value, value)) return
        if (key.startsWith("plugin/") && value == SettingsJson.Bool(true)) {
            declinedPlugins.remove(key.removePrefix("plugin/"))
        }
        val mutable = TreeMap(records)
        mutable[key] = SettingsRecord(by = writer, n = SettingsSync.tick(clock(), now()), value = value)
        records = SettingsSync.admit(mutable)
        pruneUnreferencedBlobs()
    }

    @Synchronized
    fun putAsset(key: String, body: SettingsJson.Obj): String {
        if (!SettingsSync.isAssetKey(key)) {
            throw SettingsSyncException("personal_invalid", "Only a font, brush or starter is stored as an asset.")
        }
        validateAsset(key, body)
        val canonicalBody = SettingsSync.parseJsonText(SettingsSync.canonicalJson(body), "personal_invalid") as SettingsJson.Obj
        val content = SettingsSync.sha256Hex(SettingsSync.canonicalJson(canonicalBody).toByteArray(Charsets.UTF_8))
        blobs[content] = canonicalBody
        val currentContent = ((records[key]?.value as? SettingsJson.Obj)?.entries?.get("content") as? SettingsJson.Str)?.value
        if (currentContent != content) {
            val mutable = TreeMap(records)
            mutable[key] = SettingsRecord(
                by = writer,
                n = SettingsSync.tick(clock(), now()),
                value = SettingsJson.Obj(mapOf("content" to SettingsJson.Str(content))),
            )
            records = SettingsSync.admit(mutable)
        }
        pruneUnreferencedBlobs()
        return content
    }

    @Synchronized
    fun removeAsset(key: String) {
        if (!SettingsSync.isAssetKey(key)) {
            throw SettingsSyncException("personal_invalid", "Only a font, brush or starter is removed.")
        }
        val row = records[key] ?: return
        if (row.value is SettingsJson.Null) return
        val mutable = TreeMap(records)
        mutable[key] = SettingsRecord(by = writer, n = SettingsSync.tick(clock(), now()), value = SettingsJson.Null)
        records = SettingsSync.admit(mutable)
        pruneUnreferencedBlobs()
    }

    @Synchronized
    fun declinePlugin(pluginId: String) {
        declinedPlugins.add(pluginId)
    }

    @Synchronized
    fun declinedPlugins(): Set<String> = declinedPlugins.toSet()

    @Synchronized
    fun isPluginWished(pluginId: String): Boolean {
        if (declinedPlugins.contains(pluginId)) return false
        return records["plugin/$pluginId"]?.value == SettingsJson.Bool(true)
    }

    @Synchronized
    fun commit(remote: SettingsDocument, baseline: SettingsDocument? = null): SettingsDocument {
        val remoteRecords = SettingsSync.admit(remote.records)
        val verifiedBlobs = TreeMap<String, SettingsJson.Obj>(Comparator { a, b -> a.compareTo(b) })
        for (content in SettingsSync.referencedBlobs(remoteRecords)) {
            val body = remote.blobs[content]
                ?: throw SettingsSyncException("personal_invalid", "Personal settings have an incomplete asset.")
            if (!SettingsSync.verifyBlobDigest(content, body)) {
                throw SettingsSyncException("personal_invalid", "Personal settings have an incomplete asset.")
            }
            for ((k, row) in remoteRecords) {
                val c = ((row.value as? SettingsJson.Obj)?.entries?.get("content") as? SettingsJson.Str)?.value
                if (SettingsSync.isAssetKey(k) && c == content) validateAsset(k, body)
            }
            verifiedBlobs[content] = body
        }
        val baselineRecords = baseline?.let { SettingsSync.admit(it.records) }
        val working = TreeMap<String, SettingsRecord>(Comparator { a, b -> a.compareTo(b) })
        working.putAll(records)
        val highWater = maxOf(clock(working), clock(remoteRecords))
        if (baselineRecords != null) {
            for ((key, row) in working.entries.toList()) {
                val baseRow = baselineRecords[key]
                val editedDuringDownload = baseRow == null ||
                    baseRow.by != row.by || baseRow.n != row.n || !sameValue(baseRow.value, row.value)
                val incoming = remoteRecords[key]
                if (editedDuringDownload && row.by == writer && incoming != null && row.n <= incoming.n) {
                    working[key] = row.copy(n = maxOf(SettingsSync.tick(highWater, now()), incoming.n + 1L))
                }
            }
        }
        val merged = SettingsSync.merge(working, remoteRecords)
        val nowMs = now()
        val additions = mutableListOf<SettingsLedgerEntry>()
        for ((key, prior) in working) {
            val win = merged[key] ?: continue
            if (prior.by == writer && (win.by != prior.by || win.n != prior.n) && !sameValue(win.value, prior.value)) {
                additions.add(
                    SettingsLedgerEntry(
                        key = key,
                        value = prior.value,
                        by = prior.by,
                        n = prior.n,
                        at = nowMs,
                        over = SettingsOver(by = win.by, n = win.n),
                    )
                )
            }
        }
        val changed = records != merged || additions.isNotEmpty()
        blobs.putAll(verifiedBlobs)
        records = merged
        if (remote.extra.isNotEmpty()) {
            val mergedExtra = TreeMap<String, SettingsJson>(Comparator { a, b -> a.compareTo(b) })
            mergedExtra.putAll(remote.extra)
            mergedExtra.putAll(extraFields)
            extraFields = mergedExtra
        }
        ledgerEntries = SettingsSync.pruneLedger(additions + ledgerEntries, nowMs)
        pruneUnreferencedBlobs()
        val snap = snapshot()
        if (changed) onApply(snap)
        return snap
    }

    @Synchronized
    fun ledger(): List<SettingsLedgerEntry> = ledgerEntries.toList()

    @Synchronized
    fun restore(kept: SettingsLedgerEntry): SettingsDocument {
        if (!SettingsSync.validKey(kept.key) || !SettingsSync.travels(kept.key)) {
            throw SettingsSyncException("personal_invalid", "Cannot restore an invalid personal choice.")
        }
        if (SettingsSync.isAssetKey(kept.key) && kept.value !is SettingsJson.Null) {
            val content = ((kept.value as? SettingsJson.Obj)?.entries?.get("content") as? SettingsJson.Str)?.value
            if (content == null || !blobs.containsKey(content)) {
                throw SettingsSyncException("personal_invalid", "Personal settings have an incomplete asset.")
            }
        }
        val mutable = TreeMap(records)
        mutable[kept.key] = SettingsRecord(by = writer, n = SettingsSync.tick(clock(), now()), value = kept.value)
        records = SettingsSync.admit(mutable)
        ledgerEntries = ledgerEntries.filter { it.key != kept.key }
        pruneUnreferencedBlobs()
        val snap = snapshot()
        onApply(snap)
        return snap
    }

    @Synchronized
    fun values(prefix: String): Map<String, SettingsJson> {
        val out = LinkedHashMap<String, SettingsJson>()
        for ((key, row) in records) {
            if (key.startsWith(prefix) && row.value !is SettingsJson.Null) {
                val shortKey = key.removePrefix(prefix)
                if (SettingsSync.isAssetKey(key)) {
                    val content = ((row.value as? SettingsJson.Obj)?.entries?.get("content") as? SettingsJson.Str)?.value
                    val body = content?.let { blobs[it] }
                    if (body != null) out[shortKey] = body
                } else {
                    out[shortKey] = row.value
                }
            }
        }
        return out
    }

    @Synchronized
    fun snapshot(): SettingsDocument {
        val snapBlobs = TreeMap<String, SettingsJson.Obj>(Comparator { a, b -> a.compareTo(b) })
        for (content in SettingsSync.referencedBlobs(records)) {
            blobs[content]?.let { snapBlobs[content] = it }
        }
        return SettingsDocument(version = 1, records = TreeMap(records), blobs = snapBlobs, extra = TreeMap(extraFields))
    }

    @Synchronized
    fun encode(): ByteArray = SettingsSync.encode(snapshot())
}
