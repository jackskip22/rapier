package app.rapier

import android.app.PendingIntent
import android.content.Intent
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

class RapierNotesTile : TileService() {
    override fun onStartListening() {
        super.onStartListening()
        qsTile?.apply {
            state = Tile.STATE_INACTIVE
            label = getString(R.string.rapier_note_tile)
            contentDescription = getString(R.string.rapier_new_note)
            updateTile()
        }
    }

    override fun onClick() {
        super.onClick()
        val note = Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        if (Build.VERSION.SDK_INT >= 34) {
            note.action = Intent.ACTION_CREATE_NOTE
            startActivityAndCollapse(PendingIntent.getActivity(this, 0, note,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
        } else {
            note.action = "app.rapier.action.NEW_NOTE"
            unlockAndRun {
                @Suppress("DEPRECATION")
                startActivityAndCollapse(note)
            }
        }
    }
}
