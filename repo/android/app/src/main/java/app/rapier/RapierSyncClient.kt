package app.rapier

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PermissionInfo
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.content.pm.PermissionInfoCompat
import app.rapier.sync.IRapierSync
import app.rapier.sync.IRapierPro
import app.rapier.sync.SyncProtocol
import java.util.concurrent.CountDownLatch
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

internal object RapierSyncClient {
    data class Status(val state: String, val ok: Boolean, val configured: Boolean = false,
        val code: String = "", val reason: String = "")
    private val worker = ThreadPoolExecutor(0, 1, 30, TimeUnit.SECONDS, SynchronousQueue<Runnable>(),
        { task -> Thread(task, "rapier-sync-status").apply { isDaemon = true } })

    fun query(context: Context, entitlement: IRapierPro, reply: (Status) -> Unit): AutoCloseable =
        Connection(context.applicationContext, entitlement, reply).also { it.start() }

    private fun companionService(context: Context) = ComponentName(RapierSyncLink.companionPackageFor(context.packageName), "app.rapier.sync.SyncService")

    private fun validateService(context: Context) {
        val packages = context.packageManager
        val peer = RapierSyncLink.companionPackageFor(context.packageName)
        val permission = RapierSyncLink.permissionFor(context.packageName)
        val info = packages.getServiceInfo(companionService(context), 0)
        val owner = packages.getPermissionInfo(permission, 0)
        val peerInfo = packages.getPackageInfo(peer, 0)
        val localInfo = packages.getPackageInfo(context.packageName, 0)
        if (RapierSyncLink.state(context) != "ready" || !info.exported || !info.enabled ||
            info.permission != permission || owner.packageName != peer ||
            PermissionInfoCompat.getProtection(owner) != PermissionInfo.PROTECTION_SIGNATURE || PermissionInfoCompat.getProtectionFlags(owner) != 0 ||
            info.applicationInfo.uid == context.applicationInfo.uid || peerInfo.sharedUserId != null || localInfo.sharedUserId != null) {
            throw SecurityException("The installed pair does not preserve the sync boundary")
        }
    }

    private class Connection(private val context: Context, private val entitlement: IRapierPro, private val reply: (Status) -> Unit) : ServiceConnection, AutoCloseable {
        private val handler = Handler(Looper.getMainLooper())
        private val complete = AtomicBoolean(false)
        private var bound = false
        private val component = companionService(context)
        private val timeout = Runnable { finish(refusal("TIMEOUT")) }

        fun start() { handler.post {
            if (complete.get()) return@post
            try {
                val state = RapierSyncLink.state(context)
                if (state != "ready") { finish(Status(state, false)); return@post }
                try { validateService(context) }
                catch (_: android.content.pm.PackageManager.NameNotFoundException) { throw RapierSyncSession.Refused("UNAVAILABLE") }
                bound = context.bindService(Intent().setComponent(component), this, Context.BIND_AUTO_CREATE)
                if (!bound) finish(refusal("UNAVAILABLE")) else handler.postDelayed(timeout, 10_000)
            } catch (_: SecurityException) { finish(Status("impostor", false)) }
              catch (_: Exception) { finish(refusal("UNAVAILABLE")) }
        } }

        override fun onServiceConnected(name: ComponentName, binder: IBinder) {
            if (complete.get()) return
            if (name != component) { finish(Status("impostor", false)); return }
            try { worker.execute {
                if (complete.get()) return@execute
                try {
                    validateService(context)
                    if (binder.interfaceDescriptor != SyncProtocol.DESCRIPTOR) throw IllegalArgumentException("Wrong interface")
                    val peer = IRapierSync.Stub.asInterface(binder)
                    val session = RapierSyncSession.negotiate(peer, entitlement)
                    val configured = session.plainDestinations().isNotEmpty()
                    finish(Status("ready", true, configured))
                } catch (_: SecurityException) { finish(Status("impostor", false)) }
                  catch (e: RapierSyncSession.Refused) { finish(refusal(e.code)) }
                  catch (_: Exception) { finish(refusal("PROTOCOL")) }
            } } catch (_: java.util.concurrent.RejectedExecutionException) { finish(refusal("BUSY")) }
        }
        override fun onServiceDisconnected(name: ComponentName) { finish(refusal("DISCONNECTED")) }
        override fun onBindingDied(name: ComponentName) { finish(refusal("DISCONNECTED")) }
        override fun onNullBinding(name: ComponentName) { finish(refusal("UNAVAILABLE")) }
        override fun close() { finish(refusal("CANCELLED")) }
        private fun finish(status: Status) { handler.post {
            if (!complete.compareAndSet(false, true)) return@post
            handler.removeCallbacks(timeout)
            if (bound) { bound = false; try { context.unbindService(this) } catch (_: IllegalArgumentException) {} }
            reply(status)
        } }
        private fun refusal(code: String): Status = Status("ready", false, code = code, reason = when (code) {
            "PRO_REQUIRED" -> "Rapier Pro is required to sync your notes."
            "PROTOCOL" -> "Update Rapier and Rapier Sync together. The companion did not agree to this protocol; no note was sent."
            "BUSY" -> "Rapier Sync is still answering another request. No note was sent; try again."
            "CANCELLED" -> "The sync check was canceled. No note was sent."
            else -> "Rapier Sync did not answer. Local notes are unchanged; try opening the companion again."
        })
    }

    class Transfers(context: Context, private val entitlement: IRapierPro) : AutoCloseable {
        private class Active(val connection: ServiceConnection, val binder: IBinder, val session: RapierSyncSession)
        private val context = context.applicationContext
        private val handler = Handler(Looper.getMainLooper())
        private val current = AtomicReference<Active?>(null)
        private val closed = AtomicBoolean(false)

        fun session(): RapierSyncSession {
            if (closed.get()) throw RapierSyncSession.Refused("CANCELLED")
            current.get()?.let { active ->
                if (active.binder.isBinderAlive) return active.session
                drop(active.connection)
            }
            check(Looper.myLooper() != Looper.getMainLooper()) { "Sync transfers bind from a worker thread" }
            try { validateService(context) }
            catch (_: android.content.pm.PackageManager.NameNotFoundException) { throw RapierSyncSession.Refused("UNAVAILABLE") }
            val ready = CountDownLatch(1); val binderRef = AtomicReference<IBinder?>(null)
            val target = companionService(context)
            val connection = object : ServiceConnection {
                override fun onServiceConnected(name: ComponentName, binder: IBinder) { if (name == target) binderRef.set(binder); ready.countDown() }
                override fun onServiceDisconnected(name: ComponentName) { drop(this) }
                override fun onBindingDied(name: ComponentName) { drop(this) }
                override fun onNullBinding(name: ComponentName) { ready.countDown() }
            }
            val bound = AtomicBoolean(false); val posted = CountDownLatch(1)
            handler.post { try { bound.set(context.bindService(Intent().setComponent(target), connection, Context.BIND_AUTO_CREATE)) } catch (_: Exception) {} finally { posted.countDown() } }
            posted.await(10, TimeUnit.SECONDS)
            if (!bound.get()) throw RapierSyncSession.Refused("UNAVAILABLE")
            try {
                if (!ready.await(10, TimeUnit.SECONDS)) throw RapierSyncSession.Refused("TIMEOUT")
                val binder = binderRef.get() ?: throw RapierSyncSession.Refused("UNAVAILABLE")
                if (closed.get()) throw RapierSyncSession.Refused("CANCELLED")
                try { validateService(context) }
                catch (_: android.content.pm.PackageManager.NameNotFoundException) { throw RapierSyncSession.Refused("UNAVAILABLE") }
                if (binder.interfaceDescriptor != SyncProtocol.DESCRIPTOR) throw SecurityException("Wrong interface")
                val session = RapierSyncSession.negotiate(IRapierSync.Stub.asInterface(binder), entitlement)
                if (!current.compareAndSet(null, Active(connection, binder, session))) {
                    unbind(connection)
                    return current.get()?.takeIf { it.binder.isBinderAlive }?.session ?: throw RapierSyncSession.Refused("CANCELLED")
                }
                if (closed.get()) { drop(connection); throw RapierSyncSession.Refused("CANCELLED") }
                return session
            } catch (e: Exception) { unbind(connection); throw e }
        }
        private fun drop(connection: ServiceConnection) { current.getAndUpdate { if (it?.connection === connection) null else it }; unbind(connection) }
        private fun unbind(connection: ServiceConnection) { handler.post { try { context.unbindService(connection) } catch (_: IllegalArgumentException) {} } }
        fun pause(controlId: String, generation: Long) { current.get()?.takeIf { it.binder.isBinderAlive }?.session?.pause(controlId, generation) }
        fun detach(controlId: String, generation: Long) { current.get()?.takeIf { it.binder.isBinderAlive }?.session?.closeRenderer(controlId, generation) }
        override fun close() { closed.set(true); current.getAndSet(null)?.let { unbind(it.connection) } }
    }
}
