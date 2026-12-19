package android.content

import android.content.pm.PackageManager
import android.content.pm.ApplicationInfo
import android.net.Uri
import java.io.File

class Intent(var action: String? = null, var data: Uri? = null) {
    var target: String? = null; var flags = 0
    val extras = mutableMapOf<String, Any?>()
    var clipData: Any? = null
    fun setPackage(name: String?): Intent { target = name; return this }
    fun addFlags(value: Int): Intent { flags = flags or value; return this }
    fun putExtra(name: String, value: Any?): Intent { extras[name] = value; return this }
    companion object { const val FLAG_ACTIVITY_NEW_TASK = 0x10000000; const val FLAG_ACTIVITY_CLEAR_TOP = 0x04000000; const val ACTION_VIEW = "android.intent.action.VIEW" }
}

open class Context {
    val applicationContext: Context get() = this
    val applicationInfo = ApplicationInfo()
    var packageManager = PackageManager()
    var packageName = app.rapier.sync.SyncPolicy.MAIN_PACKAGE
    var permissionGranted = true
    val permissionsEnforced = mutableListOf<String>()
    var failLaunch = false
    val launches = mutableListOf<Intent>()
    var noBackupFilesDir: File = File("/nonexistent-no-backup")
    fun enforceCallingPermission(name: String, message: String) {
        permissionsEnforced.add(name)
        if (!permissionGranted) throw SecurityException(message)
    }
    fun startActivity(intent: Intent) { if (failLaunch) error("fixture launch failure"); launches.add(intent) }
}
