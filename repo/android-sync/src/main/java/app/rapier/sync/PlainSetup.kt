package app.rapier.sync

import java.io.File
import org.json.JSONObject

object PlainPlaces {
    const val CUSTODY = "plain-custody"
    fun secretName(id: String) = "plain-$id"

    fun keyRecord(place: PlainDestination, fields: Map<String, String>): ByteArray =
        JSONObject().put("schema", 2).put("plain", place.service).put("id", place.id).put("account", place.account)
            .put("folder", place.folder).put("key", JSONObject(fields)).toString().toByteArray(Charsets.UTF_8)
    private fun key(record: ByteArray?, place: PlainDestination): JSONObject {
        val refused = Refusal("AUTH", "Set up ${label(place.service)} again in Rapier Sync: the key was not found.")
        val root = try { JSONObject(String(record ?: throw refused, Charsets.UTF_8)) } catch (_: Refusal) { throw refused } catch (_: Exception) { throw refused }
        if (root.optInt("schema") != 2 || root.optString("plain") != place.service || root.optString("id") != place.id ||
            root.optString("account") != place.account || root.optString("folder") != place.folder) throw refused
        return root.optJSONObject("key") ?: throw refused
    }
    fun keyCoordinates(place: PlainDestination, slot: CredentialSlot): Map<String, String> {
        val out = linkedMapOf<String, String>()
        when (place.service) {
            "webdav" -> {
                place.account.takeIf { it.isNotEmpty() }?.let { out["endpoint"] = it }
                val raw = slot.read()
                if (raw != null) {
                    try {
                        JSONObject(String(raw, Charsets.UTF_8)).optJSONObject("key")?.optString("username", "")?.takeIf { it.isNotEmpty() }?.let { out["username"] = it }
                    } catch (_: Exception) {} finally { raw.fill(0) }
                }
            }
            "s3" -> {
                val parts = place.account.split(' ')
                parts.getOrNull(0)?.takeIf { it.isNotEmpty() }?.let { out["endpoint"] = it }
                parts.getOrNull(1)?.takeIf { it.isNotEmpty() }?.let { out["bucket"] = it }
                parts.getOrNull(2)?.takeIf { it.isNotEmpty() }?.let { out["region"] = it }
            }
            "r2" -> {
                val parts = place.account.split(' ')
                parts.getOrNull(0)?.takeIf { it.isNotEmpty() }?.let { out["accountId"] = it }
                parts.getOrNull(1)?.takeIf { it.isNotEmpty() }?.let { out["jurisdiction"] = it }
                parts.getOrNull(2)?.takeIf { it.isNotEmpty() }?.let { out["bucket"] = it }
            }
        }
        return out
    }

    fun replaceKey(
        destinations: PlainDestinations,
        destinationId: String,
        account: String,
        fields: Map<String, String>,
        store: PlainStore,
        slot: CredentialSlot,
    ): PlainDestination {
        val place = destinations.resolve(destinationId)
        if (place.service !in setOf("webdav", "s3", "r2")) throw Refusal("CAPABILITY", "Only WebDAV, S3, and R2 keys can be replaced here.")
        if (place.marker.isEmpty()) throw Refusal("DESTINATION", "Sync once before replacing storage settings.")
        if (place.account != account) throw Refusal("AUTHORITY", "Forget this destination before choosing another server or bucket.")
        val candidate = keyRecord(place, fields)
        try {
            if (place.service == "webdav") webDavCredential(candidate, place) else s3Key(candidate, place)
        } finally { candidate.fill(0) }
        PlainMarkers.check(store, place.marker)
        store.connect()
        synchronized(slot.monitor) {
            val bytes = keyRecord(place, fields)
            try {
                slot.write(bytes)
                val saved = slot.read()
                try {
                    if (saved == null || !saved.contentEquals(bytes)) throw Refusal("STORAGE", "The replacement key was not committed.")
                } finally { saved?.fill(0) }
            } finally { bytes.fill(0) }
        }
        return place
    }

    fun sealKey(place: PlainDestination, fields: Map<String, String>, slot: CredentialSlot, alreadyApproved: Boolean) = synchronized(slot.monitor) {
        val principal = when (place.service) {
            "webdav" -> "username"
            "s3", "r2" -> "accessKeyId"
            else -> throw Refusal("AUTHORITY", "This destination does not use a typed key.")
        }
        val previous = slot.read()
        try {
            if (previous == null && alreadyApproved) throw Refusal("AUTH", "Forget this destination before setting up its missing key again.")
            if (previous != null && key(previous, place).opt(principal) != fields[principal])
                throw Refusal("AUTHORITY", "Forget this destination before choosing another account or access key.")
            val bytes = keyRecord(place, fields)
            try {
                slot.write(bytes)
                val saved = slot.read()
                try {
                    if (saved == null || !saved.contentEquals(bytes)) throw Refusal("STORAGE", "The approved key was not committed.")
                } finally { saved?.fill(0) }
            } finally { bytes.fill(0) }
        } finally { previous?.fill(0) }
    }

    fun webDavCredential(record: ByteArray?, place: PlainDestination): WebDavCredential = key(record, place).let { WebDavCredential.of(it.optString("username"), it.optString("password")) }
    fun s3Key(record: ByteArray?, place: PlainDestination): S3Key = key(record, place).let { S3Key(it.optString("accessKeyId"), it.optString("secretAccessKey")) }

    fun label(service: String) = when (service) { "cloudflare" -> "Cloudflare"; "icloud" -> "iCloud"; "github" -> "GitHub"; "dropbox" -> "Dropbox"; "drive" -> "Google Drive"; "onedrive" -> "OneDrive"; "webdav" -> "WebDAV"; "s3" -> "S3-compatible storage"; "r2" -> "Cloudflare R2"; "workspace" -> "Cloudflare workspace"; else -> service }

    fun open(place: PlainDestination, secret: (String) -> ByteArray?, bearer: (PlainDestination) -> String, exchange: Exchange, approvedFolderId: String? = null): PlainStore = when (place.service) {
        "webdav" -> WebDavPlainStore(place.account, place.folder, { secret(secretName(place.id)).let { r -> try { webDavCredential(r, place) } finally { r?.fill(0) } } }, exchange)
        "s3" -> place.account.split(' ').let { (endpoint, bucket, region) -> S3PlainStore(endpoint, bucket, region, place.folder, { secret(secretName(place.id)).let { r -> try { s3Key(r, place) } finally { r?.fill(0) } } }, exchange) }
        "r2" -> place.account.split(' ').let { (account, jurisdiction, bucket) -> S3PlainStore(S3PlainStore.r2Endpoint(account, jurisdiction), bucket, "auto", place.folder, { secret(secretName(place.id)).let { r -> try { s3Key(r, place) } finally { r?.fill(0) } } }, exchange) }
        "dropbox" -> DropboxPlainStore(place.folder, { bearer(place) }, exchange, approvedFolderId)
        "drive" -> DrivePlainStore(place.folder, { bearer(place) }, exchange, approvedFolderId)
        "onedrive" -> OneDrivePlainStore(place.folder, { bearer(place) }, exchange, approvedFolderId)
        else -> throw Refusal("STORAGE", "An approved sync record is damaged. It was kept for review.")
    }

    fun keyAccount(service: String, fields: Map<String, String>): String = when (service) {
        "webdav" -> fields["endpoint"].orEmpty().trim().let { if (it.endsWith("/")) it else "$it/" }
        "s3" -> listOf(fields["endpoint"].orEmpty().trim().trimEnd('/'), fields["bucket"].orEmpty().trim(), fields["region"].orEmpty().trim().lowercase()).joinToString(" ")
        "r2" -> listOf(fields["accountId"].orEmpty().trim().lowercase(), fields["jurisdiction"].orEmpty().ifBlank { "default" }, fields["bucket"].orEmpty().trim()).joinToString(" ")
        else -> throw Refusal("AUTHORITY", "Choose a service and a folder to sync.")
    }
    fun keyFields(service: String, fields: Map<String, String>): Map<String, String> = when (service) {
        "webdav" -> mapOf("username" to fields["username"].orEmpty().trim(), "password" to fields["password"].orEmpty())
        "s3", "r2" -> mapOf("accessKeyId" to fields["accessKeyId"].orEmpty().trim(), "secretAccessKey" to fields["secretAccessKey"].orEmpty().trim())
        else -> throw Refusal("AUTHORITY", "Choose a service and a folder to sync.")
    }

    fun approve(destinations: PlainDestinations, service: String, account: String, folder: String, notPrivateAcknowledged: Boolean,
        store: PlainStore, seal: ((String, Boolean) -> Unit)? = null): String {
        plainFolder(folder)
        if (!notPrivateAcknowledged) throw Refusal("CONSENT", "Confirm this folder before choosing it.")
        val prior = destinations.approved().firstOrNull { it.service == service && it.account == account && it.folder == folder }
        val marker = PlainMarkers.bind(store, prior?.marker)
        store.connect()
        return destinations.approve(service, account, folder, conditionalWritesChecked = true, notPrivateAcknowledged = true, marker = marker, prepare = seal)
    }
}

class PlainSignIn<D : OAuthDestination>(private val service: OAuthService<D>, private val base: File, private val box: (String) -> CredentialSlot,
    private val http: ProviderOAuth, durability: FileDurability = Durable.JVM, private val folderOf: (String, String, () -> String) -> String) {
    private val custody = DestinationStore(File(base, PlainPlaces.CUSTODY), durability)
    private val setup = ProviderSetup(service, box("${service.id}-plain-route"),
        { id -> ProviderAccount(service, id, box("${service.id}-plain-$id"), http) }, custody) { id, bearer -> folderOf(id, folder(id), bearer) }
    private fun folder(id: String): String {
        val bytes = box("${service.id}-plain-folder-$id").read() ?: throw Refusal("OAUTH_STATE", "Start the ${service.label} sign-in again.")
        try { return String(bytes, Charsets.UTF_8).also { plainFolder(it) } } finally { bytes.fill(0) }
    }
    fun begin(folder: String, registration: ProviderRegistration, consent: Boolean, id: String = Durable.random()): Pair<String, java.net.URI> {
        plainFolder(folder)
        box("${service.id}-plain-folder-$id").write(folder.toByteArray(Charsets.UTF_8))
        return id to setup.begin(id, registration, consent)
    }
    fun complete(callback: java.net.URI): String? = try { custody.resolve(setup.complete(callback)).custody } catch (error: Refusal) { if (error.code == "OAUTH_STATE") null else throw error }
    fun status(id: String): ProviderSetupStatus = setup.status(id)
    internal fun unfinished(approved: Collection<String>): List<Unfinished> = (listOfNotNull(setup.routeCustody()) + approved).distinct().mapNotNull { id ->
        val state = try { setup.status(id) } catch (_: Exception) { return@mapNotNull Unfinished(service.id, id, UnfinishedKind.SIGN_IN) }
        PlainRecovery.kind(state.custody.phase, state.recoveryRequired)?.let { Unfinished(service.id, id, it, try { folder(id) } catch (_: Refusal) { null }) }
    }
    fun sealedFolder(id: String): String? = try { folder(id) } catch (_: Refusal) { null }
    fun forget(id: String): CredentialForget = setup.forget(id).also { if (it.localRemoved) box("${service.id}-plain-folder-$id").remove() }
    private fun enrolled(id: String): D = custody.current().filterIsInstance(service.type).singleOrNull { it.custody == id }
        ?: throw Refusal("AUTH", "Sign in to ${service.label} again in Rapier Sync.")
    fun folderId(id: String): String = enrolled(id).folderId
    fun bearer(id: String): String = ProviderAccount(service, id, box("${service.id}-plain-$id"), http).bearer(enrolled(id))
}

internal fun plainSignIn(service: String, base: File, slot: (String) -> CredentialSlot, durability: FileDurability = Durable.JVM): PlainSignIn<*> = when (service) {
    "dropbox" -> PlainSignIn(OAuthServices.DROPBOX, base, slot, ProviderOAuthHttp(OAuthServices.DROPBOX), durability) { _, folder, bearer -> DropboxPlainStore(folder, bearer, SocketExchange()).use { it.place() } }
    "onedrive" -> PlainSignIn(OAuthServices.ONEDRIVE, base, slot, ProviderOAuthHttp(OAuthServices.ONEDRIVE), durability) { _, folder, bearer -> OneDrivePlainStore(folder, bearer, SocketExchange()).use { it.place() } }
    else -> throw Refusal("AUTHORITY", "Sign in supports Dropbox, Google Drive or OneDrive only.")
}
