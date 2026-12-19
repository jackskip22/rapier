package app.rapier.sync

import android.system.Os
import android.system.OsConstants
import java.io.File

internal val androidFileDurability = FileDurability { dir ->
    val fd = Os.open(dir.path, OsConstants.O_RDONLY, 0)
    try { Os.fsync(fd) } finally { Os.close(fd) }
}

internal fun assemble(service: SyncService): SyncService.Runtime = assembleBackground(service)

internal fun assembleBackground(context: android.content.Context, durability: FileDurability = androidFileDurability): SyncService.Runtime {
    val base = context.noBackupFilesDir
    val box = SecretBox(File(base, "providers"), durability)
    return SyncService.Runtime(plainVerbs(context, base, box, durability), PlainSpool(File(base, "plain-spool"), durability = durability),
        if (BuildConfig.OUTBOX_ENABLED) PlainOutbox(File(base, "plain-outbox"), durability = durability) else null)
}

internal fun plainVerbs(context: android.content.Context, base: File, box: SecretBox, durability: FileDurability = androidFileDurability): PlainVerbs = PlainVerbs(PlainDestinations(File(base, "plain"), durability)) { place ->
    synchronized(SecretBox.monitor) {
        CredentialAdmission.check()
        if (place.service == AccessProtocol.SERVICE) return@synchronized NativeAccess(base, box, durability = durability).open(place)
        if (place.service == CloudflareSetup.SERVICE) return@synchronized NativeCloudflare.openPlain(base, place, box::slot, durability = durability)
        if (place.service == NativeICloud.SERVICE) return@synchronized NativeICloud.openPlain(base, place, box::slot, durability = durability)
        if (place.service == "github") return@synchronized NativeOAuthStorage.openGitHub(place, box::slot)
        val google = if (place.service == "drive") googleDriveAuthorization(context, box::slot) else null
        val signIn = if (place.service in setOf("dropbox", "onedrive")) plainSignIn(place.service, base, box::slot, durability) else null
        val readKey: (String) -> ByteArray? = { name -> synchronized(SecretBox.monitor) { CredentialAdmission.check(); box.read(name) } }
        PlainPlaces.open(place, readKey, { found -> google?.bearer(found.account) ?: signIn?.bearer(found.account) ?: "" },
            SocketExchange(), google?.folderId(place.account) ?: signIn?.folderId(place.account))
    }
}
