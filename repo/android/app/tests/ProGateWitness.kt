package app.rapier

fun main() {
    var checks = 0
    fun expect(value: Boolean, message: String) { check(value) { message }; checks++ }
    expect(!ProGate.entitled(purchased = false, reviewing = false), "A fresh install is not Pro")
    expect(ProGate.entitled(purchased = true, reviewing = false), "A purchase is Pro")
    expect(ProGate.entitled(purchased = false, reviewing = true), "The review unlock is Pro, so it opens the widget too")
    expect(ProGate.entitled(purchased = true, reviewing = true), "A purchase under review access is Pro")
    expect(ProGate.widgetFace(false) == ProGate.WidgetFace.PRO, "Without Pro the widget shows the Pro line")
    expect(ProGate.widgetFace(true) == ProGate.WidgetFace.NOTES, "With Pro the widget shows the person's Notes")
    expect(!ProGate.widgetMayWork(false) && ProGate.widgetMayWork(true), "The widget reads the Notes folder only with Pro")
    expect(ProGate.createNote(deviceLocked = true) == ProGate.CreateNote.CAPTURE_OVER_LOCK, "Locked: the capture opens over the lock screen")
    expect(ProGate.createNote(deviceLocked = false) == ProGate.CreateNote.NOTE, "Unlocked: a new note")
    expect(ProGate.WIDGET == "widget", "The native gate is an id of the page's list")
    println("PASS pro-gate native ($checks checks)")
}
