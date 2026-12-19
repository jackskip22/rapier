package app.rapier.sync

import android.accounts.Account
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import com.google.android.gms.auth.api.identity.AuthorizationClient
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.AuthorizationResult
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.auth.api.identity.RevokeAccessRequest
import com.google.android.gms.common.api.Scope
import com.google.android.gms.tasks.Task
import com.google.android.gms.tasks.Tasks
import java.io.ByteArrayOutputStream
import java.security.MessageDigest
import java.util.IdentityHashMap
import java.util.concurrent.TimeUnit
import org.json.JSONObject

internal data class DriveGoogleUser(val permissionId: String, val email: String)
internal data class DriveAuthorizationStep(val custody: String, val resolution: PendingIntent? = null)

internal class GoogleDriveAuthorization(
    private val client: AuthorizationClient,
    private val slot: (String) -> CredentialSlot,
    private val who: (String) -> DriveGoogleUser,
    private val folderOf: (String, () -> String) -> String,
) {
    companion object {
        const val SCOPE = "https://www.googleapis.com/auth/drive.file"
        private val stopped = IdentityHashMap<Any, MutableSet<String>>()
    }
    private val route = slot("drive-native-route")
    private val tokens = mutableMapOf<String, String>()
    private fun accountSlot(id: String): CredentialSlot {
        if (!SyncPolicy.opaqueId.matches(id)) throw Refusal("AUTHORITY", "Choose the Google Drive sign-in started here.")
        return slot("drive-native-$id").also {
            if (it.monitor !== route.monitor) throw Refusal("AUTHORITY", "Google Drive custody must share one store.")
        }
    }
    private fun admit(id: String) {
        if (synchronized(stopped) { stopped[route.monitor]?.contains(id) == true })
            throw Refusal("OAUTH_CUSTODY", "Finish forgetting this Google Drive sign-in before transfer.")
    }
    private fun read(store: CredentialSlot): JSONObject? {
        val bytes = store.read() ?: return null
        try {
            if (bytes.size > 65536) throw IllegalArgumentException()
            return JSONObject(String(bytes, Charsets.UTF_8)).also { if (it.optInt("schema") != 1) throw IllegalArgumentException() }
        } catch (_: Exception) { throw Refusal("CREDENTIAL", "Google Drive sign-in could not be read; it was kept.") }
        finally { bytes.fill(0) }
    }
    private fun write(store: CredentialSlot, record: JSONObject) {
        val bytes = record.toString().toByteArray(Charsets.UTF_8)
        try {
            store.write(bytes)
            val saved = store.read()
            try { if (saved == null || !MessageDigest.isEqual(saved, bytes)) throw Refusal("STORAGE", "Google Drive sign-in was not saved.") }
            finally { saved?.fill(0) }
        } finally { bytes.fill(0) }
    }
    private fun remove(store: CredentialSlot) {
        store.remove()
        val left = store.read()
        if (left != null) { left.fill(0); throw Refusal("STORAGE", "Google Drive sign-in was not removed.") }
    }
    private fun record(id: String): JSONObject = (read(accountSlot(id)) ?: throw Refusal("AUTH", "Sign in to Google Drive again.")).also {
        if (it.optString("id") != id || it.optString("phase") !in setOf("waiting", "issued", "enrolled", "revoking")) throw Refusal("CREDENTIAL", "Google Drive sign-in could not be read; it was kept.")
        plainFolder(it.optString("folder"))
    }
    private fun pending(id: String) {
        if (read(route)?.optString("id") != id) throw Refusal("OAUTH_STATE", "This Google Drive sign-in is no longer waiting.")
    }
    private fun request(email: String? = null) = AuthorizationRequest.builder()
        .setRequestedScopes(listOf(Scope(SCOPE))).setOptOutIncludingGrantedScopes(true)
        .also { if (email != null) it.setAccount(Account(email, "com.google")) }.build()
    private fun <T> await(task: Task<T>): T = try { Tasks.await(task, 60, TimeUnit.SECONDS) }
        catch (_: Exception) { throw Refusal("AUTH", "Google Drive authorization did not finish. Try again.") }
    private fun token(result: AuthorizationResult): String {
        if (result.hasResolution()) throw Refusal("AUTH", "Sign in to Google Drive again.")
        if (result.grantedScopes.toSet() != setOf(SCOPE)) throw Refusal("SCOPE", "Google Drive file access was not granted.")
        return result.accessToken?.takeIf { it.isNotEmpty() && it.length <= 32768 && it.all { c -> c in '!'..'~' } }
            ?: throw Refusal("AUTH", "Google Drive returned no usable access token.")
    }
    private fun user(access: String): DriveGoogleUser = who(access).also {
        if (!Regex("[A-Za-z0-9_-]{1,255}").matches(it.permissionId) || it.email.length !in 3..320 ||
            !it.email.contains('@') || it.email.any { c -> c <= ' ' || c == '\u007f' }) throw Refusal("AUTHORITY", "Google Drive did not identify this account.")
    }

    fun begin(folder: String, consent: Boolean): DriveAuthorizationStep = synchronized(route.monitor) {
        plainFolder(folder)
        if (!consent) throw Refusal("CONSENT", "Confirm that anyone with access can read these files.")
        val prior = read(route)?.optString("id")
        val id = prior ?: Durable.random()
        admit(id)
        val row = if (prior == null) JSONObject().put("schema", 1).put("id", id).put("folder", folder).put("phase", "waiting") else record(id)
        if (row.getString("folder") != folder || row.getString("phase") == "revoking") throw Refusal("OAUTH_CUSTODY", "Finish or forget the pending Google Drive sign-in.")
        if (prior == null) {
            write(accountSlot(id), row)
            write(route, JSONObject().put("schema", 1).put("id", id))
        }
        if (row.getString("phase") == "enrolled") return@synchronized DriveAuthorizationStep(id)
        if (row.getString("phase") == "issued") { enroll(id, row); return@synchronized DriveAuthorizationStep(id) }
        val result = await(client.authorize(request()))
        if (result.hasResolution()) return@synchronized DriveAuthorizationStep(id, result.pendingIntent
            ?: throw Refusal("AUTH", "Google Drive sign-in could not open."))
        complete(id, result)
        DriveAuthorizationStep(id)
    }
    fun complete(id: String, result: AuthorizationResult) = synchronized(route.monitor) {
        admit(id)
        pending(id)
        val row = record(id)
        if (row.getString("phase") != "waiting") throw Refusal("OAUTH_STATE", "This Google Drive return was already used.")
        row.put("phase", "issued").put("token", token(result))
        write(accountSlot(id), row)
        enroll(id, row)
    }
    fun complete(id: String, intent: Intent) = complete(id, client.getAuthorizationResultFromIntent(intent))
    private fun enroll(id: String, row: JSONObject) {
        val access = row.getString("token")
        val user = user(access)
        if (row.has("permission") && (row.getString("permission") != user.permissionId || row.getString("email") != user.email))
            throw Refusal("AUTHORITY", "Google Drive returned a different account.")
        row.put("email", user.email).put("permission", user.permissionId)
        write(accountSlot(id), row)
        val folderId = folderOf(row.getString("folder")) { access }
        if (!Regex("[A-Za-z0-9_-]{1,256}").matches(folderId)) throw Refusal("AUTHORITY", "Google Drive did not identify this folder.")
        row.put("phase", "enrolled").put("folderId", folderId).remove("token")
        write(accountSlot(id), row)
        tokens[id] = access
    }
    fun folder(id: String): String = synchronized(route.monitor) { record(id).getString("folder") }
    fun folderId(id: String): String = synchronized(route.monitor) {
        val row = record(id)
        if (row.getString("phase") != "enrolled") throw Refusal("AUTH", "Finish the Google Drive sign-in.")
        row.getString("folderId")
    }
    fun bearer(id: String): String = synchronized(route.monitor) {
        CredentialAdmission.check()
        admit(id)
        val row = record(id)
        if (row.getString("phase") != "enrolled") throw Refusal("AUTH", "Finish the Google Drive sign-in.")
        tokens[id]?.let { return@synchronized it }
        CredentialAdmission.check()
        val access = token(await(client.authorize(request(row.getString("email")))))
        val user = user(access)
        if (user.permissionId != row.getString("permission") || user.email != row.getString("email")) throw Refusal("AUTHORITY", "Google Drive returned a different account.")
        tokens[id] = access
        access
    }
    fun unfinished(approved: Collection<String>): List<Unfinished> = synchronized(route.monitor) {
        val waiting = try { read(route)?.optString("id")?.takeIf { it.isNotEmpty() } } catch (_: Refusal) { null }
        (listOfNotNull(waiting) + approved).distinct().mapNotNull { id ->
            val row = try { read(accountSlot(id)) } catch (_: Refusal) { return@mapNotNull Unfinished("drive", id, UnfinishedKind.SIGN_IN) } ?: return@mapNotNull null
            PlainRecovery.driveKind(row.optString("phase"))?.let { Unfinished("drive", id, it, row.optString("folder").ifEmpty { null }) }
        }
    }
    fun approved(id: String) = synchronized(route.monitor) { pending(id); folderId(id); remove(route) }
    fun cancel(id: String) = synchronized(route.monitor) {
        pending(id)
        if (read(accountSlot(id))?.optString("phase")?.let { it != "waiting" } == true)
            throw Refusal("OAUTH_CUSTODY", "The Google Drive grant is kept for recovery.")
        remove(accountSlot(id)); remove(route)
    }
    fun forget(id: String, retainedCustodies: Collection<String> = emptyList()): CredentialForget = synchronized(route.monitor) {
        tokens.remove(id)
        synchronized(stopped) { stopped.getOrPut(route.monitor) { mutableSetOf() }.add(id) }
        val row = read(accountSlot(id))?.let { record(id) }
        if (row == null) {
            if (read(route)?.optString("id") == id) remove(route)
            return@synchronized CredentialForget(false, 0, true, true)
        }
        row.put("phase", "revoking"); write(accountSlot(id), row)
        val email = row.optString("email")
        val retained = email.isNotEmpty() && retainedCustodies.filter { it != id }.any { other ->
            val saved = record(other)
            saved.getString("phase") == "enrolled" && saved.optString("email") == email &&
                saved.optString("permission") == row.optString("permission")
        }
        if (email.isNotEmpty() && !retained) await(client.revokeAccess(RevokeAccessRequest.builder()
            .setAccount(Account(email, "com.google")).setScopes(listOf(Scope(SCOPE))).build()))
        remove(accountSlot(id))
        if (read(route)?.optString("id") == id) remove(route)
        synchronized(stopped) { stopped[route.monitor]?.let { it.remove(id); if (it.isEmpty()) stopped.remove(route.monitor) } }
        CredentialForget(email.isNotEmpty() && !retained, 0, email.isEmpty(), true)
    }
}

internal fun googleDriveAuthorization(context: Context, slot: (String) -> CredentialSlot): GoogleDriveAuthorization =
    GoogleDriveAuthorization(Identity.getAuthorizationClient(context), slot, ::driveGoogleUser) { folder, bearer ->
        DrivePlainStore(folder, bearer, SocketExchange()).use { it.place() }
    }

private fun driveGoogleUser(token: String): DriveGoogleUser {
    val exchange = SocketExchange()
    try {
        val bytes = ByteArrayOutputStream()
        val reply = exchange.send(Exchange.Request("GET", "https://www.googleapis.com/drive/v3/about?fields=user(permissionId,emailAddress)",
            listOf("Authorization" to "Bearer $token", "Accept" to "application/json"), null), bytes, 16384)
        if (reply.status != 200 || reply.count != bytes.size().toLong()) throw Refusal("AUTH", "Google Drive account could not be checked.")
        val user = JSONObject(bytes.toString("UTF-8")).getJSONObject("user")
        return DriveGoogleUser(user.getString("permissionId"), user.getString("emailAddress"))
    } finally { exchange.abort() }
}
