package app.rapier.sync

import java.io.ByteArrayOutputStream
import java.io.File
import java.net.URI
import java.net.URLEncoder
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject

class ICloudRegistration(
    val containerId: String,
    val apiToken: String,
    val environment: String,
    val redirect: URI,
) {
    init {
        if (!CONTAINER.matches(containerId) || !API_TOKEN.matches(apiToken) || apiToken.startsWith("PENDING", ignoreCase = true) ||
            environment !in setOf("production", "development") || redirect.scheme != "https" ||
            redirect.host.isNullOrEmpty() || redirect.port != -1 || redirect.rawPath.isNullOrEmpty() ||
            !redirect.rawPath.startsWith("/") || redirect.rawQuery != null || redirect.rawFragment != null ||
            redirect.rawUserInfo != null) {
            throw Refusal("NOT_CONFIGURED", "Use the exact public iCloud registration and its verified callback.")
        }
    }
    companion object {
        internal val CONTAINER = Regex("iCloud\\.[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+")
        internal val API_TOKEN = Regex("[A-Za-z0-9._-]{8,512}")
    }
}

object NativeICloud {
    const val SERVICE = "icloud"
    const val API_ORIGIN = "https://api.apple-cloudkit.com"
    const val ALLOWED_ORIGIN = "https://rapier.website"
    internal val ORIGIN_HEADER = "Origin" to ALLOWED_ORIGIN
    const val START_PAGE = "https://rapier.website/sync/icloud-start"
    const val DEFAULT_ZONE = "RapierNotes"
    const val RECORD_TYPE = "RapierFile"
    internal val WEB_TOKEN = Regex("[^\\x00-\\x20\\x7f]{8,4096}")
    private val USER_RECORD = Regex("_[A-Za-z0-9_=-]{1,254}")

    val registration: ICloudRegistration? by lazy {
        if (BuildConfig.ICLOUD_API_TOKEN.isEmpty() || BuildConfig.ICLOUD_REDIRECT.isEmpty()) null
        else try {
            ICloudRegistration(
                BuildConfig.ICLOUD_CONTAINER_ID,
                BuildConfig.ICLOUD_API_TOKEN,
                BuildConfig.ICLOUD_ENVIRONMENT,
                URI(BuildConfig.ICLOUD_REDIRECT),
            )
        } catch (_: Exception) { null }
    }

    private fun slotOf(base: File, slot: ((String) -> CredentialSlot)?, name: String, durability: FileDurability): CredentialSlot =
        slot?.invoke(name) ?: SecretBox(File(base, "providers"), durability).slot(name)

    private fun routeSlot(base: File, slot: ((String) -> CredentialSlot)?, durability: FileDurability) =
        slotOf(base, slot, "icloud-pending-route", durability)
    private fun folderSlot(base: File, custody: String, slot: ((String) -> CredentialSlot)?, durability: FileDurability) =
        slotOf(base, slot, "icloud-plain-folder-$custody", durability)
    private fun sessionSlot(base: File, custody: String, slot: ((String) -> CredentialSlot)?, durability: FileDurability) =
        slotOf(base, slot, "icloud-session-$custody", durability)

    internal fun isAppleSignInUrl(value: String): Boolean {
        val uri = try { URI(value) } catch (_: Exception) { return false }
        if (uri.scheme != "https" || uri.port != -1 || uri.rawUserInfo != null || uri.rawFragment != null) return false
        val host = uri.host?.lowercase() ?: return false
        return host == "idmsa.apple.com" || host.endsWith(".apple.com") || host == "icloud.com" || host.endsWith(".icloud.com")
    }

    internal fun isICloudContentHost(host: String?): Boolean =
        host != null && Regex("[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.icloud-content\\.com", RegexOption.IGNORE_CASE).matches(host)

    internal fun encodeComponent(value: String): String = URLEncoder.encode(value, "UTF-8").replace("+", "%20")

    internal fun decodePercent(raw: String): String {
        if ('%' !in raw) return raw
        val out = ByteArrayOutputStream(raw.length)
        var i = 0
        while (i < raw.length) {
            val c = raw[i]
            if (c == '%') {
                if (i + 2 >= raw.length) throw Refusal("OAUTH_RESPONSE", "The iCloud sign-in token is invalid.")
                val hi = Character.digit(raw[i + 1], 16)
                val lo = Character.digit(raw[i + 2], 16)
                if (hi < 0 || lo < 0) throw Refusal("OAUTH_RESPONSE", "The iCloud sign-in token is invalid.")
                out.write((hi shl 4) or lo)
                i += 3
            } else {
                val bytes = c.toString().toByteArray(Charsets.UTF_8)
                out.write(bytes, 0, bytes.size)
                i++
            }
        }
        val bytes = out.toByteArray()
        val decoded = String(bytes, Charsets.UTF_8)
        if ('\uFFFD' in decoded && '\uFFFD' !in raw) throw Refusal("OAUTH_RESPONSE", "The iCloud sign-in token is invalid.")
        return decoded
    }

    internal fun databaseUrl(
        containerId: String,
        environment: String,
        database: String,
        subpath: String,
        apiToken: String,
        webAuthToken: String? = null,
    ): String {
        val q = mutableListOf("ckAPIToken=" + encodeComponent(apiToken))
        if (webAuthToken != null) {
            if (!WEB_TOKEN.matches(webAuthToken)) throw Refusal("AUTH", "Sign in to iCloud again in Rapier Sync.")
            q += "ckWebAuthToken=" + encodeComponent(webAuthToken)
        }
        return "$API_ORIGIN/database/1/${encodeComponent(containerId)}/$environment/$database/$subpath?" + q.joinToString("&")
    }

    fun beginPlain(
        base: File,
        folder: String,
        reg: ICloudRegistration,
        consent: Boolean,
        slot: ((String) -> CredentialSlot)? = null,
        exchange: () -> Exchange = { SocketExchange() },
        durability: FileDurability = androidFileDurability,
    ): Pair<String, URI> {
        plainFolder(folder)
        if (!consent) throw Refusal("CONSENT", "Confirm this folder before choosing it.")
        val custody = Durable.random()
        val http = PlainHttp(exchange(), "iCloud")
        val url = databaseUrl(reg.containerId, reg.environment, "public", "users/caller", reg.apiToken)
        val answer = http.send("GET", url, listOf("Accept" to "application/json", ORIGIN_HEADER), null, 32768)
        if (answer.status != 421) throw Refusal("OAUTH_PROVIDER", "iCloud did not start sign-in. Try again.")
        val body = answer.json()
        val redirectUrl = body.optString("redirectURL")
        if (body.optString("serverErrorCode") != "AUTHENTICATION_REQUIRED" || !isAppleSignInUrl(redirectUrl)) {
            throw Refusal("OAUTH_RESPONSE", "iCloud returned an invalid sign-in redirect address.")
        }
        folderSlot(base, custody, slot, durability).write(folder.toByteArray(Charsets.UTF_8))
        routeSlot(base, slot, durability).write(
            JSONObject()
                .put("custody", custody)
                .put("containerId", reg.containerId)
                .put("environment", reg.environment)
                .put("redirect", reg.redirect.toString())
                .toString()
                .toByteArray(Charsets.UTF_8),
        )
        return custody to startPage(redirectUrl)
    }

    internal fun startPage(appleSignIn: String): URI {
        if (!isAppleSignInUrl(appleSignIn)) throw Refusal("OAUTH_RESPONSE", "iCloud returned an invalid sign-in redirect address.")
        return URI(START_PAGE + "#to=" + encodeComponent(appleSignIn))
    }

    internal fun readCallbackTokens(callback: URI, expectedRedirect: URI): List<String> {
        if (callback.scheme != expectedRedirect.scheme || callback.rawAuthority != expectedRedirect.rawAuthority ||
            callback.rawPath != expectedRedirect.rawPath) {
            throw Refusal("OAUTH_STATE", "Use the registered iCloud sign-in callback.")
        }
        val combined = listOfNotNull(callback.rawQuery, callback.rawFragment).joinToString("&")
        if (combined.isEmpty()) throw Refusal("OAUTH_STATE", "The iCloud sign-in token was not returned.")
        val found = linkedMapOf<String, String>()
        for (part in combined.split('&', '#')) {
            if (part.isEmpty()) continue
            val idx = part.indexOf('=')
            val key = if (idx < 0) part else part.substring(0, idx)
            if (!found.containsKey(key)) {
                found[key] = if (idx < 0) "" else decodePercent(part.substring(idx + 1))
            }
        }
        val errReason = found["ckError"] ?: found["error"]
        if (errReason != null) {
            if (Regex("cancel|denied", RegexOption.IGNORE_CASE).containsMatchIn(errReason)) {
                throw Refusal("OAUTH_DENIED", "iCloud sign-in was canceled.")
            }
            if (Regex("cookie|storage|persist", RegexOption.IGNORE_CASE).containsMatchIn(errReason)) {
                throw Refusal("COOKIES_BLOCKED", "Your browser blocked cookies or site storage for iCloud sign-in.")
            }
            throw Refusal("AUTH", "iCloud sign-in was not completed.")
        }
        val tokens = listOfNotNull(found["ckSession"], found["ckWebAuthToken"]).filter { it.isNotEmpty() }.distinct()
        if (tokens.isEmpty()) throw Refusal("OAUTH_RESPONSE", "The iCloud sign-in token was not returned.")
        if (!tokens.all { WEB_TOKEN.matches(it) }) throw Refusal("OAUTH_RESPONSE", "The iCloud sign-in token is invalid.")
        return tokens
    }

    internal fun readCallbackToken(callback: URI, expectedRedirect: URI): String =
        readCallbackTokens(callback, expectedRedirect).first()

    fun completePlain(
        base: File,
        callback: URI,
        reg: ICloudRegistration,
        slot: ((String) -> CredentialSlot)? = null,
        exchange: () -> Exchange = { SocketExchange() },
        durability: FileDurability = androidFileDurability,
    ): Pair<String, String> {
        val routeBytes = routeSlot(base, slot, durability).read() ?: throw Refusal("OAUTH_STATE", "Start the iCloud sign-in again.")
        val custody: String
        try {
            val route = JSONObject(String(routeBytes, Charsets.UTF_8))
            custody = route.optString("custody").takeIf { SyncPolicy.opaqueId.matches(it) }
                ?: throw Refusal("OAUTH_STATE", "Start the iCloud sign-in again.")
            if (route.optString("redirect") != reg.redirect.toString() ||
                route.optString("containerId") != reg.containerId ||
                route.optString("environment") != reg.environment) {
                throw Refusal("OAUTH_STATE", "Start the iCloud sign-in again.")
            }
        } finally { routeBytes.fill(0) }

        val candidates = readCallbackTokens(callback, reg.redirect)
        val folderBytes = folderSlot(base, custody, slot, durability).read()
            ?: throw Refusal("OAUTH_STATE", "Start the iCloud sign-in again.")
        val folder = try { String(folderBytes, Charsets.UTF_8).also { plainFolder(it) } } finally { folderBytes.fill(0) }

        val http = PlainHttp(exchange(), "iCloud")
        var userRecordName: String? = null
        var activeToken: String? = null
        for ((index, candidate) in candidates.withIndex()) {
            val callerUrl = databaseUrl(reg.containerId, reg.environment, "public", "users/caller", reg.apiToken, candidate)
            val answer = try {
                http.send("GET", callerUrl, listOf("Accept" to "application/json", ORIGIN_HEADER), null, 32768)
            } catch (error: Refusal) {
                if (error.code == "AUTH" && index + 1 < candidates.size) continue
                throw error
            }
            if (answer.status == 421) {
                if (index + 1 < candidates.size) continue
                throw Refusal("AUTH", "iCloud sign-in expired. Sign in again.")
            }
            if (answer.status == 403) throw Refusal("PERMISSION", "iCloud did not allow access to this container.")
            if (answer.status != 200) throw Refusal("OAUTH_PROVIDER", "iCloud sign-in was not completed.")
            val body = answer.json()
            userRecordName = (body.optJSONArray("users")?.takeIf { it.length() == 1 }?.optJSONObject(0)?.optString("userRecordName")
                ?: body.optString("userRecordName")).takeIf { USER_RECORD.matches(it) }
                ?: throw Refusal("OAUTH_RESPONSE", "CloudKit did not confirm the signed-in Apple Account.")
            val rotated = answer.header("x-apple-cloudkit-web-auth-token")?.trim().orEmpty()
            if (rotated.isNotEmpty() && !WEB_TOKEN.matches(rotated)) {
                throw Refusal("OAUTH_RESPONSE", "CloudKit returned an invalid web auth token.")
            }
            activeToken = rotated.ifEmpty { candidate }
            break
        }
        val confirmedUser = userRecordName ?: throw Refusal("AUTH", "iCloud sign-in expired. Sign in again.")
        val confirmedToken = activeToken ?: throw Refusal("AUTH", "iCloud sign-in expired. Sign in again.")
        val record = JSONObject()
            .put("schema", 1)
            .put("custody", custody)
            .put("containerId", reg.containerId)
            .put("environment", reg.environment)
            .put("zoneName", DEFAULT_ZONE)
            .put("folder", folder)
            .put("userRecordName", confirmedUser)
            .put("webAuthToken", confirmedToken)
            .toString()
            .toByteArray(Charsets.UTF_8)
        try {
            sessionSlot(base, custody, slot, durability).write(record)
        } finally { record.fill(0) }
        routeSlot(base, slot, durability).remove()
        return custody to folder
    }

    fun openPlain(
        base: File,
        place: PlainDestination,
        slot: ((String) -> CredentialSlot)? = null,
        exchange: Exchange = SocketExchange(),
        durability: FileDurability = androidFileDurability,
    ): PlainStore {
        val reg = registration ?: throw Refusal("NOT_CONFIGURED", "iCloud sign-in is not available in this version of Rapier Sync.")
        val holder = sessionSlot(base, place.account, slot, durability)
        return ICloudPlainStore(
            containerId = reg.containerId,
            apiToken = reg.apiToken,
            environment = reg.environment,
            zoneName = DEFAULT_ZONE,
            folder = place.folder,
            readToken = {
                val bytes = holder.read() ?: throw Refusal("AUTH", "Sign in to iCloud again in Rapier Sync.")
                try {
                    val obj = JSONObject(String(bytes, Charsets.UTF_8))
                    if (obj.optInt("schema") != 1 || obj.optString("custody") != place.account ||
                        obj.optString("containerId") != reg.containerId || obj.optString("environment") != reg.environment) {
                        throw Refusal("AUTH", "Sign in to iCloud again in Rapier Sync.")
                    }
                    obj.optString("webAuthToken").takeIf { WEB_TOKEN.matches(it) }
                        ?: throw Refusal("AUTH", "Sign in to iCloud again in Rapier Sync.")
                } finally { bytes.fill(0) }
            },
            rotateToken = { nextToken ->
                if (WEB_TOKEN.matches(nextToken)) synchronized(holder.monitor) {
                    val bytes = holder.read() ?: return@synchronized
                    try {
                        val obj = JSONObject(String(bytes, Charsets.UTF_8))
                        if (obj.optString("webAuthToken") == nextToken) return@synchronized
                        obj.put("webAuthToken", nextToken)
                        val updated = obj.toString().toByteArray(Charsets.UTF_8)
                        try { holder.write(updated) } finally { updated.fill(0) }
                    } finally { bytes.fill(0) }
                }
            },
            exchange = exchange,
        )
    }

    fun connectedPlain(
        base: File,
        custody: String,
        slot: ((String) -> CredentialSlot)? = null,
        durability: FileDurability = androidFileDurability,
    ): Boolean {
        val bytes = sessionSlot(base, custody, slot, durability).read() ?: return false
        return try {
            val obj = JSONObject(String(bytes, Charsets.UTF_8))
            obj.optInt("schema") == 1 && obj.optString("custody") == custody && WEB_TOKEN.matches(obj.optString("webAuthToken"))
        } catch (_: Exception) { false } finally { bytes.fill(0) }
    }

    fun sealedFolder(
        base: File,
        custody: String,
        slot: ((String) -> CredentialSlot)? = null,
        durability: FileDurability = androidFileDurability,
    ): String? {
        val bytes = folderSlot(base, custody, slot, durability).read() ?: return null
        return try { String(bytes, Charsets.UTF_8).also { plainFolder(it) } } catch (_: Exception) { null } finally { bytes.fill(0) }
    }

    internal fun unfinishedPlain(
        base: File,
        approved: Collection<String>,
        slot: ((String) -> CredentialSlot)? = null,
        durability: FileDurability = androidFileDurability,
    ): List<Unfinished> {
        val out = mutableListOf<Unfinished>()
        val routeBytes = routeSlot(base, slot, durability).read()
        if (routeBytes != null) {
            try {
                val id = JSONObject(String(routeBytes, Charsets.UTF_8)).optString("custody")
                if (SyncPolicy.opaqueId.matches(id) && id !in approved) {
                    out += Unfinished(SERVICE, id, UnfinishedKind.SIGN_IN, sealedFolder(base, id, slot, durability))
                }
            } catch (_: Exception) {} finally { routeBytes.fill(0) }
        }
        return out
    }

    fun forgetPlain(
        base: File,
        custody: String,
        slot: ((String) -> CredentialSlot)? = null,
        durability: FileDurability = androidFileDurability,
    ): CredentialForget {
        val routeBytes = routeSlot(base, slot, durability).read()
        if (routeBytes != null) {
            try {
                if (JSONObject(String(routeBytes, Charsets.UTF_8)).optString("custody") == custody) {
                    routeSlot(base, slot, durability).remove()
                }
            } catch (_: Exception) {} finally { routeBytes.fill(0) }
        }
        sessionSlot(base, custody, slot, durability).remove()
        folderSlot(base, custody, slot, durability).remove()
        return CredentialForget(revoked = false, pendingTokens = 0, providerActionRequired = true, localRemoved = true)
    }
}

class ICloudPlainStore(
    private val containerId: String,
    private val apiToken: String,
    private val environment: String,
    private val zoneName: String,
    private val folder: String,
    private val readToken: () -> String,
    private val rotateToken: (String) -> Unit = {},
    exchange: Exchange,
    private val clock: () -> Long = System::currentTimeMillis,
    private val readOnly: Boolean = true,
) : PlainStore {
    companion object {
        const val CLOUDKIT_ASSET_MAX_BYTES = 50L * 1024 * 1024
        private const val MAX_LIST_ROWS = 100_000
        private val RECORD_NAME = Regex("rf_[a-f0-9]{64}")
        private val HEX64 = Regex("[a-f0-9]{64}")
        const val READ_ONLY_LINE = "Apple lets Rapier sync iCloud only in Rapier for iPhone."
        const val EMPTY_LINE = "Turn on Read these notes on other devices in Rapier for iPhone to see your notes here."
        private val BASE64 = Regex("[A-Za-z0-9+/]*={0,2}")
        const val CHUNK_BYTES = 512 * 1024
        private const val CHUNK_WRITE_BYTES = 4 * 1024 * 1024
        private const val CHUNK_READ_RECORDS = 8
        private const val CLOUDKIT_JSON_MAX_BYTES = 8L * 1024 * 1024
        private const val HEAD_JSON_BYTES = 2L * 1024 * 1024
    }

    private val http = PlainHttp(exchange, "iCloud")
    override fun pause() = http.pause()
    override fun resume() = http.resume()
    private val poll = PlainPoll { refresh() }
    override fun beginPoll() = poll.begin()
    override fun close() = http.close()
    override fun <T> withAdmission(admission: () -> Unit, action: () -> T): T = http.withAdmission(admission, action)

    private val rootPrefix = plainFolder(folder).joinToString("/")
    private var zoneReady = false
    private var syncToken: String? = null
    private var snapshot = linkedMapOf<String, Row>()

    private data class Row(val recordName: String, val path: String, val rev: String, val size: Long, val hash: String)

    private fun recordNameFor(fullPath: String): String = "rf_" + SyncPolicy.digest(fullPath.toByteArray(Charsets.UTF_8))

    private fun fullPath(area: String, name: String): String {
        val checked = if (area == "notes" && name == SyncProtocol.PLAIN_MARKER) SyncProtocol.PLAIN_MARKER
        else {
            try { SyncProtocol.plainName(area, name) }
            catch (e: ProtocolRefusal) { throw Refusal(e.code, e.message ?: "Choose a valid file name.") }
            name
        }
        return if (area == "notes") "$rootPrefix/$checked" else "$rootPrefix/$area/$checked"
    }

    private fun isIgnoredLeaf(leaf: String): Boolean =
        leaf.equals(".DS_Store", ignoreCase = true) ||
            leaf.equals("Thumbs.db", ignoreCase = true) ||
            leaf.equals("desktop.ini", ignoreCase = true) ||
            leaf.startsWith("._")

    private fun classifyCloudKitError(code: String?, status: Int) {
        if (code == "AUTHENTICATION_REQUIRED" || code == "AUTHENTICATION_FAILED" || status == 401 || status == 421) {
            throw Refusal("AUTH", "iCloud refused the sign-in; set up iCloud again in Rapier Sync.")
        }
        if (code == "ACCESS_DENIED" || status == 403) {
            throw Refusal("PERMISSION", "iCloud did not allow access to this container.")
        }
        if (code == "QUOTA_EXCEEDED" || status == 413 || status == 507) {
            throw Refusal("QUOTA", "Your iCloud storage reached its limit; the note is kept.")
        }
    }

    private fun parseSize(fields: JSONObject): Long {
        val raw = fields.optJSONObject("size")?.opt("value")
        val n = when (raw) {
            is Number -> raw.toLong()
            is String -> if (Regex("(?:0|[1-9][0-9]{0,15})").matches(raw)) raw.toLongOrNull() ?: -1L else -1L
            else -> -1L
        }
        if (n < 0L) throw Refusal("RESPONSE", "iCloud returned an unreadable file size.")
        if (n > CLOUDKIT_ASSET_MAX_BYTES) throw Refusal("TOO_LARGE", "The file exceeds the CloudKit Asset size limit.")
        return n
    }

    private fun call(subpath: String, body: JSONObject, max: Long = 262144L): Triple<PlainHttp.Answer, JSONObject?, String?> {
        http.check()
        val token = readToken()
        val url = NativeICloud.databaseUrl(containerId, environment, "private", subpath, apiToken, token)
        val answer = http.send(
            "POST",
            url,
            listOf("Content-Type" to "text/plain; charset=UTF-8", "Accept" to "application/json", NativeICloud.ORIGIN_HEADER),
            body.toString().toByteArray(Charsets.UTF_8),
            max,
        )
        answer.header("x-apple-cloudkit-web-auth-token")?.trim()?.takeIf { NativeICloud.WEB_TOKEN.matches(it) }?.let(rotateToken)
        val parsed = if (answer.bytes.isNotEmpty()) answer.json() else null
        val topErr = parsed?.optString("serverErrorCode")?.takeIf { it.isNotEmpty() }
        classifyCloudKitError(topErr, answer.status)
        return Triple(answer, parsed, topErr)
    }

    override fun connect() {
        http.check()
        if (zoneReady) return
        if (readOnly) return
        val body = JSONObject().put(
            "operations",
            JSONArray().put(
                JSONObject()
                    .put("operationType", "create")
                    .put("zone", JSONObject().put("zoneID", JSONObject().put("zoneName", zoneName))),
            ),
        )
        val (answer, parsed, topErr) = call("zones/modify", body, 262144L)
        if (topErr == "EXISTS") {
            zoneReady = true
            return
        }
        val zones = parsed?.optJSONArray("zones")
        if (answer.status != 200 || zones == null || zones.length() != 1) {
            throw Refusal("RESPONSE", "iCloud did not confirm the sync zone.")
        }
        val item = zones.optJSONObject(0) ?: throw Refusal("RESPONSE", "iCloud did not confirm the sync zone.")
        val itemErr = item.optString("serverErrorCode")
        if (itemErr.isNotEmpty() && itemErr != "EXISTS") {
            classifyCloudKitError(itemErr, answer.status)
            throw Refusal("HTTP", "iCloud could not set up the sync zone ($itemErr).")
        }
        val returnedZone = item.optJSONObject("zoneID")?.optString("zoneName").orEmpty()
        if (returnedZone.isNotEmpty() && returnedZone != zoneName) {
            throw Refusal("RESPONSE", "iCloud opened a different sync zone.")
        }
        zoneReady = true
    }

    private fun scopedRelPath(rel: String): String {
        if (rel.isEmpty() || rel.split('/').any { it.isEmpty() || it == "." || it == ".." || it.any { c -> c == '\\' || c.code < 0x20 || c.code == 0x7f } }) {
            throw Refusal("AUTHORITY", "iCloud returned a file outside the connected folder.")
        }
        return rel
    }

    private fun parseListedRow(record: JSONObject): Row? {
        val recName = record.optString("recordName")
        if (recName.isEmpty()) throw Refusal("RESPONSE", "iCloud returned an incomplete folder listing.")
        if (!RECORD_NAME.matches(recName)) return null
        if (record.optString("recordType") != NativeICloud.RECORD_TYPE) return null
        val rev = record.optString("recordChangeTag").takeIf { SyncProtocol.PLAIN_REVISION.matches(it) }
            ?: throw Refusal("RESPONSE", "iCloud returned an unreadable revision.")
        val fields = record.optJSONObject("fields") ?: throw Refusal("RESPONSE", "iCloud returned an incomplete folder listing.")
        val full = fields.optJSONObject("path")?.optString("value").orEmpty()
        if (full.isEmpty() || recordNameFor(full) != recName) {
            throw Refusal("AUTHORITY", "iCloud returned a mismatched file name.")
        }
        if (!full.startsWith("$rootPrefix/")) return null
        scopedRelPath(full.substring(rootPrefix.length + 1))
        val size = parseSize(fields)
        val hash = fields.optJSONObject("hash")?.optString("value").orEmpty()
        if (!HEX64.matches(hash)) throw Refusal("RESPONSE", "iCloud returned an incomplete file digest.")
        return Row(recName, full, rev, size, hash)
    }

    private fun refresh() {
        connect()
        var resets = 0
        while (true) {
            val staged = if (syncToken == null) linkedMapOf() else LinkedHashMap(snapshot)
            val byRecordName = HashMap<String, String>(staged.size)
            for ((p, row) in staged) byRecordName[row.recordName] = p
            var currentToken = syncToken
            val seenTokens = HashSet<String>()
            var retry = false
            for (page in 0 until 1000) {
                val zoneReq = JSONObject()
                    .put("zoneID", JSONObject().put("zoneName", zoneName))
                    .put("resultsLimit", 200)
                    .put("desiredKeys", JSONArray().put("path").put("hash").put("size").put("mtime"))
                if (currentToken != null) zoneReq.put("syncToken", currentToken)
                val (answer, parsed, topErr) = call("changes/zone", JSONObject().put("zones", JSONArray().put(zoneReq)), 8L * 1024 * 1024)
                val zones = parsed?.optJSONArray("zones")
                val zone = if (zones != null && zones.length() == 1) zones.optJSONObject(0) else null
                val errCode = zone?.optString("serverErrorCode")?.takeIf { it.isNotEmpty() } ?: topErr
                if (errCode == "CHANGE_TOKEN_EXPIRED" && currentToken != null && resets < 2) {
                    resets++
                    syncToken = null
                    retry = true
                    break
                }
                if (errCode == "ZONE_NOT_FOUND") {
                    if (readOnly) throw Refusal("ICLOUD_EMPTY", EMPTY_LINE)
                    throw Refusal("AUTHORITY", "Your iCloud sync folder was removed. Stop syncing, then connect again.")
                }
                if (errCode != null) {
                    classifyCloudKitError(errCode, answer.status)
                    throw Refusal("HTTP", "iCloud refused listing ($errCode).")
                }
                if (answer.status != 200 || zone == null || zone.optJSONObject("zoneID")?.optString("zoneName") != zoneName || !zone.has("records")) {
                    throw Refusal("RESPONSE", "iCloud returned an unreadable zone listing.")
                }
                val records = zone.optJSONArray("records") ?: throw Refusal("RESPONSE", "iCloud returned an unreadable zone listing.")
                val next = zone.optString("syncToken").takeIf { it.isNotEmpty() && it.length <= 4096 }
                    ?: throw Refusal("CURSOR", "iCloud returned no zone syncToken.")
                for (i in 0 until records.length()) {
                    val rec = records.optJSONObject(i) ?: throw Refusal("RESPONSE", "iCloud returned an incomplete folder listing.")
                    val recName = rec.optString("recordName")
                    if (recName.isEmpty()) throw Refusal("RESPONSE", "iCloud returned an incomplete folder listing.")
                    if (!RECORD_NAME.matches(recName)) continue
                    if (rec.optBoolean("deleted", false)) {
                        byRecordName.remove(recName)?.let { staged.remove(it) }
                    } else {
                        if (rec.has("deleted") && rec.opt("deleted") != false) {
                            throw Refusal("RESPONSE", "iCloud returned an incomplete folder listing.")
                        }
                        parseListedRow(rec)?.let { row ->
                            staged[row.path] = row
                            byRecordName[row.recordName] = row.path
                        }
                    }
                }
                if (staged.size > MAX_LIST_ROWS) throw Refusal("TOO_LARGE", "The folder holds too many files to sync.")
                if (!zone.optBoolean("moreComing", false)) {
                    http.check()
                    snapshot = staged
                    syncToken = next
                    return
                }
                if (records.length() == 0 || next == currentToken || !seenTokens.add(next)) {
                    throw Refusal("CURSOR", "iCloud did not finish listing the zone.")
                }
                currentToken = next
            }
            if (!retry) throw Refusal("TOO_LARGE", "The folder holds too many files to sync.")
        }
    }

    override fun list(area: String): List<PlainFile> {
        http.check(); poll.read(); http.check()
        if (area !in SyncProtocol.AREAS) throw Refusal("AUTHORITY", "Only approved sync areas can be listed.")
        val prefix = if (area == "notes") "$rootPrefix/" else "$rootPrefix/$area/"
        return snapshot.values.mapNotNull { row ->
            if (!row.path.startsWith(prefix)) return@mapNotNull null
            val leaf = row.path.substring(prefix.length)
            if (leaf.contains('/') || leaf.isEmpty()) return@mapNotNull null
            if (area == "notes" && leaf == SyncProtocol.PLAIN_MARKER) return@mapNotNull PlainFile(leaf, row.rev, row.size)
            if (isIgnoredLeaf(leaf)) return@mapNotNull null
            try { SyncProtocol.plainName(area, leaf, listing = true) } catch (_: ProtocolRefusal) { return@mapNotNull null }
            PlainFile(leaf, row.rev, row.size)
        }
    }

    private fun zoneRemoved(): Nothing = throw Refusal("AUTHORITY", "Your iCloud sync folder was removed. Stop syncing, then connect again.")

    private fun chunkCount(size: Long): Int = maxOf(1L, (size + CHUNK_BYTES - 1) / CHUNK_BYTES).toInt()
    internal fun chunkName(recordName: String, hash: String, index: Int): String =
        "rc_" + recordName.substring(3) + "_" + hash.substring(0, 16) + "_" + index
    private fun chunkNames(recordName: String, hash: String, size: Long): List<String> =
        (1 until chunkCount(size)).map { chunkName(recordName, hash, it) }

    private fun fromBase64(value: Any?): ByteArray {
        val text = value as? String ?: throw Refusal("RESPONSE", "iCloud sent unreadable file bytes.")
        if (text.length % 4 != 0 || !BASE64.matches(text)) throw Refusal("RESPONSE", "iCloud sent unreadable file bytes.")
        return Base64.getDecoder().decode(text)
    }
    private fun toBase64(bytes: ByteArray, from: Int, to: Int): String =
        Base64.getEncoder().encodeToString(bytes.copyOfRange(from, to))

    private fun lookupRecord(expectedPath: String, includeBytes: Boolean): Pair<Row, JSONObject>? {
        val recName = recordNameFor(expectedPath)
        val keys = JSONArray().put("path").put("hash").put("size").put("mtime")
        if (includeBytes) keys.put("data").put("asset")
        val lookup = JSONObject()
            .put("zoneID", JSONObject().put("zoneName", zoneName))
            .put("records", JSONArray().put(JSONObject().put("recordName", recName)))
            .put("desiredKeys", keys)
        val (answer, parsed, topErr) = call("records/lookup", lookup, if (includeBytes) HEAD_JSON_BYTES else 262144L)
        if (topErr in setOf("ZONE_NOT_FOUND", "NOT_FOUND", "RECORD_NOT_FOUND") || answer.status == 404) return null
        val records = parsed?.optJSONArray("records")
        if (answer.status != 200 || records == null || records.length() != 1) {
            throw Refusal("RESPONSE", "iCloud lookup returned an unreadable reply.")
        }
        val rec = records.optJSONObject(0) ?: throw Refusal("RESPONSE", "iCloud lookup returned an unreadable reply.")
        val itemErr = rec.optString("serverErrorCode")
        if (itemErr.isNotEmpty()) {
            if (itemErr in setOf("ZONE_NOT_FOUND", "NOT_FOUND", "RECORD_NOT_FOUND")) return null
            classifyCloudKitError(itemErr, answer.status)
            throw Refusal("HTTP", "iCloud could not read that file ($itemErr).")
        }
        zoneReady = true
        if (rec.optBoolean("deleted", false)) return null
        val rev = rec.optString("recordChangeTag").takeIf { SyncProtocol.PLAIN_REVISION.matches(it) }
        if (rec.optString("recordName") != recName || rec.optString("recordType") != NativeICloud.RECORD_TYPE || rev == null) {
            throw Refusal("RESPONSE", "iCloud returned an incomplete file reply.")
        }
        val fields = rec.optJSONObject("fields") ?: throw Refusal("RESPONSE", "iCloud returned an incomplete file reply.")
        val returnedPath = fields.optJSONObject("path")?.optString("value").orEmpty()
        val hash = fields.optJSONObject("hash")?.optString("value").orEmpty()
        if (returnedPath != expectedPath || !HEX64.matches(hash)) {
            throw Refusal("RESPONSE", "iCloud returned details for another file.")
        }
        val size = parseSize(fields)
        return Row(recName, returnedPath, rev, size, hash) to rec
    }

    private fun readChunks(row: Row, out: ByteArrayOutputStream) {
        val names = chunkNames(row.recordName, row.hash, row.size)
        for (batch in names.chunked(CHUNK_READ_RECORDS)) {
            val req = JSONObject()
                .put("zoneID", JSONObject().put("zoneName", zoneName))
                .put("records", JSONArray().also { a -> batch.forEach { a.put(JSONObject().put("recordName", it)) } })
                .put("desiredKeys", JSONArray().put("data"))
            val (answer, parsed, _) = call("records/lookup", req, CLOUDKIT_JSON_MAX_BYTES)
            val records = parsed?.optJSONArray("records")
            if (answer.status != 200 || records == null || records.length() != batch.size) {
                throw Refusal("RESPONSE", "iCloud sent an unreadable reply while reading a file.")
            }
            for (i in batch.indices) {
                val item = records.optJSONObject(i)
                val err = item?.optString("serverErrorCode").orEmpty()
                if (item == null || item.optString("recordName") != batch[i] || err.isNotEmpty()) {
                    if (err.isNotEmpty() && err != "NOT_FOUND") classifyCloudKitError(err, answer.status)
                    throw Refusal("RESPONSE", "A file changed in iCloud while it was read. Try syncing again.")
                }
                out.write(fromBase64(item.optJSONObject("fields")?.optJSONObject("data")?.opt("value") ?: ""))
            }
        }
    }

    override fun writeMarkerRows(): List<PlainFile>? {
        val found = lookupRecord(fullPath("notes", SyncProtocol.PLAIN_MARKER), includeBytes = false)
        return if (found == null) emptyList() else listOf(PlainFile(SyncProtocol.PLAIN_MARKER, found.first.rev, found.first.size))
    }

    override fun get(area: String, name: String): PlainRead? {
        val path = fullPath(area, name)
        val (row, rec) = lookupRecord(path, includeBytes = true) ?: return null
        val fields = rec.optJSONObject("fields")
        val rawDownload = fields?.optJSONObject("asset")?.optJSONObject("value")?.optString("downloadURL").orEmpty()
        if (fields?.has("data") == true || rawDownload.isEmpty()) {
            val out = ByteArrayOutputStream(row.size.toInt())
            out.write(fromBase64(fields?.optJSONObject("data")?.opt("value") ?: ""))
            readChunks(row, out)
            val bytes = out.toByteArray()
            if (bytes.size.toLong() != row.size || SyncPolicy.digest(bytes) != row.hash) {
                throw Refusal("RESPONSE", "A file read from iCloud did not match what was saved. Try syncing again.")
            }
            return PlainRead(bytes, row.rev, name)
        }
        if (rawDownload.length > 8192) throw Refusal("AUTHORITY", "iCloud returned an invalid asset URL.")
        val expanded = rawDownload.replace("\${f}", NativeICloud.encodeComponent(name))
        val uri = try { URI(expanded) } catch (_: Exception) { throw Refusal("AUTHORITY", "iCloud returned an invalid asset URL.") }
        if (uri.scheme != "https" || uri.port != -1 || uri.rawUserInfo != null || uri.rawFragment != null || !NativeICloud.isICloudContentHost(uri.host)) {
            throw Refusal("AUTHORITY", "iCloud returned an asset host outside icloud-content.com.")
        }
        val content = http.send("GET", uri.toString(), emptyList(), null, minOf(PlainVerbs.MAX_BYTES, CLOUDKIT_ASSET_MAX_BYTES))
        if (content.status != 200) throw Refusal("HTTP", "iCloud did not return the file bytes (HTTP ${content.status}).")
        if (content.bytes.size.toLong() != row.size || SyncPolicy.digest(content.bytes) != row.hash) {
            throw Refusal("RESPONSE", "iCloud asset failed its size or SHA-256 check.")
        }
        return PlainRead(content.bytes, row.rev, name)
    }

    private fun rowError(row: JSONObject?): String = row?.optString("serverErrorCode").orEmpty()

    override fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit): String {
        if (readOnly) throw Refusal("READ_ONLY", READ_ONLY_LINE)
        if (bytes.size.toLong() > CLOUDKIT_ASSET_MAX_BYTES) throw Refusal("TOO_LARGE", "The file exceeds the CloudKit Asset size limit.")
        val isMarker = area == "notes" && name == SyncProtocol.PLAIN_MARKER
        if (isMarker) connect()
        val path = fullPath(area, name)
        val recName = recordNameFor(path)
        val create = condition === PlainCondition.IfAbsent
        val opType = when (condition) {
            PlainCondition.IfAbsent -> "create"
            is PlainCondition.IfRev -> {
                if (!SyncProtocol.PLAIN_REVISION.matches(condition.rev)) throw PlainConflict()
                "replace"
            }
        }
        val fileHash = SyncPolicy.digest(bytes)
        val before = lookupRecord(path, includeBytes = false)?.first
        if (if (create) before != null else before == null || before.rev != (condition as PlainCondition.IfRev).rev) throw PlainConflict()
        beforeWrite()
        val zone = JSONObject().put("zoneName", zoneName)
        val total = bytes.size
        fun partEnd(i: Int) = minOf(total, (i + 1) * CHUNK_BYTES)
        val names = chunkNames(recName, fileHash, total.toLong())
        var at = 0
        while (at < names.size) {
            val ops = JSONArray()
            var sent = 0
            while (at < names.size) {
                val part = at + 1
                val len = partEnd(part) - part * CHUNK_BYTES
                if (sent != 0 && sent + len > CHUNK_WRITE_BYTES) break
                sent += len
                ops.put(JSONObject().put("operationType", "forceReplace").put("record", JSONObject()
                    .put("recordName", names[at]).put("recordType", NativeICloud.RECORD_TYPE)
                    .put("fields", JSONObject().put("data", JSONObject().put("value", toBase64(bytes, part * CHUNK_BYTES, partEnd(part))).put("type", "BYTES")))))
                at++
            }
            val (ans, parsed, topErr) = call("records/modify", JSONObject().put("zoneID", zone).put("operations", ops).put("desiredKeys", JSONArray()), CLOUDKIT_JSON_MAX_BYTES)
            if (topErr == "ZONE_NOT_FOUND") zoneRemoved()
            val rows = parsed?.optJSONArray("records")
            if (ans.status != 200 || rows == null || rows.length() != ops.length()) {
                throw Refusal("HTTP", "iCloud did not confirm part of a file (HTTP ${ans.status}); the note is kept.")
            }
            for (i in 0 until rows.length()) {
                val err = rowError(rows.optJSONObject(i))
                if (err.isNotEmpty()) {
                    classifyCloudKitError(err, ans.status)
                    throw Refusal("HTTP", "iCloud could not save part of that file ($err).")
                }
            }
        }
        val kept = names.toSet()
        val stale = if (before == null) emptyList() else chunkNames(recName, before.hash, before.size).filter { it !in kept }
        val record = JSONObject()
            .put("recordName", recName)
            .put("recordType", NativeICloud.RECORD_TYPE)
            .put(
                "fields",
                JSONObject()
                    .put("path", JSONObject().put("value", path).put("type", "STRING"))
                    .put("hash", JSONObject().put("value", fileHash).put("type", "STRING"))
                    .put("size", JSONObject().put("value", total).put("type", "INT64"))
                    .put("mtime", JSONObject().put("value", clock()).put("type", "TIMESTAMP"))
                    .put("data", JSONObject().put("value", toBase64(bytes, 0, partEnd(0))).put("type", "BYTES")),
            )
        if (condition is PlainCondition.IfRev) record.put("recordChangeTag", condition.rev)
        val ops = JSONArray().put(JSONObject().put("operationType", opType).put("record", record).put("desiredKeys", JSONArray()))
        stale.forEach { ops.put(JSONObject().put("operationType", "forceDelete").put("record", JSONObject().put("recordName", it).put("recordType", NativeICloud.RECORD_TYPE))) }
        val (modAns, modParsed, modTopErr) = call("records/modify", JSONObject().put("zoneID", zone).put("atomic", true).put("operations", ops), CLOUDKIT_JSON_MAX_BYTES)
        if (modTopErr == "CONFLICT" || modTopErr == "EXISTS" || (!create && modTopErr in setOf("NOT_FOUND", "RECORD_NOT_FOUND"))) {
            throw PlainConflict()
        }
        if (modTopErr == "ZONE_NOT_FOUND") zoneRemoved()
        val savedList = modParsed?.optJSONArray("records")
        if (modAns.status != 200 || savedList == null || savedList.length() != 1 + stale.size) {
            throw Refusal("HTTP", "iCloud did not confirm the file write.")
        }
        val saved = savedList.optJSONObject(0) ?: throw Refusal("RESPONSE", "iCloud returned no write receipt.")
        val errCode = rowError(saved)
        if (errCode.isNotEmpty()) {
            if (errCode == "CONFLICT" || errCode == "EXISTS" || (!create && errCode in setOf("NOT_FOUND", "RECORD_NOT_FOUND"))) {
                throw PlainConflict()
            }
            if (errCode == "ZONE_NOT_FOUND") zoneRemoved()
            classifyCloudKitError(errCode, modAns.status)
            val cause = (0 until savedList.length()).map { rowError(savedList.optJSONObject(it)) }.firstOrNull { it.isNotEmpty() && it != "ATOMIC_ERROR" } ?: errCode
            throw Refusal("HTTP", "iCloud refused the file write ($cause).")
        }
        val savedRev = saved.optString("recordChangeTag").takeIf { SyncProtocol.PLAIN_REVISION.matches(it) }
        if (saved.optString("recordName") != recName || savedRev == null) {
            throw Refusal("RESPONSE", "iCloud returned no revision.")
        }
        return savedRev
    }

    override fun remove(area: String, name: String, ifRev: String, beforeWrite: () -> Unit): Boolean {
        if (readOnly) throw Refusal("READ_ONLY", READ_ONLY_LINE)
        if (!SyncProtocol.PLAIN_REVISION.matches(ifRev)) throw PlainConflict()
        val path = fullPath(area, name)
        val recName = recordNameFor(path)
        beforeWrite()
        val before = lookupRecord(path, includeBytes = false)?.first ?: return false
        if (before.rev != ifRev) throw PlainConflict()
        val chunks = chunkNames(recName, before.hash, before.size)
        val ops = JSONArray().put(JSONObject().put("operationType", "delete").put("record", JSONObject()
            .put("recordName", recName).put("recordType", NativeICloud.RECORD_TYPE).put("recordChangeTag", ifRev)))
        chunks.forEach { ops.put(JSONObject().put("operationType", "forceDelete").put("record", JSONObject().put("recordName", it).put("recordType", NativeICloud.RECORD_TYPE))) }
        val delReq = JSONObject().put("zoneID", JSONObject().put("zoneName", zoneName)).put("atomic", true).put("operations", ops)
        val (ans, parsed, topErr) = call("records/modify", delReq, 262144L)
        if (topErr in setOf("NOT_FOUND", "RECORD_NOT_FOUND")) return false
        if (topErr == "CONFLICT") throw PlainConflict()
        if (topErr == "ZONE_NOT_FOUND") zoneRemoved()
        val resList = parsed?.optJSONArray("records")
        if (ans.status != 200 || resList == null || resList.length() != 1 + chunks.size) {
            throw Refusal("HTTP", "iCloud did not confirm the removal.")
        }
        val res = resList.optJSONObject(0) ?: throw Refusal("RESPONSE", "iCloud returned no delete receipt.")
        val errCode = rowError(res)
        if (errCode.isNotEmpty()) {
            if (errCode in setOf("NOT_FOUND", "RECORD_NOT_FOUND")) return false
            if (errCode == "CONFLICT") throw PlainConflict()
            if (errCode == "ZONE_NOT_FOUND") zoneRemoved()
            classifyCloudKitError(errCode, ans.status)
            throw Refusal("HTTP", "iCloud refused the removal ($errCode).")
        }
        if (res.optString("recordName") != recName || !res.optBoolean("deleted", false)) {
            throw Refusal("RESPONSE", "iCloud did not confirm removing that file.")
        }
        return true
    }
}
