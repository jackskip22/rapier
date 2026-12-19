package app.rapier.sync

import org.json.JSONObject

internal data class SigningAnswer(val status: Int, val body: String?)

internal object SigningNoticeCheck {
    fun run(store: SigningNoticeStore, now: Long, ask: (url: String, token: String) -> SigningAnswer?): List<PendingSigning> {
        val signed = ArrayList<PendingSigning>()
        val done = store.notified()
        for (link in store.list().take(SigningNoticeStore.MAX)) {
            if (link.expiresAt <= now) { store.remove(link.id); continue }
            if (link.id in done) continue
            val answer = ask(link.origin.trimEnd('/') + "/signature/s/" + link.id, link.token) ?: continue
            when {
                answer.status == 404 || answer.status == 403 -> store.remove(link.id)
                answer.status in 200..299 && statusOf(answer.body) == "Signed" -> signed.add(link)
            }
        }
        return signed
    }
    private fun statusOf(body: String?) = try { JSONObject(body ?: "").optString("status") } catch (_: Exception) { "" }
}

internal object SigningNoticePolicy {
    val id = Regex("[A-Za-z0-9_-]{8,64}")
    private val providers = setOf("icloud", "onedrive", "cloudflare")
    private const val DOOR = "https://rapier.website"
    private const val MAX_AHEAD = 31L * 24 * 60 * 60 * 1000
    fun admit(id: String, provider: String, origin: String, token: String, filename: String, expiresAt: Long, now: Long): PendingSigning {
        fun refuse(): Nothing = throw Refusal("PROTOCOL", "The signing link is not valid. Nothing was kept.")
        if (!this.id.matches(id) || provider !in providers) refuse()
        val host = Regex("https://[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?").matches(origin)
        if (!host || (provider != "cloudflare" && origin != DOOR)) refuse()
        if (token.length !in 8..512 || token.any { it.code !in 0x21..0x7e }) refuse()
        if (filename.length > 256 || filename.any { it.isISOControl() }) refuse()
        if (expiresAt <= now || expiresAt > now + MAX_AHEAD) refuse()
        return PendingSigning(id, provider, origin, token, filename, expiresAt)
    }
}
