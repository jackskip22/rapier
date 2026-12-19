package android.app

import android.content.Context
import android.content.Intent
import android.os.IBinder

open class Service : Context() { open fun onCreate() {}; open fun onBind(intent: Intent?): IBinder? = null }
