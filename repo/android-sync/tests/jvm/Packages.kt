package android.content.pm

import android.content.Intent

class Signature(private val bytes: ByteArray) { fun toByteArray() = bytes.copyOf() }
class SigningInfo(val apkContentsSigners: Array<Signature>?)
class ApplicationInfo(var uid: Int = 12001)
class PackageInfo(val signatures: Array<Signature>?, val signingInfo: SigningInfo? = SigningInfo(signatures), var sharedUserId: String? = null)
class PackageManager {
    class NameNotFoundException : Exception()
    val installed = mutableMapOf<String, PackageInfo>()
    var uidPackages: Array<String>? = arrayOf(app.rapier.sync.SyncPolicy.MAIN_PACKAGE)
    val lookups = mutableListOf<Pair<String, Int>>()
    fun getPackagesForUid(uid: Int): Array<String>? {
        check(uid == android.os.Binder.uid) { "Binder's calling UID was not used" }
        return uidPackages
    }
    fun getPackageInfo(name: String, flags: Int): PackageInfo {
        lookups.add(name to flags)
        return installed[name] ?: throw NameNotFoundException()
    }
    fun getLaunchIntentForPackage(name: String): Intent? = if (installed.containsKey(name)) Intent() else null
    companion object { const val GET_SIGNING_CERTIFICATES = 0x08000000; const val GET_SIGNATURES = 0x40 }
}
