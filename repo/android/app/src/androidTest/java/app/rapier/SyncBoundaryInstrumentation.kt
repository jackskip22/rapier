package app.rapier

import android.Manifest
import android.app.Activity
import android.app.Instrumentation
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import app.rapier.sync.IRapierSync
import app.rapier.sync.SyncProtocol
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class SyncBoundaryInstrumentation : Instrumentation() {
    private lateinit var arguments: Bundle
    override fun onCreate(arguments: Bundle?) { this.arguments = arguments ?: Bundle(); start() }
    override fun onStart() {
        val result = Bundle()
        try {
            waitForIdleSync()
            val deviceMode = arguments.getString("mode")
            if (deviceMode == "symlink" || deviceMode == "back") {
                result.putInt("checks", DeviceBoundary(this).run(deviceMode))
                result.putString("q8", "PASS")
                result.putString("measured", "$deviceMode on the installed app")
                finish(Activity.RESULT_OK, result)
                return
            }
            val context = targetContext
            val pm = context.packageManager
            val peer = RapierSyncLink.companionPackageFor(context.packageName)
            var checks = 0
            fun insist(label: String, value: Boolean) { check(value) { label }; checks++; result.putString("check$checks", label) }
            insist("main has no installed INTERNET grant", pm.checkPermission(Manifest.permission.INTERNET, context.packageName) == PackageManager.PERMISSION_DENIED)
            val mode = arguments.getString("mode") ?: "paired"
            if (mode != "absent") {
                val info = pm.getApplicationInfo(peer, 0)
                insist("separate installed UIDs", info.uid != context.applicationInfo.uid)
                insist("companion has installed INTERNET grant", pm.checkPermission(Manifest.permission.INTERNET, peer) == PackageManager.PERMISSION_GRANTED)
            }
            when (mode) {
                "paired" -> {
                    insist("current signers agree", RapierSyncLink.state(context) == "ready")
                    insist("signature permission granted to main", pm.checkPermission(RapierSyncLink.permissionFor(context.packageName), context.packageName) == PackageManager.PERMISSION_GRANTED)
                    val refused = query(context, entitled = false)
                    insist("signed callback refuses missing Pro", !refused.ok && refused.code == "PRO_REQUIRED")
                    val status = query(context, entitled = true)
                    insist("client negotiated actual Binder status", status.ok && status.state == "ready")
                    val raw = remoteStatus(context, SyncProtocol.MAJOR)
                    insist("raw status without a live entitlement refuses", !raw.getBoolean("ok") && raw.getString("code") == "PRO_REQUIRED")
                    val rejected = remoteStatus(context, SyncProtocol.MAJOR + 1)
                    insist("operation rejects incompatible major", !rejected.getBoolean("ok") && rejected.getString("code") == "PROTOCOL")
                }
                "absent" -> {
                    val absent = try { pm.getPackageInfo(peer, 0); false } catch (_: PackageManager.NameNotFoundException) { true }
                    insist("expected peer actually absent", absent)
                    insist("client refuses absent peer", query(context).let { !it.ok && it.state == "absent" })
                }
                "wrong-signature" -> {
                    insist("right peer name but different current certificate", RapierSyncLink.state(context) == "impostor")
                    insist("platform did not grant signature permission", pm.checkPermission(RapierSyncLink.permissionFor(context.packageName), context.packageName) == PackageManager.PERMISSION_DENIED)
                    insist("main refuses impostor peer", query(context).let { !it.ok && it.state == "impostor" })
                    var rejected = false
                    try { remoteStatus(context, SyncProtocol.MAJOR) } catch (_: SecurityException) { rejected = true }
                    insist("direct bind or transaction rejected with SecurityException", rejected)
                }
                else -> error("Unknown test mode: $mode")
            }
            result.putString("q8", "PASS"); result.putInt("checks", checks)
            result.putString("measured", "$mode installed UIDs/permissions/identity and Binder boundary only")
            finish(Activity.RESULT_OK, result)
        } catch (error: Throwable) {
            result.putString("q8", "FAIL")
            result.putString("failure", error.javaClass.simpleName + ": " + error.message)
            finish(Activity.RESULT_CANCELED, result)
        }
    }

    private fun query(context: Context, entitled: Boolean = false): RapierSyncClient.Status {
        val latch = CountDownLatch(1)
        val result = AtomicReference<RapierSyncClient.Status>()
        val cancellation = RapierSyncClient.query(context, RapierSyncEntitlement(context) { entitled }) { result.set(it); latch.countDown() }
        try {
            check(latch.await(15, TimeUnit.SECONDS)) { "Client handshake timed out\n" + handshakeThreads() }
            return checkNotNull(result.get())
        }
        finally { cancellation.close() }
    }

    private fun handshakeThreads(): String {
        val traces = Thread.getAllStackTraces()
        return listOf("main", "rapier-sync-status").joinToString("\n") { name ->
            val found = traces.entries.firstOrNull { it.key.name == name }
            if (found == null) "$name: not running"
            else "$name (${found.key.state}):\n" + found.value.joinToString("\n") { "  at $it" }
        }
    }

    private fun remoteStatus(context: Context, major: Int): Bundle {
        val handler = Handler(Looper.getMainLooper())
        val latch = CountDownLatch(1)
        val binder = AtomicReference<IBinder>()
        val failure = AtomicReference<Throwable>()
        val component = ComponentName(RapierSyncLink.companionPackageFor(context.packageName), "app.rapier.sync.SyncService")
        var bound = false
        val connection = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName, service: IBinder) {
                if (name == component) binder.set(service) else failure.set(IllegalStateException("Unexpected component"))
                latch.countDown()
            }
            override fun onServiceDisconnected(name: ComponentName) { failure.set(IllegalStateException("Disconnected")); latch.countDown() }
            override fun onNullBinding(name: ComponentName) { failure.set(IllegalStateException("Null binding")); latch.countDown() }
            override fun onBindingDied(name: ComponentName) { failure.set(IllegalStateException("Binding died")); latch.countDown() }
        }
        handler.post {
            try {
                bound = context.bindService(Intent().setComponent(component), connection, Context.BIND_AUTO_CREATE)
                if (!bound) { failure.set(IllegalStateException("Bind returned false, not a proven signature refusal")); latch.countDown() }
            } catch (error: Exception) { failure.set(error); latch.countDown() }
        }
        try {
            check(latch.await(10, TimeUnit.SECONDS)) { "Binder connection timed out; denial is NOT established" }
            failure.get()?.let { throw it }
            val peer = IRapierSync.Stub.asInterface(checkNotNull(binder.get()))
            peer.authorize(SyncProtocol.MAJOR, null)
            return peer.plainStatus(major)
        } finally { handler.post { if (bound) { bound = false; context.unbindService(connection) } } }
    }
}
