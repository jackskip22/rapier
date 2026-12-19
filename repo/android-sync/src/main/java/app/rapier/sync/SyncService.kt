package app.rapier.sync

import android.app.Service
import android.content.Intent
import android.os.Binder
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.os.ParcelFileDescriptor
import android.system.Os
import android.system.OsConstants
import android.system.ErrnoException
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit

class SyncService : Service() {
    class Runtime(val plain: PlainVerbs, val spool: PlainSpool, val outbox: PlainOutbox? = null) : AutoCloseable {
        internal val gate = Semaphore(1, true)
        private val control = Any()
        private val generations = HashMap<String, Long>()
        private var personPaused = false
        private fun transition(id: String, generation: Long, action: () -> Unit) = synchronized(control) {
            if (!SyncPolicy.opaqueId.matches(id) || generation < 0) throw Refusal("PROTOCOL", "Sync is paused.")
            val previous = generations[id]
            if (previous != null && generation < previous) throw Refusal("PAUSED", "Sync is paused.")
            if (previous == null && generations.size >= 1024) throw Refusal("BUSY", "Sync is paused.")
            generations[id] = generation
            action()
        }
        fun pause(id: String, generation: Long) = transition(id, generation) { personPaused = true; plain.pause(); outbox?.pause() }
        fun detach(id: String, generation: Long) = transition(id, generation) {
            plain.pause()
            if (!personPaused && outbox?.destination() != null) plain.resume()
        }
        fun resume(id: String, generation: Long, destination: String? = null) = transition(id, generation) {
            if (destination != null) outbox?.resume(destination)
            plain.resume(); personPaused = false
        }
        fun cancelRetired() = synchronized(control) {
            plain.pause()
            if (!personPaused && outbox?.destination() != null) plain.resume()
        }
        override fun close() = plain.close()
    }
    companion object { @Volatile var runtime: Runtime? = null; private set
        @Synchronized fun installApproved(value: Runtime) { runtime?.close(); runtime = value }
        @Synchronized internal fun installIfAbsent(create: () -> Runtime): Runtime = runtime ?: create().also { runtime = it }
        @Synchronized fun disconnect() { runtime?.close(); runtime = null }
        @Synchronized internal fun forgetPlain(id: String, destinations: PlainDestinations) {
            runtime?.plain?.forget(id) ?: destinations.forget(id)
        }
    }
    override fun onCreate() {
        super.onCreate()
        try {
            clearPlainStages(noBackupFilesDir, androidFileDurability)
            installIfAbsent { assemble(this) }
        } catch (_: Exception) { disconnect() }
    }
    private data class Authorization(val uid: Int, val callback: IRapierPro)
    @Volatile private var authorization: Authorization? = null
    private fun caller() {
        enforceCallingPermission(SyncPolicy.permissionFor(BuildConfig.APPLICATION_ID), "Rapier signature permission required")
        val uid = Binder.getCallingUid()
        val packages = packageManager.getPackagesForUid(uid)?.toSet().orEmpty()
        val expected = SyncPolicy.mainPackageFor(BuildConfig.APPLICATION_ID)
        val callerPackage = packages.singleOrNull()
        SyncPolicy.admit(
            expected,
            packages,
            if (callerPackage == null) emptyList() else CallerIdentity.certificates(packageManager, callerPackage),
            CallerIdentity.certificates(packageManager, BuildConfig.APPLICATION_ID),
        )
    }
    private fun requirePro(grant: Authorization? = authorization) {
        val entitled = try {
            if (grant == null || grant.uid != Binder.getCallingUid()) false else {
                val binder = grant.callback.asBinder()
                if (!binder.isBinderAlive || binder.interfaceDescriptor != SyncProtocol.ENTITLEMENT_DESCRIPTOR) false else {
                    val answer = grant.callback.hasProEntitlement(SyncProtocol.MAJOR)
                    @Suppress("DEPRECATION")
                    (answer.keySet() == setOf("protocolMajor", "entitled") &&
                        answer.get("protocolMajor") == SyncProtocol.MAJOR && answer.get("entitled") == true)
                }
            }
        } catch (_: Exception) { false }
        if (!entitled) throw Refusal("PRO_REQUIRED", "Rapier Pro is required to sync your notes.")
    }
    private fun reply(major: Int?, pro: Boolean = true, operation: () -> Bundle): Bundle {
        caller()
        return try {
            if (major != null) SyncProtocol.requireMajor(major)
            if (pro) requirePro()
            operation()
        } catch (e: ProtocolRefusal) { refusal(e.code, e.message ?: "The protocol was refused.") }
          catch (e: Refusal) { refusal(e.code, e.message ?: "The operation was refused; work is kept.") }
          catch (_: Exception) { refusal("FAILED", "The operation did not finish. Keep the original locally; the outcome is unconfirmed.") }
    }
    private fun answer(major: Int, pro: Boolean = true, operation: (Runtime) -> Bundle): Bundle = reply(major, pro) {
        val current = runtime ?: throw Refusal("NOT_CONFIGURED", "Open Rapier Sync to approve a destination. No network request was made.")
        if (!current.gate.tryAcquire(30, TimeUnit.SECONDS)) return@reply refusal("BUSY", "Another operation owns the transport. Retry without discarding local work.")
        try {
            if (pro) requirePro()
            operation(current)
        }
        finally { current.gate.release() }
    }
    private fun enqueueAnswer(major: Int, operation: (Runtime) -> Bundle): Bundle = reply(major) {
        val current = runtime ?: throw Refusal("NOT_CONFIGURED", "Open Rapier Sync to approve a destination. No network request was made.")
        requirePro()
        operation(current)
    }
    private fun recoveryAnswer(major: Int, operation: (Runtime) -> Bundle): Bundle = reply(major, pro = false) {
        operation(runtime ?: throw Refusal("NOT_CONFIGURED", "No queued work is available."))
    }
    private fun plain(r: Runtime) = r.plain
    private fun refusal(code: String, reason: String) = Bundle().apply { putBoolean("ok", false); putString("code", code); putString("reason", reason) }
    private fun ok() = Bundle().apply { putBoolean("ok", true) }
    private fun staged(directory: String, prefix: String, write: (FileOutputStream) -> Unit): ParcelFileDescriptor {
        val dir = File(noBackupFilesDir, directory).apply { if (!isDirectory && !mkdirs()) throw Refusal("STORAGE", "Private staging is unavailable.") }
        val file = File.createTempFile(prefix, ".part", dir)
        try {
            FileOutputStream(file).use { output -> write(output); output.fd.sync() }
            val fd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
            if (!file.delete()) { fd.close(); throw Refusal("STORAGE", "Could not finalize private staging.") }
            return fd
        } finally { file.delete() }
    }
    private fun admitUpload(descriptor: ParcelFileDescriptor, byteCount: Long) {
        val fd = descriptor.fileDescriptor
        val stat = Os.fstat(fd)
        val regular = OsConstants.S_ISREG(stat.st_mode)
        val readOnly = regular && if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Os.fcntlInt(fd, OsConstants.F_GETFL, 0) and OsConstants.O_ACCMODE == OsConstants.O_RDONLY
        } else {
            try { Os.write(fd, ByteArray(0), 0, 0); false }
            catch (error: ErrnoException) { error.errno == OsConstants.EBADF }
        }
        DescriptorPolicy.upload(regular, readOnly, Os.lseek(fd, 0, OsConstants.SEEK_CUR), stat.st_size, byteCount)
    }
    private val ipc = object : IRapierSync.Stub() {
        override fun negotiate(major: Int, minor: Int, requiredCapabilities: Array<out String>): Bundle = reply(null, pro = false) {
            val agreement = SyncProtocol.negotiate(major, minor, requiredCapabilities.toList(), BuildConfig.OUTBOX_ENABLED)
            ok().apply {
                putInt("protocolMajor", agreement.major); putInt("protocolMinor", agreement.minor)
                putStringArray("capabilities", agreement.capabilities.toTypedArray())
            }
        }
        override fun authorize(major: Int, entitlement: IRapierPro?): Bundle = reply(major, pro = false) {
            val grant = entitlement?.let { Authorization(Binder.getCallingUid(), it) }
            try { requirePro(grant) } catch (e: Refusal) { authorization = null; throw e }
            authorization = grant
            ok()
        }
        override fun resume(major: Int, destinationId: String, controlId: String, generation: Long): Bundle = answer(major) { r ->
            r.plain.destinations.resolve(destinationId)
            r.resume(controlId, generation, if (BuildConfig.OUTBOX_ENABLED) destinationId else null)
            if (BuildConfig.OUTBOX_ENABLED) {
                val queue = outbox(r)
                OutboxWork.syncQueue(this@SyncService, queue, schedulePeriodic = true)
                return@answer ok().apply { putInt("verifiedObjects", 0); putInt("keptObjects", 0) }
            }
            val admitted = r.plain.admission()
            var verified = 0; var kept = 0
            for (job in r.spool.jobs().filter { it.destinationId == destinationId }) {
                try {
                    r.spool.transfer(job, r.plain) { requirePro(); admitted() }
                    verified++
                } catch (error: Refusal) {
                    if (error.code in setOf("NOT_CONFIGURED", "CONFLICT", "UNCONFIRMED")) kept++ else throw error
                }
            }
            ok().apply { putInt("verifiedObjects", verified); putInt("keptObjects", kept) }
        }
        override fun plainStatus(major: Int): Bundle = reply(major) {
            ok().apply { putStringArray("destinations", (runtime?.plain?.status() ?: emptyList()).toTypedArray()) }
        }
        override fun plainList(major: Int, destinationId: String, area: String): Bundle = answer(major) { r ->
            val files = plain(r).list(destinationId, area)
            val encoded = org.json.JSONObject().put("files", org.json.JSONArray().apply {
                files.forEach { put(org.json.JSONObject().put("name", it.name).put("rev", it.rev).put("size", it.size).put("id", it.id)) }
            }).toString().toByteArray(Charsets.UTF_8)
            val fd = staged("pages", "plain-") { output -> output.write(encoded) }
            ok().apply { putParcelable("page", fd); putLong("size", encoded.size.toLong()) }
        }
        override fun plainGet(major: Int, destinationId: String, area: String, name: String): Bundle = answer(major) { r ->
            val found = plain(r).get(destinationId, area, name) ?: return@answer ok().apply { putBoolean("missing", true) }
            val fd = staged("downloads", "plain-") { output -> output.write(found.bytes) }
            ok().apply {
                putParcelable("file", fd); putLong("size", found.bytes.size.toLong()); putString("rev", found.rev); putString("sha256", found.sha256)
                if (found.id != null) { putString("name", found.name); putString("id", found.id) }
            }
        }
        override fun plainPut(major: Int, destinationId: String, area: String, name: String, bytes: ParcelFileDescriptor, byteCount: Long, sha256: String, ifAbsent: Boolean, ifRev: String?): Bundle {
            return try { answer(major) { r ->
                requireForegroundPublication(area)
                val verbs = plain(r)
                verbs.admitDestination(destinationId)
                if (byteCount !in 0..PlainVerbs.MAX_BYTES) throw Refusal("TOO_LARGE", "The file is too large to sync. Nothing was written.")
                admitUpload(bytes, byteCount)
                val admitted = verbs.admission()
                val job = ParcelFileDescriptor.AutoCloseInputStream(bytes).use { input ->
                    r.spool.stage(destinationId, area, name, byteCount, sha256, ifAbsent, ifRev, input) { requirePro(); admitted() }
                }
                val rev = r.spool.transfer(job, verbs) { requirePro(); admitted() }
                ok().apply { putString("rev", rev); putString("sha256", sha256); putLong("size", byteCount) }
            } } finally { try { bytes.close() } catch (_: Exception) {} }
        }
        override fun plainRemove(major: Int, destinationId: String, area: String, name: String, ifRev: String): Bundle = answer(major) { r ->
            requireForegroundPublication(area)
            ok().apply { putBoolean("removed", plain(r).remove(destinationId, area, name, ifRev)) }
        }
        override fun plainLocate(major: Int, destinationId: String, area: String, id: String, operationId: String?): Bundle = answer(major) { r ->
            fileAnswer(r.plain.withAdmission(::requirePro) { r.plain.locate(destinationId, area, id, operationId) })
        }
        override fun plainMove(major: Int, destinationId: String, area: String, from: String, to: String, id: String, ifRev: String, operationId: String): Bundle = answer(major) { r ->
            fileAnswer(r.plain.withAdmission(::requirePro) { r.plain.move(destinationId, area, from, to, id, ifRev, operationId) })
        }
        override fun plainEnqueue(major: Int, destinationId: String, area: String, name: String, bytes: ParcelFileDescriptor,
            byteCount: Long, sha256: String, ifAbsent: Boolean, ifRev: String?, operationId: String, op: String,
            batchId: String, batchIndex: Int, batchSize: Int, dependencies: String): Bundle {
            return try { enqueueAnswer(major) { r ->
                val queue = outbox(r)
                queue.admitStaging()
                val declared = PlainOutbox.dependencies(dependencies)
                r.plain.admitDestination(destinationId)
                if (byteCount !in 0..PlainVerbs.MAX_BYTES) throw Refusal("TOO_LARGE", "The file is too large to sync.")
                admitUpload(bytes, byteCount)
                val admitted = r.plain.admission()
                val row = ParcelFileDescriptor.AutoCloseInputStream(bytes).use { input ->
                    queue.stage(operationId, destinationId, area, name, op, byteCount, sha256, ifAbsent, ifRev,
                        batchId, batchIndex, batchSize, declared, input) { requirePro(); queue.admitStaging(); admitted() }
                }
                ok().apply {
                    putBoolean("queued", row.state == "queued"); putString("operationId", row.operationId); putString("op", row.op)
                    putString("state", row.state); putString("sha256", row.sha256); putLong("size", row.size)
                    putString("batchId", row.batchId); putInt("batchIndex", row.batchIndex); putInt("batchSize", row.batchSize)
                    row.rev?.let { putString("rev", it) }; row.code?.let { putString("code", it) }
                    if (row.op == "remove" && row.state == "verified") putString("rev", null)
                }
            } } finally { try { bytes.close() } catch (_: Exception) {} }
        }
        override fun plainBatchCommit(major: Int, destinationId: String, batchId: String, operationIds: Array<out String>): Bundle = enqueueAnswer(major) { r ->
            val queue = outbox(r)
            queue.admitStaging()
            r.plain.admitDestination(destinationId)
            val admitted = r.plain.admission()
            val count = try {
                queue.withCommit {
                    OutboxWork.ensureScheduled(this@SyncService)
                    queue.commitBatch(destinationId, batchId, operationIds.toList()) { requirePro(); queue.admitStaging(); admitted() }
                }
            } finally {
                if (!queue.hasWork()) OutboxWork.cancelPeriodic(this@SyncService, force = queue.hasHistory())
            }
            if (queue.hasWork()) OutboxWork.kick(this@SyncService)
            ok().apply { putBoolean("committed", true); putString("batchId", batchId); putInt("count", count) }
        }
        override fun plainBatchRetire(major: Int, destinationId: String, batchId: String, operationIds: Array<out String>, sha256s: Array<out String>): Bundle = recoveryAnswer(major) { r ->
            val queue = outbox(r)
            val retired = queue.retireUnsentBatch(destinationId, batchId, operationIds.toList(), sha256s.toList())
            if (retired && !queue.hasWork()) OutboxWork.cancelPeriodic(this@SyncService, force = queue.hasHistory())
            ok().apply { putBoolean("retired", retired); putString("batchId", batchId); putInt("count", operationIds.size) }
        }
        override fun plainGitHubBatchCommit(major: Int, destinationId: String, batchId: String, operationIds: Array<out String>,
            place: String, expectedHead: String): Bundle = enqueueAnswer(major) { r ->
            val queue = outbox(r)
            queue.admitStaging()
            if (!SyncPolicy.opaqueId.matches(batchId) || operationIds.size !in 1..512 ||
                operationIds.toSet().size != operationIds.size || operationIds.any { !SyncPolicy.opaqueId.matches(it) } ||
                !Regex("[a-f0-9]{40}").matches(expectedHead) || place.toByteArray(Charsets.UTF_8).size > 4096)
                throw Refusal("PROTOCOL", "The GitHub cohort needs its exact declared identity and observed head.")
            val admitted = r.plain.admission()
            r.plain.withAdmission({ requirePro(); queue.admitStaging(); admitted() }) {
                r.plain.requireGitHubPlace(destinationId, place)
            }
            val count = try {
                queue.withCommit {
                    OutboxWork.ensureScheduled(this@SyncService)
                    queue.commitGitHubBatch(destinationId, batchId, operationIds.toList(), place, expectedHead) {
                        requirePro(); queue.admitStaging(); admitted()
                    }
                }
            } finally {
                if (!queue.hasWork()) OutboxWork.cancelPeriodic(this@SyncService, force = queue.hasHistory())
            }
            if (queue.hasWork()) OutboxWork.kick(this@SyncService)
            ok().apply { putBoolean("committed", true); putString("batchId", batchId); putInt("count", count) }
        }
        override fun signingPut(major: Int, id: String, provider: String, origin: String, statusToken: String, filename: String, expiresAt: Long): Bundle = reply(major) {
            val link = SigningNoticePolicy.admit(id, provider, origin, statusToken, filename, expiresAt, System.currentTimeMillis())
            val store = SigningNoticeStore.open(this@SyncService)
            store.replace(store.list().filter { it.id != link.id } + link)
            SigningNoticeWork.sync(this@SyncService, store)
            ok().apply { putString("id", link.id); putBoolean("ask", SigningNoticeAsk.needed(this@SyncService)) }
        }
        override fun signingRemove(major: Int, id: String): Bundle = reply(major, pro = false) {
            if (!SigningNoticePolicy.id.matches(id)) throw Refusal("PROTOCOL", "The signing link id is not valid.")
            val store = SigningNoticeStore.open(this@SyncService)
            store.remove(id)
            SigningNoticeWork.sync(this@SyncService, store)
            ok().apply { putString("id", id) }
        }
        override fun plainGitHubCensus(major: Int, destinationId: String): Bundle = answer(major) { r ->
            val queue = outbox(r)
            val lifecycle = r.plain.admission()
            val admitted = { requirePro(); lifecycle() }
            val census = r.plain.withAdmission(admitted) { r.plain.gitHubCensus(destinationId) }
            queue.recoverGitHub(r.plain, destinationId, census, admitted)
            val areas = org.json.JSONObject()
            for ((area, rows) in census.areas) areas.put(area, org.json.JSONArray().apply {
                rows.forEach { put(org.json.JSONObject().put("name", it.name).put("rev", it.rev).put("size", it.size)) }
            })
            val encoded = org.json.JSONObject().put("place", census.place).put("expectedHead", census.expectedHead)
                .put("areas", areas).toString().toByteArray(Charsets.UTF_8)
            if (encoded.size > 64L * 1024 * 1024) throw Refusal("TOO_LARGE", "The complete GitHub snapshot exceeds the descriptor budget.")
            requirePro(); admitted()
            val fd = staged("pages", "github-") { it.write(encoded) }
            ok().apply { putParcelable("page", fd); putLong("size", encoded.size.toLong()) }
        }
        override fun plainOutbox(major: Int, destinationId: String): Bundle = recoveryAnswer(major) { r ->
            val snapshot = outbox(r).snapshot(destinationId)
            val encoded = org.json.JSONObject().put("retirements", org.json.JSONArray().apply { snapshot.retirements.forEach { batch ->
                put(org.json.JSONObject().put("batchId", batch.batchId).put("reason", "never_dispatched").put("operations", org.json.JSONArray().apply {
                    batch.operations.forEach { (id, hash) -> put(org.json.JSONObject().put("id", id).put("sha256", hash)) }
                }))
            } }).put("jobs", org.json.JSONArray().apply { snapshot.rows.forEach { row ->
                put(org.json.JSONObject().put("operationId", row.operationId).put("area", row.area).put("name", row.name).put("op", row.op)
                    .put("size", row.size).put("sha256", row.sha256).put("ifAbsent", row.ifAbsent).put("state", row.state)
                    .put("batchId", row.batchId).put("batchIndex", row.batchIndex).put("batchSize", row.batchSize)
                    .put("dependencies", org.json.JSONArray(row.dependencies.map { dependency -> org.json.JSONObject()
                        .put("area", dependency.area).put("name", dependency.name).put("sha256", dependency.sha256).put("size", dependency.size) })).apply {
                        row.ifRev?.let { put("ifRev", it) }; row.rev?.let { put("rev", it) }; row.code?.let { put("code", it) }
                        if (row.op == "remove" && row.state == "verified") put("rev", org.json.JSONObject.NULL)
                    })
            } }).apply {
                if (snapshot.refusals.isNotEmpty()) put("refusals", org.json.JSONArray(snapshot.refusals.map { refusal ->
                    org.json.JSONObject().put("id", refusal.id).put("place", refusal.authority.place)
                        .put("expectedHead", refusal.authority.expectedHead).put("reason", "head_changed").put("evidence", "preflight")
                        .put("operations", org.json.JSONArray(refusal.operations.map { (id, hash) -> org.json.JSONObject().put("id", id).put("sha256", hash) }))
                }))
                if (snapshot.publications.isNotEmpty()) put("publications", org.json.JSONArray().apply {
                    snapshot.publications.forEach { published ->
                        put(org.json.JSONObject().put("id", published.id).put("place", published.place).put("expectedHead", published.expectedHead)
                            .put("commit", published.commit).put("tree", published.tree).put("receipts", org.json.JSONArray().apply {
                                published.receipts.forEach { receipt ->
                                    put(org.json.JSONObject().put("id", receipt.id).put("rev", receipt.rev ?: org.json.JSONObject.NULL)
                                        .put("sha256", receipt.sha256 ?: org.json.JSONObject.NULL))
                                }
                            }))
                    }
                })
            }.toString().toByteArray(Charsets.UTF_8)
            val fd = staged("pages", "plain-") { it.write(encoded) }
            ok().apply { putParcelable("page", fd); putLong("size", encoded.size.toLong()) }
        }
        override fun plainOutboxGet(major: Int, destinationId: String, operationId: String): Bundle = recoveryAnswer(major) { r ->
            val job = outbox(r).readBody(destinationId, operationId)
            val fd = ParcelFileDescriptor.open(job.body, ParcelFileDescriptor.MODE_READ_ONLY)
            ok().apply { putParcelable("file", fd); putString("operationId", operationId); putLong("size", job.count); putString("sha256", job.hash) }
        }
        override fun plainOutboxAcknowledge(major: Int, destinationId: String, operationId: String, sha256: String, disposition: String): Bundle = recoveryAnswer(major) { r ->
            val queue = outbox(r)
            queue.acknowledge(destinationId, operationId, sha256, disposition)
            OutboxWork.syncQueue(this@SyncService, queue)
            ok().apply { putBoolean("acknowledged", true); putString("operationId", operationId); putString("sha256", sha256) }
        }
        override fun pause(major: Int, controlId: String, generation: Long): Bundle = reply(major, pro = false) {
            val r = runtime ?: throw Refusal("NOT_CONFIGURED", "No destination is connected. Nothing is being transferred.")
            r.pause(controlId, generation)
            OutboxWork.cancelPeriodic(this@SyncService, force = r.outbox?.hasHistory() == true)
            ok()
        }
        override fun detach(major: Int, controlId: String, generation: Long): Bundle = reply(major, pro = false) {
            val r = runtime ?: throw Refusal("NOT_CONFIGURED", "No destination is connected. Nothing is being transferred.")
            val queue = outbox(r)
            r.detach(controlId, generation)
            OutboxWork.syncQueue(this@SyncService, queue)
            ok()
        }
        override fun plainOutboxRetire(major: Int, destinationId: String, operationId: String, sha256: String): Bundle = reply(major, pro = false) {
            val r = runtime ?: throw Refusal("NOT_CONFIGURED", "No queued work is available.")
            val queue = outbox(r)
            queue.retire(destinationId, operationId, sha256, r::cancelRetired)
            OutboxWork.syncQueue(this@SyncService, queue)
            ok().apply { putBoolean("retired", true); putString("operationId", operationId); putString("sha256", sha256) }
        }
    }
    private fun requireForegroundPublication(area: String) {
        if (BuildConfig.OUTBOX_ENABLED && area !in setOf(".rapier/history", ".rapier/removed"))
            throw Refusal("CAPABILITY", "Use the journaled courier for this operation.")
    }
    private fun fileAnswer(file: PlainFile?): Bundle = ok().apply {
        if (file == null) putBoolean("missing", true) else {
            putString("name", file.name); putString("id", file.id); putString("rev", file.rev); putLong("size", file.size)
        }
    }
    private fun outbox(runtime: Runtime): PlainOutbox {
        if (!BuildConfig.OUTBOX_ENABLED) throw Refusal("CAPABILITY", "Background sync is not enabled.")
        return runtime.outbox ?: throw Refusal("NOT_CONFIGURED", "The background queue is unavailable. Keep the original locally.")
    }
    override fun onBind(intent: Intent?): IBinder = ipc
}
