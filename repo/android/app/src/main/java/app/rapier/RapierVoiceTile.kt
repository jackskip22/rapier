package app.rapier

import android.content.Intent
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

class RapierVoiceTile : TileService() {
    override fun onStartListening() {
        super.onStartListening()
        qsTile?.apply {
            state = Tile.STATE_INACTIVE
            label = getString(R.string.rapier_voice_note)
            contentDescription = getString(R.string.rapier_voice_note)
            updateTile()
        }
    }

    override fun onClick() {
        super.onClick()
        val open = Intent(this, MainActivity::class.java).setAction(VOICE_NOTE_ACTION)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        unlockAndRun {
            if (android.os.Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(android.app.PendingIntent.getActivity(this, 1, open,
                android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_IMMUTABLE))
            else @Suppress("DEPRECATION") startActivityAndCollapse(open)
        }
    }
}
