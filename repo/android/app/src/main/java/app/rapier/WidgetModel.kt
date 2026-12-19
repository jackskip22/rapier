package app.rapier

internal data class WidgetTick(val file: String, val id: String, val check: Int, val digest: String, val after: String) {
    init {
        require(widgetNoteName(file) && widgetNoteId(id) && check >= 0 &&
            digest.matches(Regex("[0-9a-f]{64}")) && after.matches(Regex("[0-9a-f]{64}")) && digest != after) { "Invalid widget checkbox" }
    }
}
internal fun widgetNoteName(value: String): Boolean = value.length in 4..512 && value.endsWith(".md", true) &&
    value.none { it == '/' || it == '\\' || it == '\u0000' }
internal fun widgetNoteId(value: String): Boolean = Regex("[A-Za-z0-9][A-Za-z0-9._-]{0,63}:[1-9][0-9]*").matches(value) &&
    (value.substringAfterLast(':').toLongOrNull()?.let { it <= 9_007_199_254_740_991L } == true)
internal fun widgetRelevantFile(path: String?): Boolean = path == "notes.json" || path?.let(::widgetNoteName) == true
internal data class WidgetRow(val file: String, val id: String, val title: String, val body: String,
    val colour: String, val pinned: Boolean = false, val tick: WidgetTick? = null)
internal data class WidgetSnapshot(val rows: List<WidgetRow>, val remaining: Int = 0)

internal enum class WidgetMode { NOTES, PINNED, CHECKLIST, CAPTURE }
internal data class WidgetChoice(val mode: WidgetMode = WidgetMode.NOTES, val noteId: String = "") {
    fun rows(snapshot: WidgetSnapshot?, compact: Boolean = false): List<WidgetRow> {
        val rows = snapshot?.rows.orEmpty()
        val chosen = when (mode) {
            WidgetMode.CAPTURE -> emptyList()
            WidgetMode.NOTES -> rows
            WidgetMode.PINNED -> rows.filter { it.id == noteId && it.tick == null }
            WidgetMode.CHECKLIST -> rows.filter { it.id == noteId && it.tick != null }
        }
        return if (compact) chosen.take(1) else chosen
    }
}
internal class WidgetProjectionGate<T> {
    private var epoch = 0L
    private var value: T? = null
    @Synchronized fun token(): Long = epoch
    @Synchronized fun invalidate() { epoch++; value = null }
    @Synchronized fun publish(token: Long, next: T): Boolean {
        if (token != epoch) return false
        value = next; return true
    }
    @Synchronized fun read(): T? = value
}

internal object WidgetColours {
    val pairs = mapOf("red" to (0xff6d68 to 0x811c24), "orange" to (0xff8f4b to 0xa72906),
        "yellow" to (0xffef62 to 0xb47e00), "green" to (0x5eac56 to 0x002104), "teal" to (0x3ddabb to 0x0c534d),
        "blue" to (0x00a2e2 to 0x011f67), "purple" to (0xd485fc to 0x330033), "pink" to (0xffcee3 to 0x8e3563),
        "brown" to (0xc9b49b to 0x4f3626))
    fun background(colour: String, dark: Boolean): Int {
        val pair = pairs[colour] ?: return if (dark) 0xff000000.toInt() else 0xffffffff.toInt()
        return (if (dark) pair.second else pair.first) or 0xff000000.toInt()
    }
}
