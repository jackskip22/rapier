package app.rapier.sync

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PermissionInfo
import android.os.IBinder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

internal class BackgroundEntitlement(private val context: Context) : AutoCloseable {
    private val peer = SyncPolicy.mainPackageFor(context.packageName)
    private val component = ComponentName(peer, "app.rapier.RapierSyncEntitlementService")
    private val lock = Any()
    private val binder = AtomicReference<IBinder?>(null)
    @Volatile private var ready = CountDownLatch(1)
    private var bound = false
    private var activeConnection: ServiceConnection? = null

    private fun disconnect(expected: ServiceConnection) {
        var unbind = false
        synchronized(lock) {
            if (activeConnection === expected) {
                binder.set(null)
                ready.countDown()
                unbind = bound
                bound = false
                activeConnection = null
            }
        }
        if (unbind) try { context.unbindService(expected) } catch (_: Exception) {}
    }

    private fun connect(): CountDownLatch? = synchronized(lock) {
        val live = binder.get()
        if (bound && live != null && live.isBinderAlive) return@synchronized ready
        if (bound) {
            val stale = activeConnection
            bound = false
            activeConnection = null
            binder.set(null)
            if (stale != null) try { context.unbindService(stale) } catch (_: Exception) {}
        }
        val latch = CountDownLatch(1)
        val connection = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName, service: IBinder) {
                if (name == component) synchronized(lock) {
                    if (activeConnection === this) binder.set(service)
                }
                latch.countDown()
            }
            override fun onServiceDisconnected(name: ComponentName) { latch.countDown(); disconnect(this) }
            override fun onBindingDied(name: ComponentName) { latch.countDown(); disconnect(this) }
            override fun onNullBinding(name: ComponentName) { latch.countDown(); disconnect(this) }
        }
        ready = latch
        activeConnection = connection
        bound = context.bindService(Intent().setComponent(component), connection, Context.BIND_AUTO_CREATE)
        if (!bound) { activeConnection = null; null } else latch
    }

    private fun validate() {
        val manager = context.packageManager
        val info = manager.getServiceInfo(component, 0)
        val permission = SyncPolicy.permissionFor(context.packageName)
        val owner = manager.getPermissionInfo(permission, 0)
        @Suppress("DEPRECATION")
        val protection = owner.protectionLevel
        if (!info.enabled || !info.exported || info.permission != permission || owner.packageName != context.packageName ||
            protection != PermissionInfo.PROTECTION_SIGNATURE || info.applicationInfo.uid == context.applicationInfo.uid ||
            manager.getPackageInfo(peer, 0).sharedUserId != null || manager.getPackageInfo(context.packageName, 0).sharedUserId != null)
            throw SecurityException("Untrusted entitlement service")
        SyncPolicy.admit(peer, manager.getPackagesForUid(info.applicationInfo.uid)?.toSet().orEmpty(),
            CallerIdentity.certificates(manager, peer), CallerIdentity.certificates(manager, context.packageName))
    }

    fun entitled(): Boolean { return try {
        validate()
        val latch = connect() ?: return false
        if (!latch.await(10, TimeUnit.SECONDS)) return false
        validate()
        val service = binder.get() ?: return false
        if (!service.isBinderAlive || service.interfaceDescriptor != SyncProtocol.ENTITLEMENT_DESCRIPTOR) return false
        val answer = IRapierPro.Stub.asInterface(service).hasProEntitlement(SyncProtocol.MAJOR)
        @Suppress("DEPRECATION")
        (answer.keySet() == setOf("protocolMajor", "entitled") && answer.get("protocolMajor") == SyncProtocol.MAJOR && answer.get("entitled") == true)
    } catch (_: Exception) { false } }

    fun proIntent(): Intent {
        validate()
        return Intent("app.rapier.action.PRO").setComponent(ComponentName(peer, "app.rapier.MainActivity"))
            .putExtra("feature", "sync")
    }

    override fun close() {
        var stale: ServiceConnection? = null
        synchronized(lock) {
            binder.set(null)
            ready.countDown()
            if (bound) { stale = activeConnection; bound = false; activeConnection = null }
        }
        if (stale != null) try { context.unbindService(stale) } catch (_: Exception) {}
    }
}
