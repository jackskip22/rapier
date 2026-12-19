package app.rapier

import android.webkit.JavascriptInterface

internal class LockedDraftsPort(private val files: LockedNoteFiles, private val token: String) {
    @JavascriptInterface fun write(claim: String, name: String, serial: String): String = runCatching {
        check(claim == token) { "The private editor owns this draft" }
        files.pageDraft(name, serial.toByteArray(Charsets.UTF_8))
        ""
    }.getOrElse { "The locked draft could not be saved. Keep Rapier open and try again." }
    @JavascriptInterface fun remove(claim: String, name: String): String = runCatching {
        check(claim == token) { "The private editor owns this draft" }
        files.pageDraft(name, null)
        ""
    }.getOrElse { "The locked draft could not be cleared." }
}
