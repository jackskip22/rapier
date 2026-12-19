package app.rapier.sync

import android.os.Bundle
import android.os.IBinder
import android.os.ParcelFileDescriptor

object BuildConfig {
    const val VERSION_NAME = "0.2.0"
    const val DROPBOX_CLIENT_ID = ""
    const val DROPBOX_REDIRECT = ""
    const val ONEDRIVE_CLIENT_ID = ""
    const val ONEDRIVE_REDIRECT = ""
    const val ICLOUD_CONTAINER_ID = "iCloud.website.rapier"
    const val ICLOUD_ENVIRONMENT = "production"
    const val ICLOUD_API_TOKEN = ""
    const val ICLOUD_REDIRECT = ""
    var GITHUB_CLIENT_ID = ""
    var GITHUB_APP_SLUG = ""
    var GITHUB_APP_ID: Long = 0L
    var APPLICATION_ID = app.rapier.sync.SyncPolicy.COMPANION_PACKAGE
    var OUTBOX_ENABLED = false
    const val CLOUDFLARE_CLIENT_ID = ""
    const val CLOUDFLARE_REDIRECT = ""
    const val CLOUDFLARE_SCOPES = ""
}
object TestEffects { var privileged = 0 }
abstract class IRapierSync : IBinder {
    abstract fun negotiate(major: Int, minor: Int, requiredCapabilities: Array<out String>): Bundle
    abstract fun resume(major: Int, destinationId: String, controlId: String, generation: Long): Bundle
    abstract fun pause(major: Int, controlId: String, generation: Long): Bundle
    abstract fun authorize(major: Int, entitlement: IRapierPro?): Bundle
    abstract fun plainStatus(major: Int): Bundle
    abstract fun plainList(major: Int, destinationId: String, area: String): Bundle
    abstract fun plainGet(major: Int, destinationId: String, area: String, name: String): Bundle
    abstract fun plainPut(major: Int, destinationId: String, area: String, name: String, bytes: ParcelFileDescriptor, byteCount: Long, sha256: String, ifAbsent: Boolean, ifRev: String?): Bundle
    abstract fun plainRemove(major: Int, destinationId: String, area: String, name: String, ifRev: String): Bundle
    abstract fun plainEnqueue(major: Int, destinationId: String, area: String, name: String, bytes: ParcelFileDescriptor, byteCount: Long, sha256: String, ifAbsent: Boolean, ifRev: String?, operationId: String, op: String, batchId: String, batchIndex: Int, batchSize: Int, dependencies: String): Bundle
    abstract fun plainOutbox(major: Int, destinationId: String): Bundle
    abstract fun plainOutboxGet(major: Int, destinationId: String, operationId: String): Bundle
    abstract fun plainOutboxAcknowledge(major: Int, destinationId: String, operationId: String, sha256: String, disposition: String): Bundle
    abstract fun detach(major: Int, controlId: String, generation: Long): Bundle
    abstract fun plainOutboxRetire(major: Int, destinationId: String, operationId: String, sha256: String): Bundle
    abstract fun plainBatchCommit(major: Int, destinationId: String, batchId: String, operationIds: Array<out String>): Bundle
    abstract fun plainBatchRetire(major: Int, destinationId: String, batchId: String, operationIds: Array<out String>, sha256s: Array<out String>): Bundle
    abstract fun plainLocate(major: Int, destinationId: String, area: String, id: String, operationId: String?): Bundle
    abstract fun plainMove(major: Int, destinationId: String, area: String, from: String, to: String, id: String, ifRev: String, operationId: String): Bundle
    abstract fun plainGitHubBatchCommit(major: Int, destinationId: String, batchId: String, operationIds: Array<out String>, place: String, expectedHead: String): Bundle
    abstract fun plainGitHubCensus(major: Int, destinationId: String): Bundle
    abstract fun signingPut(major: Int, id: String, provider: String, origin: String, statusToken: String, filename: String, expiresAt: Long): Bundle
    abstract fun signingRemove(major: Int, id: String): Bundle
    abstract class Stub : IRapierSync()
}
abstract class IRapierPro : IBinder {
    override val interfaceDescriptor: String get() = SyncProtocol.ENTITLEMENT_DESCRIPTOR
    fun asBinder(): IBinder = this
    abstract fun hasProEntitlement(major: Int): Bundle
    abstract class Stub : IRapierPro()
}
object TestAssembly { var assemble: ((SyncService) -> SyncService.Runtime)? = null }
internal fun assemble(service: SyncService): SyncService.Runtime = (TestAssembly.assemble ?: error("the witness assembles no runtime"))(service)

class SecretBox(directory: java.io.File, durability: FileDurability = androidFileDurability) {
    fun slot(name: String): CredentialSlot = error("Android Keystore is unavailable in the JVM witness; inject a credential slot")
}
internal val androidFileDurability = Durable.JVM

object OutboxWork {
    var prepared = 0
    var kicked = 0
    var cancelled = 0
    fun ensureScheduled(context: android.content.Context) { prepared++ }
    fun cancelPeriodic(context: android.content.Context, await: Boolean = true, force: Boolean = false) { cancelled++ }
    fun kick(context: android.content.Context) { kicked++ }
    fun syncQueue(context: android.content.Context, outbox: PlainOutbox, schedulePeriodic: Boolean = false) {
        if (outbox.hasWork()) {
            if (schedulePeriodic) ensureScheduled(context)
            kick(context)
        } else cancelPeriodic(context, force = outbox.hasHistory())
    }
}
