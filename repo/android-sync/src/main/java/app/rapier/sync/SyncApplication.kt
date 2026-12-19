package app.rapier.sync

import android.app.Application
import androidx.work.Configuration

class SyncApplication : Application(), Configuration.Provider {
    override val workManagerConfiguration: Configuration get() = Configuration.Builder().build()
}
