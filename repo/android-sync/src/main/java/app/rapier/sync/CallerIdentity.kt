package app.rapier.sync

import android.content.pm.PackageManager
import android.content.pm.Signature
import android.os.Build

internal object CallerIdentity {
    fun certificates(packages: PackageManager, packageName: String): List<String> = try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            packages.getPackageInfo(packageName, PackageManager.GET_SIGNING_CERTIFICATES)
                .signingInfo?.apkContentsSigners?.map(::digest).orEmpty()
        } else {
            @Suppress("DEPRECATION")
            val signatures = packages.getPackageInfo(packageName, PackageManager.GET_SIGNATURES).signatures
            signatures?.map(::digest).orEmpty()
        }
    } catch (_: PackageManager.NameNotFoundException) {
        emptyList()
    }

    private fun digest(signature: Signature): String = SyncPolicy.digest(signature.toByteArray())
}
