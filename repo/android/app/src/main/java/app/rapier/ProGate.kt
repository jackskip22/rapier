package app.rapier

internal object ProGate {
    const val WIDGET = RapierProducts.FEATURE_WIDGET
    const val LOCKED_NOTES = RapierProducts.FEATURE_LOCKED_NOTES
    fun requireLock(entitled: Boolean) { check(entitled) { "Locking a note requires Rapier Pro" } }
    val WATER_FEATURES = RapierProducts.WATER_PRO_FEATURES

    fun requireWater(entitled: Boolean, feature: String) {
        require(feature in WATER_FEATURES) { "Unknown Water add-on" }
        check(entitled) { "Water add-ons require Rapier Pro in the Android app" }
    }
    const val ACTION_OPEN_PRO = "app.rapier.action.PRO"
    const val EXTRA_FEATURE = "feature"

    fun entitled(purchased: Boolean, reviewing: Boolean): Boolean = purchased || reviewing

    enum class WidgetFace { NOTES, PRO }
    fun widgetFace(entitled: Boolean): WidgetFace = if (entitled) WidgetFace.NOTES else WidgetFace.PRO

    fun widgetMayWork(entitled: Boolean): Boolean = entitled

    enum class CreateNote { CAPTURE_OVER_LOCK, NOTE }
    fun createNote(deviceLocked: Boolean): CreateNote = if (deviceLocked) CreateNote.CAPTURE_OVER_LOCK else CreateNote.NOTE
}
