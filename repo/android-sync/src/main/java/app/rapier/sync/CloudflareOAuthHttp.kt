package app.rapier.sync

import java.io.ByteArrayOutputStream
import java.net.URI
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.net.ssl.HttpsURLConnection

fun interface CloudflareTokenPost {
    fun post(endpoint: String, form: String): ByteArray
}

class CloudflareOAuthHttp : CloudflareTokenPost {
    companion object {
        const val AUTHORIZE_ENDPOINT = "https://dash.cloudflare.com/oauth2/auth"
        const val TOKEN_ENDPOINT = "https://dash.cloudflare.com/oauth2/token"
        const val REVOKE_ENDPOINT = "https://dash.cloudflare.com/oauth2/revoke"
    }
    override fun post(endpoint: String, form: String): ByteArray {
        if (endpoint !in setOf(CloudflareOAuthHttp.TOKEN_ENDPOINT, CloudflareOAuthHttp.REVOKE_ENDPOINT)) {
            throw Refusal("AUTHORITY", "The credential endpoint is not the registered provider.")
        }
        val body = form.toByteArray(Charsets.UTF_8)
        if (body.size > 64 * 1024) throw Refusal("SIZE", "The credential request exceeds its admitted size.")
        val connection = URI(endpoint).toURL().openConnection() as HttpsURLConnection
        val timer = Executors.newSingleThreadScheduledExecutor()
        val deadline = timer.schedule({ connection.disconnect() }, 30, TimeUnit.SECONDS)
        try {
            connection.instanceFollowRedirects = false
            connection.requestMethod = "POST"
            connection.connectTimeout = 15_000; connection.readTimeout = 15_000
            connection.useCaches = false; connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
            connection.setRequestProperty("Accept", "application/json")
            connection.setRequestProperty("Accept-Encoding", "identity")
            connection.setFixedLengthStreamingMode(body.size)
            connection.outputStream.use { it.write(body) }
            if (connection.responseCode !in 200..299) {
                throw Refusal("OAUTH_PROVIDER", "Cloudflare did not confirm the credential request.")
            }
            if (connection.contentLengthLong > 64 * 1024 || connection.getHeaderField("Content-Encoding")?.let { it != "identity" } == true) {
                throw Refusal("OAUTH_RESPONSE", "The complete credential response exceeded its admitted form.")
            }
            val bytes = ByteArrayOutputStream()
            connection.inputStream.use { input ->
                val buffer = ByteArray(4096)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    if (bytes.size() + count > 64 * 1024) throw Refusal("OAUTH_RESPONSE", "The credential response exceeded its admitted size.")
                    bytes.write(buffer, 0, count)
                }
                buffer.fill(0)
            }
            if (connection.contentLengthLong >= 0 && connection.contentLengthLong != bytes.size().toLong()) {
                throw Refusal("OAUTH_RESPONSE", "The complete credential response did not arrive.")
            }
            return bytes.toByteArray()
        } catch (e: Refusal) { throw e }
        catch (_: Exception) { throw Refusal("OAUTH_NETWORK", "The credential request is unconfirmed; saved custody has been kept.") }
        finally { body.fill(0); deadline.cancel(false); connection.disconnect(); timer.shutdownNow() }
    }
}
