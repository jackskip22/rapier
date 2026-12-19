package app.rapier

internal object LauncherIconColours {
    val ALL = listOf("black", "teal", "blue", "amber", "green", "red", "purple", "pink", "gray")
    const val DEFAULT = "black"
    fun alias(colour: String) = "app.rapier.Icon" + colour.replaceFirstChar { it.uppercase() }
}

internal interface LauncherSwitch {
    fun enabled(colour: String): Boolean
    fun set(colour: String, on: Boolean)
    fun switch(on: String, off: List<String>) { set(on, true); for (other in off) set(other, false) }
}

internal class LauncherIcon(private val components: LauncherSwitch, private val entitled: () -> Boolean) {
    fun state(): String {
        val on = LauncherIconColours.ALL.filter { components.enabled(it) }
        if (on.size == 1) return on[0]
        apply(LauncherIconColours.DEFAULT)
        return LauncherIconColours.DEFAULT
    }

    fun select(requested: String): String {
        if (!entitled()) throw IllegalStateException("Rapier Pro required")
        val colour = requested.trim().lowercase()
        require(colour in LauncherIconColours.ALL) { "unknown icon color" }
        if (LauncherIconColours.ALL.filter { components.enabled(it) } != listOf(colour)) apply(colour)
        return colour
    }

    private fun apply(colour: String) {
        components.switch(colour, LauncherIconColours.ALL.filter { it != colour && components.enabled(it) })
    }
}
