package app.rapier.sync

import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

class PkceSession private constructor(
    val clientId: String, val redirect: URI, val scopeIds: List<String>, val verifier: String,
    val state: String, val startedAtMillis: Long, val resource: String? = null, val issuer: String? = null
) {
    var consumed = false
        private set
    private var acceptedCode: String? = null
    data class Record(val clientId: String, val redirect: String, val scopeIds: List<String>, val verifier: String,
        val state: String, val startedAtMillis: Long, val consumed: Boolean, val acceptedCode: String?,
        val resource: String? = null, val issuer: String? = null)
    @Synchronized fun snapshot() = Record(clientId, redirect.toString(), scopeIds.toList(), verifier, state, startedAtMillis, consumed, acceptedCode, resource, issuer)
    private fun encode(s: String) = URLEncoder.encode(s, "UTF-8")
    fun authorizeUri(endpoint: URI, parameters: Map<String, String> = emptyMap()): URI {
        val reserved = setOf("response_type", "client_id", "redirect_uri", "scope", "state", "code_challenge", "code_challenge_method", "resource")
        if (endpoint.scheme != "https" || endpoint.host.isNullOrBlank() || endpoint.userInfo != null || endpoint.query != null ||
            endpoint.fragment != null || parameters.keys.any { it in reserved || !Regex("[a-z_]+").matches(it) }) {
            throw Refusal("NOT_CONFIGURED", "Use the provider owner's exact authorization endpoint and parameters.")
        }
        val challenge = Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)))
        return URI("$endpoint?response_type=code&client_id=${encode(clientId)}" +
            "&redirect_uri=${encode(redirect.toString())}" +
            (if (resource == null) "&scope=${encode(scopeIds.joinToString(" "))}" else "&resource=${encode(resource)}") + "&state=${encode(state)}" +
            "&code_challenge=${encode(challenge)}&code_challenge_method=S256" +
            parameters.entries.joinToString("") { (key, value) -> "&${encode(key)}=${encode(value)}" })
    }
    @Synchronized fun consume(callback: URI, nowMillis: Long): String {
        if (consumed || nowMillis < startedAtMillis || nowMillis - startedAtMillis > 600_000) throw Refusal("OAUTH_STATE", "The sign-in session expired or was already used.")
        if (callback.scheme != redirect.scheme || callback.rawAuthority != redirect.rawAuthority || callback.rawPath != redirect.rawPath || callback.userInfo != null || callback.fragment != null) throw Refusal("OAUTH_REDIRECT", "This is not the registered sign-in callback.")
        val pairs = (callback.rawQuery ?: "").split('&').filter { it.isNotEmpty() }.map {
            val row = it.split('=', limit = 2)
            URLDecoder.decode(row[0], "UTF-8") to URLDecoder.decode(row.getOrElse(1) { "" }, "UTF-8")
        }
        if (pairs.map { it.first }.toSet().size != pairs.size) throw Refusal("OAUTH_STATE", "The callback has duplicate fields.")
        val values = pairs.toMap()
        if (!MessageDigest.isEqual(state.toByteArray(), (values["state"] ?: "").toByteArray())) throw Refusal("OAUTH_STATE", "The callback belongs to a different sign-in session.")
        consumed = true
        if (issuer != null && values["iss"] != issuer) throw Refusal("OAUTH_ISSUER", "The callback belongs to a different authorization server.")
        if (values.containsKey("error") || values["code"].isNullOrEmpty()) throw Refusal("OAUTH_DENIED", "Sign-in was not approved. Local work is unchanged.")
        acceptedCode = values.getValue("code")
        return acceptedCode!!
    }
    fun tokenForm(code: String): String {
        if (!consumed || code.isBlank() || code != acceptedCode) throw Refusal("OAUTH_STATE", "A validated one-shot callback is required.")
        return "grant_type=authorization_code&client_id=${encode(clientId)}&code=${encode(code)}&redirect_uri=${encode(redirect.toString())}&code_verifier=${encode(verifier)}" + (resource?.let { "&resource=${encode(it)}" } ?: "")
    }
    companion object {
        fun restore(saved: Record, nowMillis: Long): PkceSession {
            if (nowMillis < saved.startedAtMillis || nowMillis - saved.startedAtMillis > 600_000 ||
                !Regex("[A-Za-z0-9_-]{43}").matches(saved.verifier) || !Regex("[A-Za-z0-9_-]{43}").matches(saved.state) ||
                (!saved.consumed && saved.acceptedCode != null)) throw Refusal("OAUTH_STATE", "The persisted sign-in transaction is invalid or expired.")
            if (saved.resource == null && saved.issuer == null) begin(saved.clientId, URI(saved.redirect), saved.scopeIds, saved.startedAtMillis)
            else {
                if (saved.scopeIds.isNotEmpty() || saved.resource == null || saved.issuer == null) throw Refusal("OAUTH_STATE", "The resource grant binding is incomplete.")
                beginAccess(saved.clientId, URI(saved.redirect), saved.resource, saved.issuer, saved.startedAtMillis)
            }
            return PkceSession(saved.clientId, URI(saved.redirect), saved.scopeIds.toList(), saved.verifier, saved.state, saved.startedAtMillis, saved.resource, saved.issuer).also {
                it.consumed = saved.consumed; it.acceptedCode = saved.acceptedCode
            }
        }
        internal fun accessChallengeAllowed(verifier: String): Boolean = Base64.getUrlEncoder().withoutPadding()
            .encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII))).first().isLetterOrDigit()
        fun beginAccess(clientId: String, redirect: URI, resource: String, issuer: String, nowMillis: Long): PkceSession {
            val at = try { URI(resource) } catch (_: Exception) { throw Refusal("NOT_CONFIGURED", "Choose an exact HTTPS workspace origin.") }
            if (at.scheme != "https" || at.host.isNullOrEmpty() || at.rawAuthority != at.host || !at.rawPath.isNullOrEmpty() ||
                at.rawQuery != null || at.rawFragment != null || issuer.isBlank() || issuer.any { it <= ' ' || it > '~' })
                throw Refusal("NOT_CONFIGURED", "Choose an exact HTTPS workspace and issuer.")
            repeat(32) {
                val validated = begin(clientId, redirect, listOf("access-resource-validation"), nowMillis)
                if (accessChallengeAllowed(validated.verifier)) return PkceSession(clientId, redirect, emptyList(), validated.verifier, validated.state, nowMillis, resource, issuer)
            }
            throw Refusal("OAUTH_STATE", "The workspace PKCE challenge could not be prepared.")
        }
        fun begin(clientId: String, redirect: URI, scopeIds: List<String>, nowMillis: Long): PkceSession {
            val https = redirect.scheme == "https" && !redirect.host.isNullOrBlank()
            val appScheme = redirect.scheme != null && Regex("[a-z][a-z0-9+-]*(?:\\.[a-z0-9+-]+)+").matches(redirect.scheme) && redirect.rawAuthority == null &&
                redirect.rawPath?.startsWith("/") == true && !redirect.rawPath.startsWith("//")
            if (clientId.isBlank() || clientId.contains("PLACEHOLDER", ignoreCase = true) || !(https || appScheme) ||
                redirect.userInfo != null || redirect.query != null || redirect.fragment != null || scopeIds.isEmpty() ||
                scopeIds.any { it.isBlank() || it.any(Char::isWhitespace) }) throw Refusal("NOT_CONFIGURED", "Register the public PKCE client, exact verified App Link, and actual provider scope IDs first.")
            fun random() = Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(32).also { SecureRandom().nextBytes(it) })
            return PkceSession(clientId, redirect, scopeIds.toList(), random(), random(), nowMillis)
        }
    }
}
