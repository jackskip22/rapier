package app.rapier

import android.content.Context
import android.os.Binder
import android.os.Bundle
import app.rapier.sync.IRapierPro
import app.rapier.sync.SyncProtocol

internal class RapierSyncEntitlement(context: Context, private val entitled: () -> Boolean) : IRapierPro.Stub() {
    private val context = context.applicationContext

    override fun hasProEntitlement(major: Int): Bundle {
        context.enforceCallingPermission(RapierSyncLink.permissionFor(context.packageName), "Rapier signature permission required")
        val packages = context.packageManager
        val peer = RapierSyncLink.companionPackageFor(context.packageName)
        val uid = Binder.getCallingUid()
        if (uid == context.applicationInfo.uid || packages.getPackagesForUid(uid)?.toSet() != setOf(peer) ||
            RapierSyncLink.state(context) != "ready" || packages.getPackageInfo(peer, 0).sharedUserId != null ||
            packages.getPackageInfo(context.packageName, 0).sharedUserId != null) {
            throw SecurityException("Untrusted entitlement caller")
        }
        return Bundle().apply {
            putInt("protocolMajor", SyncProtocol.MAJOR)
            putBoolean("entitled", major == SyncProtocol.MAJOR && entitled())
        }
    }
}
