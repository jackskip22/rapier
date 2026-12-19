package app.rapier.sync

import android.app.Application
import android.content.ComponentName
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PermissionInfo
import android.content.pm.ServiceInfo
import android.content.pm.Signature
import android.content.pm.SigningInfo
import android.os.Bundle
import android.os.Looper
import java.util.concurrent.ExecutorService
import java.util.concurrent.TimeUnit
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.util.ReflectionHelpers

internal class SetupProFixture {
    val app: Application = RuntimeEnvironment.getApplication()
    val peer = SyncPolicy.mainPackageFor(app.packageName)
    val component = ComponentName(peer, "app.rapier.RapierSyncEntitlementService")
    @Volatile var granted = false
    @Volatile var malformed = false
    private val certificate = Signature(byteArrayOf(1, 2, 3, 4))
    private val packages = shadowOf(app.packageManager)
    private fun signing(signature: Signature) = ReflectionHelpers.newInstance(SigningInfo::class.java).also {
        shadowOf(it).setSignatures(arrayOf(signature))
    }
    init {
        val own = packages.getInternalMutablePackageInfo(app.packageName)
        own.signingInfo = signing(certificate)
        val main = PackageInfo().apply {
            packageName = peer
            applicationInfo = ApplicationInfo().apply { packageName = peer; uid = app.applicationInfo.uid + 10001 }
            signingInfo = signing(certificate)
            services = arrayOf(ServiceInfo().apply {
                name = component.className; packageName = peer; enabled = true; exported = true
                permission = SyncPolicy.permissionFor(app.packageName)
            })
            activities = arrayOf(ActivityInfo().apply { name = "app.rapier.MainActivity"; packageName = peer; enabled = true; exported = true })
        }
        packages.installPackage(main)
        packages.setPackagesForUid(main.applicationInfo!!.uid, peer)
        packages.addPermissionInfo(PermissionInfo().apply {
            name = SyncPolicy.permissionFor(app.packageName); packageName = app.packageName
            protectionLevel = PermissionInfo.PROTECTION_SIGNATURE
        })
        shadowOf(app).apply {
            setBindServiceCallsOnServiceConnectedDirectly(true)
            setUnbindServiceCallsOnServiceDisconnected(false)
            setComponentNameAndServiceForBindService(component, object : IRapierPro.Stub() {
                override fun hasProEntitlement(major: Int) = Bundle().apply {
                    putInt("protocolMajor", SyncProtocol.MAJOR); putBoolean("entitled", granted)
                    if (malformed) putString("unexpected", "refuse")
                }
            })
        }
    }
    fun changeSigner() { packages.getInternalMutablePackageInfo(peer).signingInfo = signing(Signature(byteArrayOf(9, 8, 7))) }
}

internal fun setupScreen(activity: ProviderSetupActivity): PlainSetupScreen =
    ProviderSetupActivity::class.java.getDeclaredField("screen").apply { isAccessible = true }.get(activity) as PlainSetupScreen

internal fun finishSetupWork(screen: PlainSetupScreen) {
    val worker = PlainSetupScreen::class.java.getDeclaredField("worker").apply { isAccessible = true }.get(screen) as ExecutorService
    repeat(3) { worker.submit {}.get(10, TimeUnit.SECONDS); shadowOf(Looper.getMainLooper()).idle() }
}

internal class FixtureProviderSetupActivity : ProviderSetupActivity() {
    override val fileDurability: FileDurability = Durable.JVM
}
