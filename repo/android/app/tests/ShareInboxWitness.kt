package app.rapier

import java.io.ByteArrayInputStream
import java.io.File
import java.nio.file.Files

private object ShareIntentWitness {
    interface Parcelable
    data class Uri(val value: String) : Parcelable {
        val scheme: String? get() = value.substringBefore(':').takeIf { ':' in value }
        val lastPathSegment: String? get() = value.substringAfterLast('/').takeIf { it.isNotEmpty() }
    }
    class ClipData(vararg val items: Item) {
        class Item(val uri: Uri? = null, val text: CharSequence? = null)
        val itemCount get() = items.size
        fun getItemAt(index: Int) = items[index]
    }
    data class ComponentName(val packageName: String, val className: String)
    class Intent(val action: String, val type: String? = null, val clipData: ClipData? = null, val extras: Map<String, Any?> = emptyMap(),
        val component: ComponentName? = null) {
        fun hasExtra(key: String) = extras.containsKey(key)
        @Suppress("UNCHECKED_CAST") fun <T : Parcelable> getParcelableExtra(key: String): T? = (extras[key] as? Parcelable) as T?
        @Suppress("UNCHECKED_CAST") fun <T : Parcelable> getParcelableArrayListExtra(key: String): ArrayList<T>? = extras[key] as? ArrayList<T>
        fun getCharSequenceExtra(key: String) = extras[key] as? CharSequence
        companion object {
            const val ACTION_SEND = "android.intent.action.SEND"
            const val ACTION_SEND_MULTIPLE = "android.intent.action.SEND_MULTIPLE"
            const val EXTRA_STREAM = "android.intent.extra.STREAM"
            const val EXTRA_TEXT = "android.intent.extra.TEXT"
            const val ACTION_PROCESS_TEXT = "android.intent.action.PROCESS_TEXT"
            const val EXTRA_PROCESS_TEXT = "android.intent.extra.PROCESS_TEXT"
        }
    }
    object OpenableColumns { const val DISPLAY_NAME = "_display_name" }
    class ContentResolver(val sources: Map<Uri, Source>) {
        data class Source(val name: String, val mime: String, val bytes: ByteArray)
        val opened = mutableListOf<Uri>()
        fun getType(uri: Uri) = sources[uri]?.mime
        fun query(uri: Uri, projection: Array<String>, selection: String?, args: Array<String>?, sort: String?): Cursor? = sources[uri]?.let { Cursor(it.name) }
        fun openInputStream(uri: Uri): ByteArrayInputStream? { opened.add(uri); return sources[uri]?.bytes?.let(::ByteArrayInputStream) }
        class Cursor(val name: String) : AutoCloseable {
            fun moveToFirst() = true
            fun isNull(column: Int) = false
            fun getString(column: Int) = name
            override fun close() {}
        }
    }

    /* PRODUCTION_SHARE_INTAKE */

    fun run(root: File): Int {
        var checks = 0
        fun yes(value: Boolean, why: String) { check(value) { why }; checks++ }
        val image = Uri("content://sender/image")
        val pdf = Uri("content://sender/pdf")
        val other = Uri("content://sender/other")
        val markdown = Uri("content://sender/markdown")
        val imageBytes = byteArrayOf(-119, 80, 78, 71, 0, -1)
        val pdfBytes = "%PDF-1.7\n\u0000whole".toByteArray()
        val resolver = ContentResolver(mapOf(
            image to ContentResolver.Source("picture.png", "image/png", imageBytes),
            pdf to ContentResolver.Source("paper.pdf", "application/pdf", pdfBytes),
            other to ContentResolver.Source("unsupported.bin", "application/octet-stream", byteArrayOf(1)),
            markdown to ContentResolver.Source("plan.md", "application/octet-stream", "# Plan\r\n".toByteArray()),
        ))
        var sequence = 0
        fun stage(intent: Intent): Pair<NativeShareInbox, List<NativeShareInbox.Entry>> {
            val batch = "2391e9ab-5e44-4d23-a46a-" + (++sequence).toString().padStart(12, '0')
            val inbox = NativeShareInbox(File(root, "intent-$sequence"))
            inbox.stage(batch, sharedNoteInputs(intent, resolver))
            val reopened = NativeShareInbox(File(root, "intent-$sequence"))
            return reopened to reopened.list()
        }
        val words = "\uFEFFShared text\r\n日本語 🐝  \r\n"
        val (textInbox, textRows) = stage(Intent(Intent.ACTION_SEND, "text/plain", extras = mapOf(Intent.EXTRA_TEXT to words)))
        yes(textRows.size == 1 && textInbox.read(textRows.single().id, 0, textRows.single().size.toInt()).contentEquals(words.toByteArray()), "ACTION_SEND text changed before the Notes owner")
        for ((uri, bytes) in listOf(image to imageBytes, pdf to pdfBytes)) {
            val (inbox, rows) = stage(Intent(Intent.ACTION_SEND, resolver.getType(uri), extras = mapOf(Intent.EXTRA_STREAM to uri)))
            yes(rows.size == 1 && inbox.read(rows.single().id, 0, rows.single().size.toInt()).contentEquals(bytes), "ACTION_SEND dropped or changed a shared file")
        }
        val (selected, selectedRows) = stage(Intent(Intent.ACTION_PROCESS_TEXT, "text/plain", extras = mapOf(Intent.EXTRA_PROCESS_TEXT to words)))
        yes(selectedRows.size == 1 && selected.read(selectedRows.single().id, 0, selectedRows.single().size.toInt()).contentEquals(words.toByteArray()), "selected text changed or was dropped before the Notes owner")
        val (typed, typedRows) = stage(Intent(Intent.ACTION_SEND, "text/markdown", extras = mapOf(Intent.EXTRA_STREAM to markdown)))
        yes(typedRows.singleOrNull()?.mime == "text/markdown" && typed.read(typedRows.single().id, 0, typedRows.single().size.toInt()).contentEquals("# Plan\r\n".toByteArray()),
            "a shared Markdown file typed by its sender was refused for its provider's generic type")
        val caption = "Caption\r\n日本語 🐝  "
        val (multiple, rows) = stage(Intent(Intent.ACTION_SEND_MULTIPLE, "*/*", ClipData(ClipData.Item(image), ClipData.Item(pdf)),
            mapOf(Intent.EXTRA_STREAM to arrayListOf<Parcelable>(image, image), Intent.EXTRA_TEXT to caption)))
        yes(rows.size == 2 && rows.map { it.mime } == listOf("image/png", "application/pdf"), "multiple share did not preserve its distinct granted URI set")
        yes(multiple.read(rows[0].id, 0, rows[0].size.toInt()).contentEquals(imageBytes) && multiple.read(rows[1].id, 0, rows[1].size.toInt()).contentEquals(pdfBytes), "multiple share bytes changed")
        yes(rows[0].caption == caption && rows[1].caption.isEmpty(), "caption was lost or copied onto every shared item")
        val (_, cancelled) = stage(Intent(Intent.ACTION_SEND, "text/plain"))
        yes(cancelled.isEmpty(), "cancelled Intent created an inbox entry")
        val malformed = object : Parcelable {}
        for ((intent, why) in listOf(
            Intent(Intent.ACTION_SEND_MULTIPLE, "*/*", extras = mapOf(Intent.EXTRA_STREAM to arrayListOf<Parcelable>(image, other))) to "bad member MIME accepted a partial batch",
            Intent(Intent.ACTION_SEND_MULTIPLE, "image/png", extras = mapOf(Intent.EXTRA_STREAM to arrayListOf<Parcelable>(image, Uri("file:///private/picture.png")))) to "a non-content URI crossed the share grant boundary",
            Intent(Intent.ACTION_SEND_MULTIPLE, "image/png", extras = mapOf(Intent.EXTRA_STREAM to arrayListOf<Parcelable>(image, malformed))) to "a malformed parcelable accepted a partial batch",
            Intent(Intent.ACTION_SEND, "image/png", extras = mapOf(Intent.EXTRA_STREAM to malformed)) to "a non-URI single stream was admitted",
            Intent(Intent.ACTION_SEND, "text/plain", extras = mapOf(Intent.EXTRA_STREAM to "malformed", Intent.EXTRA_TEXT to "caption")) to "malformed declared stream became a caption-only note",
            Intent(Intent.ACTION_SEND_MULTIPLE, "image/png", ClipData(ClipData.Item(image)), mapOf(Intent.EXTRA_STREAM to "malformed")) to "malformed stream container accepted the ClipData subset",
        )) {
            val opened = resolver.opened.size
            yes(runCatching { stage(intent) }.isFailure && resolver.opened.size == opened, why)
            yes(!File(root, "intent-$sequence/shared-notes").exists(), "invalid Intent published an incomplete batch")
        }
        return checks
    }
}

fun main() {
    val root = Files.createTempDirectory("rapier-share-witness").toFile()
    var checks = 0
    fun yes(value: Boolean, why: String) { check(value) { why }; checks++ }
    try {
        var inbox = NativeShareInbox(root)
        val payloads = listOf("# shared\r\n\uFEFFwords 🐝\n".toByteArray(), byteArrayOf(-119, 80, 78, 71, 0, -1), "%PDF-1.7\nwhole\u0000bytes".toByteArray())
        val kinds = listOf("text/markdown", "image/png", "application/pdf")
        val names = listOf("shared.md", "picture.png", "paper.pdf")
        val batch = "8e1d4702-bec6-4fa1-91d3-53b2ec52e26e"
        inbox.stage(batch, payloads.indices.map { i -> NativeShareInbox.Input(names[i], kinds[i]) { ByteArrayInputStream(payloads[i]) } })
        inbox = NativeShareInbox(root)
        yes(inbox.list().size == 3, "cold page lost a shared input")
        val notes = linkedMapOf<String, ByteArray>()
        val rows = inbox.list()
        for ((i, row) in rows.withIndex()) {
            val bytes = inbox.read(row.id, 0, row.size.toInt())
            yes(bytes.contentEquals(payloads[i]), "share bytes changed before the note owner")
            notes.putIfAbsent(row.id, bytes)
            inbox = NativeShareInbox(root)
            notes.putIfAbsent(row.id, inbox.read(row.id, 0, row.size.toInt()))
            inbox.ack(row.id, row.digest)
            yes(notes[row.id]!!.contentEquals(payloads[i]), "note bytes changed on retry")
        }
        yes(notes.size == 3 && inbox.list().isEmpty(), "share did not make exactly one note per input")
        inbox.stage(batch, listOf(NativeShareInbox.Input("ignored.md", "text/plain") { error("consumed launch read again") }))
        yes(inbox.list().isEmpty(), "Activity recreation duplicated a consumed share")
        inbox.stage("781f0a96-c841-46f6-87bb-18fd31bbed20", emptyList())
        yes(inbox.list().isEmpty() && notes.size == 3, "cancelled share made a note")
        val broken = "b2e98365-3aa0-4b40-838e-870914a75f83"
        yes(runCatching { inbox.stage(broken, listOf(
            NativeShareInbox.Input("first.md", "text/plain") { ByteArrayInputStream(byteArrayOf(1)) },
            NativeShareInbox.Input("bad.pdf", "application/pdf") { error("provider revoked") })) }.isFailure,
            "revoked provider silently committed a partial batch")
        yes(inbox.list().isEmpty(), "partial share was offered to the page")
        yes(runCatching { inbox.read("../escape", 0, 1) }.isFailure, "share reader escaped its inbox")
        val live = "45d2a04f-83af-4318-b47c-454cab339d64"
        inbox.stage(live, listOf(NativeShareInbox.Input("a.md", "text/plain") { ByteArrayInputStream(byteArrayOf(7, 8)) }))
        val entry = inbox.list().single()
        yes(runCatching { inbox.ack(entry.id, "0".repeat(64)) }.isFailure && inbox.list().size == 1,
            "wrong acknowledgement discarded pending bytes")
        yes(runCatching { inbox.read(entry.id, 1, 2) }.isFailure, "out-of-range read was accepted")
        checks += ShareIntentWitness.run(root)
        println("{\"shareChecks\":$checks}")
    } finally { root.deleteRecursively() }
}
