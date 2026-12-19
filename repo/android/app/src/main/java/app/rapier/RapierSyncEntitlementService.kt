package app.rapier

import android.app.Service
import android.content.Intent
import android.os.IBinder

class RapierSyncEntitlementService : Service() {
    private val entitlement by lazy { RapierSyncEntitlement(this) { RapierBilling.granted(this) } }
    override fun onBind(intent: Intent?): IBinder = entitlement
}
