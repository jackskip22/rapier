package app.rapier.sync

import java.io.File
import java.io.OutputStream
import java.net.URI
import java.net.URLDecoder
import org.json.JSONObject

fun iCloudSignInCases(work: File): JSONObject {
    work.mkdirs()
    var checks = 0
    val cells = JSONObject()
    fun yes(value: Boolean, label: String) { check(value) { label }; checks++ }
    fun refuses(code: String, block: () -> Unit) {
        val got = try { block(); null } catch (error: Refusal) { error.code }
        yes(got == code, "Expected $code, got $got")
    }
    fun cell(name: String, block: () -> Unit) { val before = checks; block(); cells.put(name, checks - before) }
    class Slot(val name: String, override val monitor: Any = Any()) : CredentialSlot {
        private val file = File(work, name.replace('/', '_'))
        override fun read(): ByteArray? = file.takeIf { it.isFile }?.readBytes()
        override fun write(bytes: ByteArray) { Durable.JVM.write(file, bytes) }
        override fun remove() { file.delete() }
    }
    val slots = HashMap<String, Slot>()
    val slot: (String) -> CredentialSlot = { name -> slots.getOrPut(name) { Slot(name) } }
    val apple = "https://idmsa.apple.com/IDMSWebAuth/auth?oauth_token=fixture+token/1"
    class Sent(val method: String, val url: String, val headers: List<Pair<String, String>>)
    class CloudKit(var signInAddress: String = apple) : Exchange {
        val sent = mutableListOf<Sent>()
        override fun send(request: Exchange.Request, sink: OutputStream, maxBytes: Long): Exchange.Response {
            sent += Sent(request.method, request.url, request.headers)
            val uri = URI(request.url)
            val query = uri.rawQuery.orEmpty().split('&').associate { it.substringBefore('=') to it.substringAfter('=', "") }
            val origin = request.headers.firstOrNull { it.first.equals("Origin", ignoreCase = true) }?.second
            val (status, body) = when {
                origin != "https://rapier.website" -> 200 to JSONObject().put("serverErrorCode", "AUTHENTICATION_FAILED")
                uri.path.endsWith("/users/caller") && query["ckWebAuthToken"] == null ->
                    421 to JSONObject().put("serverErrorCode", "AUTHENTICATION_REQUIRED").put("redirectURL", signInAddress)
                uri.path.endsWith("/users/caller") -> 200 to JSONObject().put("userRecordName", "_fixtureuser")
                else -> 200 to JSONObject()
            }
            val bytes = body.toString().toByteArray(Charsets.UTF_8)
            sink.write(bytes)
            return Exchange.Response(status, mapOf("Content-Type" to "application/json"), bytes.size.toLong())
        }
        override fun abort() {}
    }
    val reg = ICloudRegistration("iCloud.website.rapier", "0".repeat(64), "production", URI("https://rapier.website/sync/icloud"))

    cell("every CloudKit call says Origin https://rapier.website") {
        val kit = CloudKit()
        val (custody, opened) = NativeICloud.beginPlain(work, "Rapier Notes", reg, consent = true, slot = slot, exchange = { kit })
        yes(SyncPolicy.opaqueId.matches(custody), "a custody id")
        yes(kit.sent.size == 1 && kit.sent.all { s -> s.headers.any { it == ("Origin" to "https://rapier.website") } }, "the sign-in start says Origin")
        yes(kit.sent[0].method == "GET" && kit.sent[0].url.startsWith("https://api.apple-cloudkit.com/database/1/iCloud.website.rapier/production/public/users/caller?ckAPIToken="), "it asks users/caller")
        yes(opened.toString().startsWith("https://rapier.website/sync/icloud-start#to="), "the browser opens rapier.website/sync/icloud-start: $opened")
        yes(URLDecoder.decode(opened.rawFragment.removePrefix("to="), "UTF-8").replace(" ", "+") == apple ||
            NativeICloud.decodePercent(opened.rawFragment.removePrefix("to=")) == apple, "carrying Apple's address exactly")
        val back = NativeICloud.completePlain(work, URI("https://rapier.website/sync/icloud?ckWebAuthToken=web%2Btoken%2F1"), reg, slot = slot, exchange = { kit })
        yes(back.first == custody && back.second == "Rapier Notes", "the return signs in to the same custody and folder")
        yes(kit.sent.size == 2 && kit.sent[1].headers.any { it == ("Origin" to "https://rapier.website") }, "the return's check says Origin")
        yes(kit.sent[1].url.contains("ckWebAuthToken=web%2Btoken%2F1"), "with the token exactly as Apple sent it")
    }
    cell("an address that is not Apple's sign-in is refused, before any browser opens") {
        refuses("OAUTH_RESPONSE") { NativeICloud.startPage("https://evil.example/IDMSWebAuth/auth") }
        refuses("OAUTH_RESPONSE") { NativeICloud.beginPlain(File(work, "evil"), "Rapier Notes", reg, consent = true, slot = slot, exchange = { CloudKit("https://evil.example/") }) }
        refuses("CONSENT") { NativeICloud.beginPlain(File(work, "no-consent"), "Rapier Notes", reg, consent = false, slot = slot, exchange = { CloudKit() }) }
    }
    cell("a return to another address than /sync/icloud is refused") {
        val kit = CloudKit()
        NativeICloud.beginPlain(File(work, "other"), "Rapier Notes", reg, consent = true, slot = slot, exchange = { kit })
        refuses("OAUTH_STATE") { NativeICloud.completePlain(File(work, "other"), URI("https://rapier.website/notes?ckWebAuthToken=web%2Btoken%2F1"), reg, slot = slot, exchange = { kit }) }
    }
    cell("forgetting an iCloud place says Apple's access is removed in the Apple Account, never revoked from here") {
        val kit = CloudKit()
        val (custody, _) = NativeICloud.beginPlain(File(work, "forget"), "Rapier Notes", reg, consent = true, slot = slot, exchange = { kit })
        val forgot = NativeICloud.forgetPlain(File(work, "forget"), custody, slot, durability = Durable.JVM)
        yes(forgot.localRemoved && !forgot.revoked && forgot.providerActionRequired && forgot.pendingTokens == 0, "local removal, nothing revoked, Apple Account step named")
    }
    return JSONObject().put("checks", checks).put("cells", cells)
}

fun main(args: Array<String>) {
    println(iCloudSignInCases(File(args.firstOrNull() ?: "build/icloud-signin")).toString())
}
