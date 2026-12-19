package app.rapier.sync

import android.app.Application
import android.app.PendingIntent
import android.content.Intent
import com.google.android.gms.auth.api.identity.AuthorizationClient
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.AuthorizationResult
import com.google.android.gms.auth.api.identity.RevokeAccessRequest
import com.google.android.gms.tasks.Tasks
import java.io.File
import java.lang.reflect.Proxy
import java.util.concurrent.Executors
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = Application::class)
class GoogleDriveAuthorizationTest {
    private fun grant(access: String = "fixture-access", scopes: List<String> = listOf(GoogleDriveAuthorization.SCOPE), resolution: PendingIntent? = null) =
        AuthorizationResult(null, access, null, scopes, null, resolution, null)

    private class World : AutoCloseable {
        val root = File(RuntimeEnvironment.getApplication().noBackupFilesDir, "native-google-${Durable.random()}").also { it.mkdirs() }
        val monitor = Any()
        val requests = mutableListOf<AuthorizationRequest>()
        val revokes = mutableListOf<RevokeAccessRequest>()
        var answer: AuthorizationResult? = null
        var callback: AuthorizationResult? = null
        var decoded = 0
        var users = 0
        var reads = 0
        var folders = 0
        var user = DriveGoogleUser("permission-fixture", "person@example.test")
        var folderFailure = false
        var revokeFailure = false
        var failWrite = false
        var issuedBeforeIdentity = false
        fun file(name: String) = File(root, name)
        fun slot(name: String) = object : CredentialSlot {
            override val monitor = this@World.monitor
            override fun read(): ByteArray? { reads++; return file(name).takeIf { it.exists() }?.readBytes() }
            override fun write(bytes: ByteArray) {
                if (failWrite) throw Refusal("STORAGE", "fixture write failure")
                Durable.JVM.write(file(name), bytes)
            }
            override fun remove() { file(name).delete(); Durable.JVM.syncDirectory(root) }
        }
        fun row(id: String) = JSONObject(file("drive-native-$id").readText())
        val client = Proxy.newProxyInstance(AuthorizationClient::class.java.classLoader, arrayOf(AuthorizationClient::class.java)) { _, method, args ->
            when (method.name) {
                "authorize" -> { requests.add(args!![0] as AuthorizationRequest); Tasks.forResult(answer!!) }
                "getAuthorizationResultFromIntent" -> { decoded++; callback!! }
                "revokeAccess" -> {
                    revokes.add(args!![0] as RevokeAccessRequest)
                    if (revokeFailure) Tasks.forException<Void>(IllegalStateException("fixture revoke failure")) else Tasks.forResult<Void>(null)
                }
                else -> throw AssertionError("Unexpected Google client call: ${method.name}")
            }
        } as AuthorizationClient
        fun owner() = GoogleDriveAuthorization(client, ::slot, { access ->
            users++
            assertEquals("fixture-access", access)
            val pending = file("drive-native-route").takeIf { it.exists() }?.let { JSONObject(it.readText()).getString("id") }
            if (pending != null && row(pending).getString("phase") == "issued") {
                assertEquals(access, row(pending).getString("token")); issuedBeforeIdentity = true
            }
            user
        }) { folder, bearer ->
            folders++
            assertEquals("Chosen folder", folder); assertEquals("fixture-access", bearer())
            if (folderFailure) throw Refusal("HTTP", "fixture folder failure")
            "folder-fixture"
        }
        override fun close() { root.deleteRecursively() }
    }
    private fun work(body: () -> Unit) {
        val worker = Executors.newSingleThreadExecutor()
        try { worker.submit { body() }.get(30, TimeUnit.SECONDS) }
        catch (error: ExecutionException) { throw error.cause!! }
        finally { worker.shutdownNow() }
    }
    @Test fun revokedTransferWaitingForTheRouteReadsNoCredentialAndStartsNoAuthorization() {
        World().use { world ->
            val owner = world.owner()
            val entitled = java.util.concurrent.atomic.AtomicBoolean(true)
            val entered = java.util.concurrent.CountDownLatch(1)
            val failure = java.util.concurrent.atomic.AtomicReference<Throwable?>()
            val caller = Thread {
                try {
                    CredentialAdmission.withAdmission({
                        if (!entitled.get()) throw Refusal("PRO_REQUIRED", "fixture revoked")
                        entered.countDown()
                    }) { owner.bearer("1".repeat(32)) }
                } catch (error: Throwable) { failure.set(error) }
            }
            synchronized(world.monitor) {
                caller.start(); assertTrue(entered.await(5, TimeUnit.SECONDS)); entitled.set(false)
            }
            caller.join(5000); assertFalse(caller.isAlive)
            assertEquals("PRO_REQUIRED", (failure.get() as? Refusal)?.code)
            assertEquals(0, world.reads); assertTrue(world.requests.isEmpty())
        }
    }
    private fun refused(code: String, body: () -> Unit) {
        assertEquals(code, assertThrows(Refusal::class.java, body).code)
    }
    private fun resolution(): PendingIntent = PendingIntent.getActivity(RuntimeEnvironment.getApplication(), 7,
        Intent(RuntimeEnvironment.getApplication(), ProviderSetupActivity::class.java), PendingIntent.FLAG_IMMUTABLE)

    @Test fun nativeResolutionSurvivesOwnerRecreationAndIsConsumedOnce() = work {
        World().use { w ->
            w.answer = grant(resolution = resolution()); w.callback = grant()
            val step = w.owner().begin("Chosen folder", true)
            assertNotNull(step.resolution); assertEquals("waiting", w.row(step.custody).getString("phase"))
            val request = w.requests.single()
            assertEquals(listOf(GoogleDriveAuthorization.SCOPE), request.requestedScopes.map { it.scopeUri })
            assertTrue(request.optOutIncludingGrantedScopes); assertFalse(request.isOfflineAccessRequested)
            assertNull(request.serverClientId); assertNull(request.account)
            w.owner().complete(step.custody, Intent())
            assertEquals(1, w.decoded); assertTrue(w.issuedBeforeIdentity)
            assertEquals("enrolled", w.row(step.custody).getString("phase"))
            assertFalse(w.row(step.custody).has("token"))
            assertEquals("folder-fixture", w.owner().folderId(step.custody))
            refused("OAUTH_STATE") { w.owner().complete(step.custody, grant()) }
            assertEquals(1, w.users); assertEquals(1, w.folders)
            w.owner().approved(step.custody)
            assertFalse(w.file("drive-native-route").exists())
        }
    }
    @Test fun issuedGrantSurvivesFailedEnrollmentAndRestartsWithoutAnotherAuthorization() = work {
        World().use { w ->
            w.answer = grant(); w.folderFailure = true
            refused("HTTP") { w.owner().begin("Chosen folder", true) }
            val id = JSONObject(w.file("drive-native-route").readText()).getString("id")
            assertTrue(w.issuedBeforeIdentity); assertEquals("issued", w.row(id).getString("phase"))
            w.folderFailure = false
            assertEquals(id, w.owner().begin("Chosen folder", true).custody)
            assertEquals(1, w.requests.size); assertEquals(2, w.folders)
            assertEquals("enrolled", w.row(id).getString("phase"))
        }
    }
    @Test fun renewalBindsBothGoogleAccountIdentifiersBeforeTransfer() = work {
        World().use { w ->
            w.answer = grant()
            val id = w.owner().begin("Chosen folder", true).custody
            w.owner().approved(id)
            assertEquals("fixture-access", w.owner().bearer(id))
            assertEquals("person@example.test", w.requests.last().account!!.name)
            assertEquals("com.google", w.requests.last().account!!.type)
            for (other in listOf(DriveGoogleUser("other", "person@example.test"), DriveGoogleUser("permission-fixture", "other@example.test"))) {
                w.user = other
                refused("AUTHORITY") { w.owner().bearer(id) }
            }
            assertEquals(1, w.folders)
        }
    }
    @Test fun cancelAndWrongScopeNeverEnrollAndOldResultsCannotReturn() = work {
        World().use { w ->
            w.answer = grant(resolution = resolution())
            val id = w.owner().begin("Chosen folder", true).custody
            refused("SCOPE") { w.owner().complete(id, grant(scopes = listOf("https://www.googleapis.com/auth/drive"))) }
            assertEquals(0, w.users); assertEquals(0, w.folders)
            w.owner().cancel(id)
            val next = w.owner().begin("Chosen folder", true).custody
            assertNotEquals(id, next)
            refused("OAUTH_STATE") { w.owner().complete(id, grant()) }
            assertEquals("waiting", w.row(next).getString("phase"))
        }
    }
    @Test fun revokeFailureFencesCachedAndRecreatedOwnersUntilConfirmedCleanup() = work {
        World().use { w ->
            w.answer = grant()
            val cached = w.owner(); val id = cached.begin("Chosen folder", true).custody
            w.revokeFailure = true
            refused("AUTH") { w.owner().forget(id) }
            assertEquals("revoking", w.row(id).getString("phase"))
            refused("OAUTH_CUSTODY") { cached.bearer(id) }
            refused("OAUTH_CUSTODY") { w.owner().bearer(id) }
            assertEquals(1, w.requests.size)
            w.revokeFailure = false
            val forgotten = w.owner().forget(id)
            assertTrue(forgotten.revoked); assertTrue(forgotten.localRemoved)
            assertFalse(w.file("drive-native-route").exists()); assertFalse(w.file("drive-native-$id").exists())
            assertEquals(listOf(GoogleDriveAuthorization.SCOPE), w.revokes.last().scopes.map { it.scopeUri })
            assertEquals("person@example.test", w.revokes.last().account.name)
            refused("AUTH") { cached.bearer(id) }
        }
    }
    @Test fun failedDurableStopStillFencesOtherOwnersInThisProcess() = work {
        World().use { w ->
            w.answer = grant()
            val cached = w.owner(); val id = cached.begin("Chosen folder", true).custody
            w.failWrite = true
            refused("STORAGE") { w.owner().forget(id) }
            refused("OAUTH_CUSTODY") { cached.bearer(id) }
            refused("OAUTH_CUSTODY") { w.owner().bearer(id) }
            assertTrue(w.revokes.isEmpty())
            w.failWrite = false
            assertTrue(w.owner().forget(id).localRemoved)
        }
    }
    @Test fun storageFailureBeforeGrantPersistenceNeverContactsDrive() = work {
        World().use { w ->
            w.answer = grant(resolution = resolution())
            val id = w.owner().begin("Chosen folder", true).custody
            w.failWrite = true
            refused("STORAGE") { w.owner().complete(id, grant()) }
            assertEquals(0, w.users); assertEquals(0, w.folders)
            assertEquals("waiting", w.row(id).getString("phase"))
        }
    }
    @Test fun forgettingOneFolderKeepsAnotherCustodyOnTheSameGoogleAccount() = work {
        World().use { w ->
            w.answer = grant()
            val first = w.owner().begin("Chosen folder", true).custody
            w.owner().approved(first)
            val second = w.owner().begin("Chosen folder", true).custody
            w.owner().approved(second)
            val forgotten = w.owner().forget(first, listOf(second))
            assertTrue(forgotten.localRemoved); assertFalse(forgotten.providerActionRequired); assertFalse(forgotten.revoked)
            assertTrue(w.revokes.isEmpty())
            refused("AUTH") { w.owner().bearer(first) }
            assertEquals("fixture-access", w.owner().bearer(second))
            assertTrue(w.owner().forget(second).revoked)
            assertEquals(1, w.revokes.size)
        }
    }
}
