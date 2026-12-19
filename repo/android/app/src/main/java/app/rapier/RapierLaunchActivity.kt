package app.rapier

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle

class RapierLaunchActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val locked = BuildConfig.NATIVE_APP == "rapier" && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1 &&
            (getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager)?.isKeyguardLocked == true
        try {
            val open = Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            if (locked) open.setAction(ACTION_LOCK_NOTE) else open.setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            startActivity(open)
        } catch (_: Throwable) {}
        finish()
    }

    companion object {
        const val ACTION_LOCK_NOTE = "app.rapier.action.LOCK_NOTE"
    }
}
