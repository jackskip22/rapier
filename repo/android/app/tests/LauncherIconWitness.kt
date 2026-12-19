package app.rapier

fun main() {
    var checks = 0
    fun expect(value: Boolean, message: String) { check(value) { message }; checks++ }
    class Components(vararg on: String) : LauncherSwitch {
        val enabledSet = on.toMutableSet()
        val log = mutableListOf<String>()
        override fun enabled(colour: String) = colour in enabledSet
        override fun set(colour: String, on: Boolean) { log += (if (on) "+" else "-") + colour; if (on) enabledSet += colour else enabledSet -= colour }
    }
    val components = Components("black")
    var pro = true
    val icon = LauncherIcon(components) { pro }
    expect(icon.state() == "black", "A fresh install shows the default icon")
    expect(icon.select("Teal") == "teal" && components.enabledSet == setOf("teal"), "A Pro tap leaves exactly the chosen alias enabled")
    expect(components.log == listOf("+teal", "-black"), "The chosen alias is enabled before the old one is disabled, so the launcher never sees none: " + components.log)
    expect(icon.state() == "teal", "The page reads the chosen colour back")
    components.log.clear()
    expect(icon.select("teal") == "teal" && components.log.isEmpty(), "Choosing the shown colour again changes nothing")
    expect(icon.select("black") == "black" && components.enabledSet == setOf("black"), "The default is chosen the same way")
    pro = false
    components.log.clear()
    val refused = runCatching { icon.select("blue") }.exceptionOrNull()
    expect(refused is IllegalStateException && components.log.isEmpty(), "Without Pro nothing is touched")
    pro = true
    expect(runCatching { icon.select("magenta") }.isFailure && runCatching { icon.select("") }.isFailure, "Only the nine named colours are components")
    expect(LauncherIconColours.ALL == listOf("black", "teal", "blue", "amber", "green", "red", "purple", "pink", "gray"), "The nine colours are the page's, black first")
    val none = Components()
    expect(LauncherIcon(none) { true }.state() == "black" && none.enabledSet == setOf("black"), "No enabled alias would remove the app from the launcher; the default is restored")
    val two = Components("red", "pink")
    expect(LauncherIcon(two) { true }.state() == "black" && two.enabledSet == setOf("black"), "Two enabled aliases would show two icons; the default alone remains")
    println("PASS launcher-icon native ($checks checks)")
}
