package app.rapier

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build

internal class RapierLauncherIcon(context: Context, private val entitled: () -> Boolean) {
    private val prefs = context.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE)
    private val owner = LauncherIcon(object : LauncherSwitch {
        private val pm = context.packageManager
        private fun component(colour: String) = ComponentName(context, LauncherIconColours.alias(colour))
        override fun enabled(colour: String) = enabled(context, colour)
        override fun set(colour: String, on: Boolean) = pm.setComponentEnabledSetting(
            component(colour),
            if (on) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
            PackageManager.DONT_KILL_APP,
        )
        override fun switch(on: String, off: List<String>) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return super.switch(on, off)
            pm.setComponentEnabledSettings((listOf(on to PackageManager.COMPONENT_ENABLED_STATE_ENABLED) +
                off.map { it to PackageManager.COMPONENT_ENABLED_STATE_DISABLED }).map { (colour, state) ->
                PackageManager.ComponentEnabledSetting(component(colour), state, PackageManager.DONT_KILL_APP)
            })
        }
    }, entitled)

    fun state(): org.json.JSONObject = org.json.JSONObject().put("color",
        prefs.safeString(RapierState.LAUNCHER_ICON)?.takeIf { it in LauncherIconColours.ALL } ?: LauncherIconColours.DEFAULT)
    fun select(colour: String): org.json.JSONObject {
        val chosen = owner.select(colour)
        check(prefs.edit().putString(RapierState.LAUNCHER_ICON, chosen).commit()) { "The icon choice could not be kept" }
        return org.json.JSONObject().put("color", chosen)
    }

    fun restore(): org.json.JSONObject? {
        if (!entitled()) return null
        val chosen = prefs.safeString(RapierState.LAUNCHER_ICON)?.takeIf { it in LauncherIconColours.ALL } ?: return null
        if (owner.state() == chosen) return null
        return org.json.JSONObject().put("color", owner.select(chosen))
    }

    companion object {
        private fun enabled(context: Context, colour: String): Boolean = when (
            context.packageManager.getComponentEnabledSetting(ComponentName(context, LauncherIconColours.alias(colour)))
        ) {
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED -> true
            PackageManager.COMPONENT_ENABLED_STATE_DEFAULT -> colour == LauncherIconColours.DEFAULT
            else -> false
        }

        fun keptChoice(context: Context): String? {
            val prefs = context.getSharedPreferences(RapierState.STORE, Context.MODE_PRIVATE)
            if (prefs.contains(RapierState.LAUNCHER_ICON)) return prefs.safeString(RapierState.LAUNCHER_ICON)?.takeIf { it in LauncherIconColours.ALL }
            val chosen = LauncherIconColours.ALL.filter { enabled(context, it) }.singleOrNull()
                ?.takeUnless { it == LauncherIconColours.DEFAULT } ?: return null
            check(prefs.edit().putString(RapierState.LAUNCHER_ICON, chosen).commit()) { "The icon choice could not be kept" }
            return chosen
        }
    }
}
