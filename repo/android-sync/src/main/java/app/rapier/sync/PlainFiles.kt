package app.rapier.sync

import java.io.File

data class PlainFile(val name: String, val rev: String, val size: Long, val id: String? = null)
data class GitHubCensus(val place: String, val expectedHead: String, val areas: Map<String, List<PlainFile>>)
class PlainRead(val bytes: ByteArray, val rev: String, val name: String? = null, val id: String? = null) {
    val sha256: String get() = SyncPolicy.digest(bytes)
}
sealed class PlainCondition { object IfAbsent : PlainCondition(); data class IfRev(val rev: String) : PlainCondition() }
data class DriveCreate(val id: String, val parent: String)
interface PlainCreateOperation {
    val destinationId: String
    val area: String
    val name: String
    val attempted: Boolean
    fun readDriveCreate(): DriveCreate?
    fun reserveDriveCreate(parent: String, allocate: () -> String): DriveCreate
}
interface PlainStore : AutoCloseable {
    fun pause() {}
    fun resume() {}
    fun beginPoll() {}
    override fun close() {}
    fun <T> withAdmission(admission: () -> Unit, action: () -> T): T {
        admission()
        return action().also { admission() }
    }
    fun <T> withCreateOperation(operation: PlainCreateOperation?, action: () -> T): T = action()
    fun connect() {}
    fun list(area: String): List<PlainFile>
    fun get(area: String, name: String): PlainRead?
    fun markers(): List<PlainRead> = listOfNotNull(get("notes", SyncProtocol.PLAIN_MARKER))
    fun markerRows(): List<PlainFile> = list("notes").filter { it.name == SyncProtocol.PLAIN_MARKER }
    fun writeMarkerRows(): List<PlainFile>? = null
    fun put(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit = {}): String
    fun putAndRead(area: String, name: String, bytes: ByteArray, condition: PlainCondition, beforeWrite: () -> Unit = {}): Pair<String, PlainRead?> =
        put(area, name, bytes, condition, beforeWrite) to null
    fun remove(area: String, name: String, ifRev: String, beforeWrite: () -> Unit = {}): Boolean
}
open class PlainConflict : Exception("The file changed since it was read; nothing was replaced.")

interface CaseRenameStore : PlainStore {
    val caseRenameTemp: Boolean get() = false
    fun locate(area: String, id: String): PlainFile?
    fun move(area: String, id: String, to: String, ifRev: String): PlainFile
}

object PlainMarkers {
    private val FORMAT = Regex("[a-f0-9]{32}\n")
    private fun changed(): Nothing = throw Refusal("AUTHORITY", "The connected storage changed. The original files are kept.")
    private fun identity(markers: List<PlainRead>): String? = markers.map { marker ->
        if (marker.bytes.size != 33) changed()
        val text = String(marker.bytes, Charsets.UTF_8)
        if (!FORMAT.matches(text)) changed()
        text.dropLast(1)
    }.minOrNull()
    fun current(store: PlainStore): String? = identity(store.markers())
    fun check(store: PlainStore, expected: String) {
        if (!SyncPolicy.opaqueId.matches(expected) || current(store) != expected) changed()
    }
    class Guard(private val expected: String) {
        private var revisions: List<Pair<String, Long>>? = null
        private val pass = java.util.concurrent.atomic.AtomicLong()
        private var writingPass = -1L
        private var heldPass = -1L
        private var held: Refusal? = null
        fun beginPass() { pass.incrementAndGet() }
        private fun admit(at: Long) {
            if (at != pass.get()) throw Refusal("PAUSED", "The marker pass changed; the original files are kept.")
            if (heldPass == at) throw held!!
        }
        private fun hold(at: Long, error: Refusal): Nothing {
            heldPass = at; held = error
            throw error
        }
        private fun read(store: PlainStore) {
            val markers = store.markers()
            if (!SyncPolicy.opaqueId.matches(expected) || identity(markers) != expected) changed()
            if (markers.any { !SyncProtocol.PLAIN_REVISION.matches(it.rev) }) changed()
            revisions = markers.map { it.rev to it.bytes.size.toLong() }.sortedWith(compareBy({ it.first }, { it.second }))
        }
        @Synchronized fun check(store: PlainStore) {
            val at = pass.get()
            admit(at)
            try {
                if (revisions == null) read(store)
                admit(at)
                repeat(3) {
                    val rows = store.markerRows()
                    if (rows.any { it.name != SyncProtocol.PLAIN_MARKER || it.size != 33L || !SyncProtocol.PLAIN_REVISION.matches(it.rev) }) changed()
                    val listed = rows.map { it.rev to it.size }.sortedWith(compareBy({ it.first }, { it.second }))
                    if (listed != revisions) read(store)
                    if (listed == revisions) { admit(at); return }
                    store.beginPoll()
                }
                changed()
            } catch (error: Refusal) {
                if (error.code == "AUTHORITY") hold(at, error)
                throw error
            }
        }
        @Synchronized fun beforeWrite(store: PlainStore) {
            val at = pass.get()
            admit(at)
            if (writingPass == at) return
            try {
                val proved = revisions ?: changed()
                val fresh = store.writeMarkerRows()
                if (fresh == null) {
                    read(store)
                    if (revisions != proved) changed()
                } else {
                    if (fresh.any { it.name != SyncProtocol.PLAIN_MARKER || it.size != 33L || !SyncProtocol.PLAIN_REVISION.matches(it.rev) }) changed()
                    val listed = fresh.map { it.rev to it.size }.sortedWith(compareBy({ it.first }, { it.second }))
                    if (listed != proved) changed()
                }
                admit(at)
                writingPass = at
            } catch (error: Refusal) { hold(at, error) }
        }
    }
    fun bind(store: PlainStore, expected: String?): String {
        if (expected != null) { check(store, expected); return expected }
        current(store)?.let { return it }
        store.connect()
        try { store.put("notes", SyncProtocol.PLAIN_MARKER, (Durable.random() + "\n").toByteArray(Charsets.UTF_8), PlainCondition.IfAbsent) }
        catch (_: PlainConflict) {   }
        return current(store) ?: changed()
    }
}


internal class PlainPoll(private val refresh: () -> Unit) {
    @Volatile private var generation = 0L
    private var ready = -1L
    fun begin() { generation++ }
    @Synchronized fun read() {
        val current = generation
        if (current == 0L || ready != current) { refresh(); ready = current }
    }
}

internal fun clearPlainStages(root: File, durability: FileDurability = Durable.JVM) {
    for (name in listOf("pages", "downloads")) {
        val dir = File(root, name)
        if (!dir.exists()) continue
        if (!dir.isDirectory) throw Refusal("STORAGE", "Private staging is unavailable.")
        val files = dir.listFiles() ?: throw Refusal("STORAGE", "Private staging is unavailable.")
        for (file in files) if (Regex("plain-[A-Za-z0-9_-]+\\.part").matches(file.name) &&
            java.nio.file.Files.isRegularFile(file.toPath(), java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
            if (!file.delete()) throw Refusal("STORAGE", "Private staging is unavailable.")
        }
        durability.syncDirectory(dir)
    }
}

data class PlainDestination(val id: String, val service: String, val account: String, val folder: String, val marker: String = "")

class PlainDestinations(private val root: File, private val durability: FileDurability = Durable.JVM) {
    companion object {
        val SERVICES = setOf("cloudflare", "icloud", "github", "dropbox", "drive", "onedrive", "webdav", "s3", "r2", "workspace")
        private val TEXT = Regex("[^\\x00-\\x1f\\x7f]{1,1024}")
    }
    init { if (!root.isDirectory && !root.mkdirs()) throw Refusal("STORAGE", "Private destination storage is unavailable.") }

    @Synchronized fun approve(service: String, account: String, folder: String, conditionalWritesChecked: Boolean, notPrivateAcknowledged: Boolean, marker: String,
        prepare: ((String, Boolean) -> Unit)? = null): String {
        if (service !in SERVICES || !TEXT.matches(account) || !TEXT.matches(folder) || !SyncPolicy.opaqueId.matches(marker)) throw Refusal("AUTHORITY", "Choose a service and a folder to sync.")
        if (!conditionalWritesChecked) throw Refusal("CONDITIONAL", "This storage cannot sync safely. Nothing was approved.")
        if (!notPrivateAcknowledged) throw Refusal("CONSENT", "Confirm this folder before choosing it.")
        all().firstOrNull { it.service == service && it.account == account && it.folder == folder }?.let {
            if (it.marker != marker) throw Refusal("AUTHORITY", "The connected storage changed. The original files are kept.")
            prepare?.invoke(it.id, true)
            return it.id
        }
        val id = Durable.random()
        prepare?.invoke(id, false)
        durability.write(File(root, id), seal(encode(PlainDestination(id, service, account, folder, marker))))
        return id
    }

    @Synchronized fun resolve(id: String): PlainDestination {
        if (!SyncPolicy.opaqueId.matches(id)) throw Refusal("AUTHORITY", "Choose the sync folder approved in Rapier Sync.")
        val file = File(root, id)
        if (!file.isFile) throw Refusal("NOT_CONFIGURED", "Open Rapier Sync and choose a folder to sync.")
        val found = decode(open(file.readBytes()))
        if (found.id != id) throw damaged()
        return found
    }

    @Synchronized fun forget(id: String) {
        resolve(id)
        val file = File(root, id)
        if (!file.delete()) throw Refusal("STORAGE", "Private destination storage is unavailable.")
        durability.syncDirectory(root)
        if (file.exists()) throw Refusal("STORAGE", "Private destination storage is unavailable.")
    }
    @Synchronized fun approved(): List<PlainDestination> = all().sortedBy { it.id }

    private fun all() = (root.listFiles() ?: throw Refusal("STORAGE", "Private destination storage is unavailable."))
        .filter { SyncPolicy.opaqueId.matches(it.name) }.map { resolve(it.name) }
    private fun damaged() = Refusal("STORAGE", "An approved sync record is damaged. It was kept for review.")
    private fun encode(d: PlainDestination) = "rapier-plain-destination 2\nid ${d.id}\nservice ${d.service}\naccount ${d.account}\nfolder ${d.folder}\nmarker ${d.marker}\nconditional checked\nnot-private acknowledged\n"
    private fun decode(text: String): PlainDestination {
        val lines = text.removeSuffix("\n").split('\n')
        val fields = lines.drop(1).associate { it.substringBefore(' ') to it.substringAfter(' ', "") }
        if (lines.first() != "rapier-plain-destination 2" || fields.size != lines.size - 1) throw damaged()
        val found = PlainDestination(fields["id"] ?: throw damaged(), fields["service"] ?: throw damaged(), fields["account"] ?: throw damaged(), fields["folder"] ?: throw damaged(), fields["marker"] ?: throw damaged())
        if (found.service !in SERVICES || !SyncPolicy.opaqueId.matches(found.marker) || encode(found) != text) throw damaged()
        return found
    }
    private fun seal(text: String) = (text + "sha256 " + SyncPolicy.digest(text.toByteArray(Charsets.UTF_8)) + "\n").toByteArray(Charsets.UTF_8)
    private fun open(bytes: ByteArray): String {
        val text = String(bytes, Charsets.UTF_8); val at = text.lastIndexOf("sha256 ")
        if (at < 0 || !text.endsWith("\n") || text.substring(at + 7, text.length - 1) != SyncPolicy.digest(text.substring(0, at).toByteArray(Charsets.UTF_8))) throw damaged()
        return text.substring(0, at)
    }
}

class PlainVerbs(val destinations: PlainDestinations, private val open: (PlainDestination) -> PlainStore) {
    companion object { const val MAX_BYTES = 150_000_000L; const val MAX_FILES = 100_000 }
    private val stores = java.util.concurrent.ConcurrentHashMap<String, PlainStore>()
    private val markers = java.util.concurrent.ConcurrentHashMap<String, PlainMarkers.Guard>()
    private val lifecycle = Any()
    private var paused = false
    private var closed = false
    internal data class MediaProof(val size: Long, val sha256: String, val rev: String)
    private sealed class CachedMedia { object Missing : CachedMedia(); class Present(val proof: MediaProof) : CachedMedia() }
    private val mediaPass = java.util.concurrent.ConcurrentHashMap<Triple<String, String, String>, CachedMedia>()
    private var epoch = 0L
    private var polling = false
    private var drainPassDepth = 0
    private val operationAdmission = ThreadLocal<(() -> Unit)?>()
    private fun passActive(): Boolean = synchronized(lifecycle) { polling || drainPassDepth > 0 }
    internal fun <T> withDrainPass(action: () -> T): T {
        synchronized(lifecycle) { drainPassDepth++ }
        return try { action() } finally {
            synchronized(lifecycle) {
                drainPassDepth--
                if (!polling && drainPassDepth == 0) mediaPass.clear()
            }
        }
    }
    internal fun recordMedia(destination: String, area: String, name: String, read: PlainRead?) {
        if (area !in setOf("attachments", "audio", ".rapier-settings") || !passActive()) return
        mediaPass[Triple(destination, area, name)] = if (read == null) CachedMedia.Missing
            else CachedMedia.Present(MediaProof(read.bytes.size.toLong(), read.sha256, read.rev))
    }
    private fun invalidateMedia(destination: String, area: String, name: String) {
        if (area in setOf("attachments", "audio", ".rapier-settings")) mediaPass.remove(Triple(destination, area, name))
    }
    private val createOperation = ThreadLocal<PlainCreateOperation?>()
    internal fun <T> withCreateOperation(operation: PlainCreateOperation?, action: () -> T): T {
        val previous = createOperation.get()
        if (operation == null) createOperation.remove() else createOperation.set(operation)
        return try { action() } finally {
            if (previous == null) createOperation.remove() else createOperation.set(previous)
        }
    }
    internal fun <T> withAdmission(admission: () -> Unit, action: () -> T): T {
        val previous = operationAdmission.get()
        val check = { previous?.invoke(); admission() }
        check(); operationAdmission.set(check)
        return try { CredentialAdmission.withAdmission(check) { action().also { check() } } } finally {
            if (previous == null) operationAdmission.remove() else operationAdmission.set(previous)
        }
    }
    fun admit() = synchronized(lifecycle) { if (paused || closed) throw Refusal("PAUSED", "Sync is paused.") }
    fun admission(): () -> Unit = synchronized(lifecycle) {
        admit()
        val admitted = epoch
        val check: () -> Unit = { synchronized(lifecycle) { admit(); if (admitted != epoch) throw Refusal("PAUSED", "Sync is paused.") } }
        check
    }
    fun admitDestination(id: String) = synchronized(lifecycle) { admit(); destinations.resolve(id); Unit }
    private fun store(id: String): PlainStore = synchronized(lifecycle) {
        admit()
        val found = destinations.resolve(id)
        stores.getOrPut(found.id) { open(found).also { if (polling) it.beginPoll() } }
    }
    private fun <T> operation(id: String, action: (PlainStore) -> T): T {
        val lifecycleAdmission = admission()
        val externalAdmission = operationAdmission.get()
        val admitted = { externalAdmission?.invoke(); lifecycleAdmission() }
        admitted()
        val target = store(id)
        return target.withAdmission(admitted) {
            target.withCreateOperation(createOperation.get()?.takeIf { it.destinationId == id }) {
                if (!synchronized(lifecycle) { polling }) { target.beginPoll(); markerGuard(id).beginPass() }
                marker(id, target)
                action(target)
            }
        }
    }
    private fun markerGuard(id: String) = markers.getOrPut(id) { PlainMarkers.Guard(destinations.resolve(id).marker) }
    private fun marker(id: String, store: PlainStore) = markerGuard(id).check(store)
    fun beginPoll() = synchronized(lifecycle) {
        admit()
        mediaPass.clear()
        stores.values.forEach { it.beginPoll() }; markers.values.forEach { it.beginPass() }; polling = true
    }
    internal fun <T> withWorkerPoll(action: () -> T): T {
        val started = synchronized(lifecycle) {
            if (polling) false else {
                admit()
                mediaPass.clear()
                stores.values.forEach { it.beginPoll() }; markers.values.forEach { it.beginPass() }; polling = true
                true
            }
        }
        return try { action() } finally {
            if (started) synchronized(lifecycle) { polling = false; if (drainPassDepth == 0) mediaPass.clear() }
        }
    }
    fun pause() = synchronized(lifecycle) { paused = true; epoch++; mediaPass.clear(); stores.values.forEach { it.pause() } }
    fun resume() = synchronized(lifecycle) {
        if (closed) throw Refusal("PAUSED", "Sync is paused.")
        stores.values.forEach { it.resume() }; paused = false
        beginPoll()
    }
    fun close() = synchronized(lifecycle) { closed = true; paused = true; epoch++; mediaPass.clear(); stores.values.forEach { it.close() }; stores.clear(); markers.clear() }
    fun forget(id: String) = synchronized(lifecycle) {
        mediaPass.keys.removeIf { it.first == id }
        stores.remove(id)?.close()
        markers.remove(id)
        destinations.forget(id)
    }
    fun status(): List<String> = destinations.approved().map { "${it.id}/${it.service}/${it.marker}" }
    private fun gitHubPlace(destination: String, target: GitHubPlainStore): String {
        val marker = destinations.resolve(destination).marker
        val provider = org.json.JSONArray(target.place())
        return SyncProtocol.gitHubPlace(destination, marker, provider.getString(1), provider.getString(2), provider.getString(3))
    }
    fun requireGitHubPlace(destination: String, place: String) {
        val target = store(destination) as? GitHubPlainStore ?: throw Refusal("AUTHORITY", "The queued batch is not a GitHub destination.")
        if (gitHubPlace(destination, target) != place) throw Refusal("AUTHORITY", "The approved GitHub destination changed.")
    }
    fun gitHubCensus(destination: String): GitHubCensus {
        val prepared = store(destination) as? GitHubPlainStore ?: throw Refusal("AUTHORITY", "Choose the approved GitHub destination.")
        prepared.beginPoll(); markerGuard(destination).beginPass()
        return operation(destination) { source ->
        val target = source as? GitHubPlainStore ?: throw Refusal("AUTHORITY", "Choose the approved GitHub destination.")
        var head: String? = null
        val areas = linkedMapOf<String, List<PlainFile>>()
        for (area in listOf("notes", "attachments", "audio", ".rapier-settings")) {
            val files = target.list(area).filter { it.name != SyncProtocol.PLAIN_MARKER }
            if (area == ".rapier-settings" && files.isEmpty()) continue
            if (files.size > MAX_FILES || files.map { it.name }.toSet().size != files.size) throw Refusal("LISTING", "The GitHub listing is incomplete.")
            for (file in files) { name(area, file.name); rev(file.rev, "The listing"); if (file.size < 0) throw Refusal("LISTING", "The GitHub listing is unreadable.") }
            val observed = target.observedHead()
            if (head != null && head != observed) throw Refusal("BUSY", "GitHub changed while its complete listing was read.")
            head = observed; areas[area] = files
        }
        GitHubCensus(gitHubPlace(destination, target), head!!, areas)
        }
    }
    internal fun recoverGitHub(destination: String, census: GitHubCensus, place: String, original: String, tag: String,
        writes: List<GitHubJournalWrite>): GitHubBatchResult? = operation(destination) { source ->
        val target = source as? GitHubPlainStore ?: throw Refusal("AUTHORITY", "Choose the approved GitHub destination.")
        if (census.place != place || gitHubPlace(destination, target) != place) throw Refusal("AUTHORITY", "The approved GitHub destination changed.")
        target.recoverBatch(census.expectedHead, original, tag, writes)
    }
    internal fun publishGitHub(destination: String, place: String, expectedHead: String, tag: String,
        writes: List<GitHubJournalWrite>, beforeWrite: () -> Unit): GitHubBatchResult {
        if (!Regex("[a-f0-9]{40}").matches(expectedHead)) throw Refusal("CONDITIONAL", "The queued GitHub batch needs its original observed head.")
        val target = store(destination) as? GitHubPlainStore ?: throw Refusal("AUTHORITY", "The queued batch is not a GitHub destination.")
        if (gitHubPlace(destination, target) != place) throw Refusal("AUTHORITY", "The approved GitHub destination changed.")
        return try { target.withExpectedHead(expectedHead) {
            operation(destination) { current ->
                if (current !== target) throw Refusal("AUTHORITY", "The approved GitHub destination changed.")
                val fence = { markerGuard(destination).beforeWrite(target); beforeWrite() }
                if (writes.size == 1 && writes.single().bytes.size > GitHubPlainStore.MAX_BATCH_BYTES)
                    target.commitSingle(writes.single(), tag, fence)
                else target.commitBatch(writes, tag, fence)
            }
        } } catch (error: PlainConflict) { throw Refusal("CONFLICT", "The original GitHub head or condition changed; the batch is kept.").initCause(error) }
    }
    private fun name(area: String, name: String, listing: Boolean = false) = try { SyncProtocol.plainName(area, name, listing) } catch (error: ProtocolRefusal) { throw Refusal(error.code, error.message ?: "") }
    private fun rev(value: String?, what: String): String = value?.takeIf { SyncProtocol.PLAIN_REVISION.matches(it) } ?: throw Refusal("PROTOCOL", "$what is not a revision.")
    private fun area(value: String) { if (value !in SyncProtocol.AREAS) throw Refusal("AUTHORITY", "Sync keeps notes, attachments and recordings only.") }

    fun list(destination: String, area: String): List<PlainFile> {
        area(area)
        val files = operation(destination) { it.list(area) }.filter { it.name != SyncProtocol.PLAIN_MARKER }
        if (files.size > MAX_FILES) throw Refusal("TOO_LARGE", "The folder holds too many files to sync.")
        val seen = HashSet<String>()
        for (file in files) {
            name(area, file.name, listing = true); rev(file.rev, "The listing")
            if (file.size < 0 || !seen.add(file.name)) throw Refusal("AUTHORITY", "The listing named a file outside the folder.")
        }
        return files
    }

    fun get(destination: String, area: String, name: String): PlainRead? {
        name(area, name)
        val read = operation(destination) { it.get(area, name) } ?: run {
            recordMedia(destination, area, name, null)
            return null
        }
        if (read.bytes.size > MAX_BYTES) throw Refusal("TOO_LARGE", "The file is too large to sync. Nothing was read.")
        rev(read.rev, "The answer")
        recordMedia(destination, area, name, read)
        return read
    }
    internal fun media(destination: String, area: String, name: String): MediaProof? {
        name(area, name)
        if (area !in setOf("attachments", "audio", ".rapier-settings")) throw Refusal("AUTHORITY", "Media checks cover attachments, recordings and settings assets only.")
        operationAdmission.get()?.invoke()
        admitDestination(destination)
        if (passActive()) mediaPass[Triple(destination, area, name)]?.let { cached ->
            return when (cached) {
                CachedMedia.Missing -> null
                is CachedMedia.Present -> cached.proof
            }
        }
        val read = get(destination, area, name) ?: return null
        return MediaProof(read.bytes.size.toLong(), read.sha256, read.rev)
    }

    private fun caseStore(store: PlainStore) = store as? CaseRenameStore ?: throw Refusal("CAPABILITY", "This storage does not offer a native rename.")
    private fun moveName(store: CaseRenameStore, area: String, file: String, operationId: String?) {
        val temporary = store.caseRenameTemp && operationId != null && file == ".rapier-case-" + operationId
        name(area, file, listing = temporary)
        if (file.startsWith(".") && file != ".rapier-cards.json" && file != ".rapier-settings.json" && !temporary) throw Refusal("AUTHORITY", "The rename named a private file.")
    }
    private fun located(store: CaseRenameStore, area: String, id: String, operationId: String?): PlainFile? =
        store.locate(area, id)?.also { row ->
            if (row.id != id) throw Refusal("AUTHORITY", "The storage returned a different file.")
            moveName(store, area, row.name, operationId)
        }
    fun locate(destination: String, area: String, id: String, operationId: String?): PlainFile? {
        area(area)
        if (operationId != null && !SyncPolicy.opaqueId.matches(operationId)) throw Refusal("CONDITIONAL", "The rename operation is invalid.")
        return operation(destination) { located(caseStore(it), area, id, operationId) }
    }
    fun move(destination: String, area: String, from: String, to: String, id: String, ifRev: String, operationId: String): PlainFile {
        area(area); rev(ifRev, "The condition")
        if (!SyncPolicy.opaqueId.matches(operationId)) throw Refusal("CONDITIONAL", "A rename needs its journaled operation.")
        invalidateMedia(destination, area, from); invalidateMedia(destination, area, to)
        return try { operation(destination) { target ->
            val store = caseStore(target)
            moveName(store, area, from, operationId); moveName(store, area, to, operationId)
            PlainMarkers.check(store, destinations.resolve(destination).marker)
            val source = located(store, area, id, operationId)
            if (source == null || source.name != from || source.rev != ifRev) throw PlainConflict()
            store.move(area, id, to, ifRev).also {
                if (it.id != id || it.name != to) throw Refusal("RESPONSE", "The storage did not confirm the renamed file.")
            }
        } } catch (_: PlainConflict) { throw Refusal("CONFLICT", "The file changed before it could be renamed.") }
    }

    fun put(destination: String, area: String, name: String, bytes: ByteArray, byteCount: Long, sha256: String, ifAbsent: Boolean, ifRev: String?, beforeWrite: () -> Unit = {}): String {
        name(area, name)
        if (ifAbsent == (ifRev != null)) throw Refusal("CONDITIONAL", "A file is written only as new or over the revision last read.")
        val condition = if (ifAbsent) PlainCondition.IfAbsent else PlainCondition.IfRev(rev(ifRev, "The condition"))
        if (byteCount !in 0..MAX_BYTES || bytes.size.toLong() != byteCount) throw Refusal("DIGEST", "The file did not arrive whole; nothing was written.")
        if (!Regex("[a-f0-9]{64}").matches(sha256) || SyncPolicy.digest(bytes) != sha256) throw Refusal("DIGEST", "The file did not arrive whole; nothing was written.")
        invalidateMedia(destination, area, name)
        return try { rev(operation(destination) { it.put(area, name, bytes, condition) { invalidateMedia(destination, area, name); beforeWrite(); markerGuard(destination).beforeWrite(it) } }, "The answer") } catch (_: PlainConflict) { throw Refusal("CONFLICT", "The file changed since it was read; nothing was replaced.") }
    }
    internal fun putConfirmed(destination: String, area: String, name: String, bytes: ByteArray, byteCount: Long, sha256: String,
        ifAbsent: Boolean, ifRev: String?, beforeWrite: () -> Unit = {}): PlainRead? {
        name(area, name)
        if (ifAbsent == (ifRev != null)) throw Refusal("CONDITIONAL", "A file is written only as new or over the revision last read.")
        val condition = if (ifAbsent) PlainCondition.IfAbsent else PlainCondition.IfRev(rev(ifRev, "The condition"))
        if (byteCount !in 0..MAX_BYTES || bytes.size.toLong() != byteCount) throw Refusal("DIGEST", "The file did not arrive whole; nothing was written.")
        if (!Regex("[a-f0-9]{64}").matches(sha256) || SyncPolicy.digest(bytes) != sha256) throw Refusal("DIGEST", "The file did not arrive whole; nothing was written.")
        invalidateMedia(destination, area, name)
        val (written, readback) = try {
            operation(destination) { it.putAndRead(area, name, bytes, condition) { invalidateMedia(destination, area, name); beforeWrite(); markerGuard(destination).beforeWrite(it) } }
        } catch (_: PlainConflict) { throw Refusal("CONFLICT", "The file changed since it was read; nothing was replaced.") }
        val checkedRev = rev(written, "The answer")
        if (readback == null) return get(destination, area, name)
        if (readback.bytes.size > MAX_BYTES) throw Refusal("TOO_LARGE", "The file is too large to sync. Nothing was read.")
        if (rev(readback.rev, "The answer") != checkedRev) throw Refusal("UNCONFIRMED", "The transfer outcome needs review. The original is kept.")
        recordMedia(destination, area, name, readback)
        return readback
    }

    fun remove(destination: String, area: String, name: String, ifRev: String, beforeWrite: () -> Unit = {}): Boolean {
        name(area, name)
        val at = rev(ifRev, "The condition")
        invalidateMedia(destination, area, name)
        return try { operation(destination) { it.remove(area, name, at) { invalidateMedia(destination, area, name); beforeWrite(); markerGuard(destination).beforeWrite(it) } } } catch (_: PlainConflict) { throw Refusal("CONFLICT", "The file changed since it was read; nothing was removed.") }
    }
}
