package app.rapier.sync

import java.io.ByteArrayOutputStream
import java.net.URI
import java.net.URLEncoder
import org.json.JSONObject

class OAuthService<D : OAuthDestination> internal constructor(
    val id: String, val label: String,
    val authorizeEndpoint: String, val tokenEndpoint: String, val revokeEndpoint: String?,
    val scopes: List<String>, internal val authorizeParameters: Map<String, String>,
    internal val clientPattern: Regex, internal val accountPattern: Regex,
    internal val names: (JSONObject) -> Boolean,
    internal val identity: (JSONObject, String) -> String?,
    internal val granted: (List<String>) -> Boolean,
    internal val refreshFields: List<Pair<String, String>>,
    internal val appScheme: Boolean,
    internal val place: (String, String, String, String) -> D,
    internal val type: Class<D>,
) {
    val revocable: Boolean get() = revokeEndpoint != null
}

object OAuthServices {
    private val DROPBOX_SCOPES = listOf("files.metadata.read", "files.content.read", "files.content.write")
    val DROPBOX = OAuthService("dropbox", "Dropbox",
        "https://www.dropbox.com/oauth2/authorize", "https://api.dropboxapi.com/oauth2/token", "https://api.dropboxapi.com/2/auth/token/revoke",
        DROPBOX_SCOPES, mapOf("token_access_type" to "offline"), Regex("[A-Za-z0-9_-]{1,256}"), Regex("dbid:[A-Za-z0-9_-]{1,128}"),
        { it.has("account_id") }, { body, _ -> body.opt("account_id") as? String },
        { granted -> granted.size == DROPBOX_SCOPES.size && granted.toSet() == DROPBOX_SCOPES.toSet() },
        emptyList(), false, ::DropboxDestination, DropboxDestination::class.java)

    private const val DRIVE_FILE = "https://www.googleapis.com/auth/drive.file"
    val DRIVE = OAuthService("drive", "Google Drive",
        "https://accounts.google.com/o/oauth2/v2/auth", "https://oauth2.googleapis.com/token", "https://oauth2.googleapis.com/revoke",
        listOf("openid", DRIVE_FILE), mapOf("access_type" to "offline"),
        Regex("[0-9]{1,32}-[a-z0-9]{1,64}\\.apps\\.googleusercontent\\.com"), Regex("google:[A-Za-z0-9_-]{1,255}"),
        { it.has("id_token") }, { body, client -> subject(body, client, Regex("(?:https://)?accounts\\.google\\.com"))?.let { "google:$it" } },
        { granted -> DRIVE_FILE in granted && granted.all { it in setOf("openid", DRIVE_FILE) } },
        emptyList(), true, ::DriveDestination, DriveDestination::class.java)

    private const val GRAPH = "https://graph.microsoft.com/"
    private val ONEDRIVE_SCOPES = listOf("openid", "offline_access", GRAPH + "Files.ReadWrite.AppFolder")
    val ONEDRIVE = OAuthService("onedrive", "OneDrive",
        "https://login.microsoftonline.com/common/oauth2/v2.0/authorize", "https://login.microsoftonline.com/common/oauth2/v2.0/token", null,
        ONEDRIVE_SCOPES, mapOf("response_mode" to "query"),
        Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"), Regex("microsoft:[A-Za-z0-9_-]{1,255}"),
        { it.has("id_token") }, { body, client -> subject(body, client, Regex("https://login\\.microsoftonline\\.com/[0-9a-f-]{36}/v2\\.0"))?.let { "microsoft:$it" } },
        { granted -> granted.map { it.removePrefix(GRAPH) }.let { names -> "Files.ReadWrite.AppFolder" in names &&
            names.all { it in setOf("Files.ReadWrite.AppFolder", "openid", "offline_access", "profile", "email") } } },
        listOf("scope" to ONEDRIVE_SCOPES.joinToString(" ")), false, ::OneDriveDestination, OneDriveDestination::class.java)

    fun named(id: String): OAuthService<*>? = when (id) { "dropbox" -> DROPBOX; "drive" -> DRIVE; "onedrive" -> ONEDRIVE; else -> null }

    private fun subject(body: JSONObject, client: String, issuer: Regex): String? {
        val token = body.opt("id_token") as? String ?: return null
        val parts = token.split('.')
        if (parts.size != 3 || token.length > 16384) return null
        val claims = try { JSONObject(String(java.util.Base64.getUrlDecoder().decode(parts[1]), Charsets.UTF_8)) } catch (_: Exception) { return null }
        val audience = claims.opt("aud")
        val admitted = audience == client || audience is org.json.JSONArray && audience.length() == 1 && audience.opt(0) == client
        val subject = claims.opt("sub") as? String
        return if (!admitted || !issuer.matches(claims.optString("iss")) || subject == null || !Regex("[A-Za-z0-9_-]{1,255}").matches(subject)) null else subject
    }
}

open class ProviderRegistration(val service: OAuthService<*>, val clientId: String, val redirect: URI) {
    init {
        PkceSession.begin(clientId, redirect, service.scopes, 0)
        if (!service.clientPattern.matches(clientId) || redirect.scheme != "https" && !service.appScheme) {
            throw Refusal("NOT_CONFIGURED", "Use the exact public ${service.label} registration and its verified callback.")
        }
    }
    internal open fun json(): JSONObject = JSONObject().put("client", clientId).put("redirect", redirect.toString())
    internal companion object {
        fun read(service: OAuthService<*>, body: JSONObject): ProviderRegistration =
            if (service === OAuthServices.DROPBOX) DropboxRegistration(body.getString("client"), URI(body.getString("redirect")), body.getBoolean("appFolder"))
            else { if (body.keys().asSequence().toSet() != setOf("client", "redirect")) error("registration"); ProviderRegistration(service, body.getString("client"), URI(body.getString("redirect"))) }
    }
}

interface ProviderOAuth {
    fun token(form: String): ByteArray
    fun revoke(access: String)
}

class ProviderOAuthHttp(private val service: OAuthService<*>, private val exchange: Exchange = UrlExchange()) : ProviderOAuth {
    override fun token(form: String): ByteArray = post(service.tokenEndpoint, listOf("Content-Type" to "application/x-www-form-urlencoded"), form.toByteArray(Charsets.UTF_8))
    override fun revoke(access: String) {
        if (access.isEmpty() || access.length > 32768 || access.any { it !in '!'..'~' }) throw Refusal("AUTH", "A saved ${service.label} credential is required.")
        val endpoint = service.revokeEndpoint ?: throw Refusal("OAUTH_UNREVOCABLE", "${service.label} offers no revocation; remove Rapier Sync's access in your account.")
        if (service === OAuthServices.DROPBOX) {
            post(endpoint, listOf("Authorization" to "Bearer $access", "Content-Type" to "application/json"), "null".toByteArray(Charsets.UTF_8)).fill(0)
        } else {
            post(endpoint, listOf("Content-Type" to "application/x-www-form-urlencoded"), ("token=" + URLEncoder.encode(access, "UTF-8")).toByteArray(Charsets.UTF_8)).fill(0)
        }
    }
    private fun post(endpoint: String, headers: List<Pair<String, String>>, body: ByteArray): ByteArray {
        try {
            if (body.size > 65536) throw Refusal("SIZE", "The credential request exceeds its admitted size.")
            val output = ByteArrayOutputStream()
            val response = exchange.send(Exchange.Request("POST", endpoint, headers + ("Accept" to "application/json"), null, body), output, 65536)
            val bytes = output.toByteArray()
            fun header(name: String) = response.headers.entries.firstOrNull { it.key.equals(name, true) }?.value
            try {
                if (bytes.size > 65536 || response.count != bytes.size.toLong() || header("Content-Range") != null ||
                    header("Content-Encoding")?.let { it != "identity" } == true || header("Content-Length")?.let { it.toLongOrNull() != bytes.size.toLong() } == true) {
                    throw Refusal("OAUTH_RESPONSE", "The complete credential response did not arrive in its admitted form.")
                }
                if (response.status != 200) {
                    val invalidGrant = endpoint == service.tokenEndpoint && response.status == 400 &&
                        try { JSONObject(String(bytes, Charsets.UTF_8)).opt("error") == "invalid_grant" } catch (_: Exception) { false }
                    throw Refusal(if (invalidGrant) "OAUTH_REVOKED" else "OAUTH_PROVIDER", "${service.label} did not confirm the credential request.")
                }
                return bytes
            } catch (error: Exception) { bytes.fill(0); throw error }
        } catch (error: Refusal) { throw error }
        catch (_: Exception) { throw Refusal("OAUTH_NETWORK", "The credential request is unconfirmed; saved custody has been kept.") }
        finally { body.fill(0) }
    }
}
