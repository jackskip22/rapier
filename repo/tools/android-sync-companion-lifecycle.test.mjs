// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {spawn, execFile} from 'node:child_process';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {createInterface} from 'node:readline';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {createFolder} from '../notes/folder.mjs';
import {createByteStore} from '../notes/opfs.mjs';
import {createPlainCompanionSession} from '../notes/sync-plain-companion.mjs';
import {readSyncState, updateSyncState} from '../notes/sync-state.mjs';
import {resolveJava, resolveKotlinc, resolveOrgJson, hexOwnerFile} from './kotlinc.mjs';
import {ANDROID_SYNC_IDENTITY, familyProduct} from '../family/products.mjs';

const RAPIER_ID = familyProduct('android-rapier').identity.id;
const SYNC_ID = ANDROID_SYNC_IDENTITY.id;

const exec = promisify(execFile);
const repoRoot = fileURLToPath(new URL('../', import.meta.url));

const HARNESS_FILES = {
	'Uri.kt': [
		'package android.net',
		'class Uri private constructor(private val raw: String) {',
		'    override fun toString(): String = raw',
		'    companion object { fun parse(value: String): Uri = Uri(value) }',
		'}',
	].join('\n'),
	'Content.kt': [
		'package android.content',
		'import android.content.pm.ApplicationInfo',
		'import android.content.pm.PackageManager',
		'import android.net.Uri',
		'import android.os.IBinder',
		'data class ComponentName(val packageName: String, val className: String)',
		'interface ServiceConnection {',
		'    fun onServiceConnected(name: ComponentName, service: IBinder)',
		'    fun onServiceDisconnected(name: ComponentName)',
		'    fun onBindingDied(name: ComponentName) {}',
		'    fun onNullBinding(name: ComponentName) {}',
		'}',
		'class Intent(var action: String? = null, var data: Uri? = null) {',
		'    var component: ComponentName? = null',
		'    var target: String? = null',
		'    var flags: Int = 0',
		'    val extras = mutableMapOf<String, Any?>()',
		'    fun setComponent(c: ComponentName): Intent { component = c; return this }',
		'    fun setPackage(p: String?): Intent { target = p; return this }',
		'    fun addFlags(f: Int): Intent { flags = flags or f; return this }',
		'    fun putExtra(k: String, v: Any?): Intent { extras[k] = v; return this }',
		'    companion object {',
		'        const val FLAG_ACTIVITY_NEW_TASK = 0x10000000',
		'        const val ACTION_VIEW = "android.intent.action.VIEW"',
		'    }',
		'}',
		'open class Context {',
		'    val applicationContext: Context get() = this',
		'    val applicationInfo = ApplicationInfo(10100)',
		'    val packageManager = PackageManager()',
		'    var packageName = "' + RAPIER_ID + '"',
		'    var binderSupplier: ((ComponentName) -> IBinder?)? = null',
		'    val boundConnections = java.util.concurrent.CopyOnWriteArrayList<ServiceConnection>()',
		'    val unboundConnections = java.util.concurrent.CopyOnWriteArrayList<ServiceConnection>()',
		'    fun bindService(intent: Intent, conn: ServiceConnection, flags: Int): Boolean {',
		'        val comp = intent.component ?: return false',
		'        val binder = binderSupplier?.invoke(comp) ?: return false',
		'        boundConnections.add(conn)',
		'        android.os.Handler(android.os.Looper.getMainLooper()).post {',
		'            conn.onServiceConnected(comp, binder)',
		'        }',
		'        return true',
		'    }',
		'    fun unbindService(conn: ServiceConnection) {',
		'        if (!boundConnections.remove(conn)) throw IllegalArgumentException("Not bound")',
		'        unboundConnections.add(conn)',
		'    }',
		'    fun startActivity(intent: Intent) {}',
		'    companion object { const val BIND_AUTO_CREATE = 1 }',
		'}',
	].join('\n'),
	'Pm.kt': [
		'package android.content.pm',
		'import android.content.ComponentName',
		'import android.content.Intent',
		'class Signature(private val bytes: ByteArray) { fun toByteArray() = bytes.copyOf() }',
		'class SigningInfo(val apkContentsSigners: Array<Signature>?)',
		'class ApplicationInfo(var uid: Int = 10100)',
		'class PackageInfo(val signatures: Array<Signature>?, val signingInfo: SigningInfo? = SigningInfo(signatures), var sharedUserId: String? = null)',
		'class ServiceInfo(',
		'    var exported: Boolean = true,',
		'    var enabled: Boolean = true,',
		'    var permission: String? = "app.rapier.sync.permission.SYNC",',
		'    val applicationInfo: ApplicationInfo = ApplicationInfo(10200),',
		')',
		'class PermissionInfo(',
		'    var packageName: String = "' + SYNC_ID + '",',
		'    var protectionLevel: Int = PROTECTION_SIGNATURE,',
		') {',
		'    companion object { const val PROTECTION_SIGNATURE = 2 }',
		'}',
		'class PackageManager {',
		'    class NameNotFoundException : Exception()',
		'    val installed = java.util.concurrent.ConcurrentHashMap<String, PackageInfo>()',
		'    val services = java.util.concurrent.ConcurrentHashMap<ComponentName, ServiceInfo>()',
		'    val permissions = java.util.concurrent.ConcurrentHashMap<String, PermissionInfo>()',
		'    fun getPackageInfo(name: String, flags: Int): PackageInfo = installed[name] ?: throw NameNotFoundException()',
		'    fun getServiceInfo(comp: ComponentName, flags: Int): ServiceInfo = services[comp] ?: throw NameNotFoundException()',
		'    fun getPermissionInfo(name: String, flags: Int): PermissionInfo = permissions[name] ?: throw NameNotFoundException()',
		'    fun getLaunchIntentForPackage(name: String): Intent? = if (installed.containsKey(name)) Intent() else null',
		'    companion object { const val GET_SIGNING_CERTIFICATES = 0x08000000; const val GET_SIGNATURES = 0x40 }',
		'}',
	].join('\n'),
	'Compat.kt': [
		'package androidx.core.content.pm',
		'import android.content.pm.PermissionInfo',
		'object PermissionInfoCompat {',
		'    fun getProtection(info: PermissionInfo): Int = info.protectionLevel and 0xf',
		'    fun getProtectionFlags(info: PermissionInfo): Int = info.protectionLevel and 0xf.inv()',
		'}',
	].join('\n'),
	'Os.kt': [
		'package android.os',
		'import java.io.Closeable',
		'import java.io.File',
		'import java.io.FileInputStream',
		'import java.io.InputStream',
		'import java.util.concurrent.Executors',
		'interface IBinder {',
		'    val isBinderAlive: Boolean',
		'    val interfaceDescriptor: String',
		'}',
		'object Build { object VERSION { var SDK_INT = 34 }; object VERSION_CODES { const val P = 28 } }',
		'class Looper private constructor(val isMain: Boolean) {',
		'    companion object {',
		'        private val MAIN = Looper(true)',
		'        val mainThreadPool = Executors.newSingleThreadScheduledExecutor { r ->',
		'            Thread({',
		'                current.set(MAIN)',
		'                r.run()',
		'            }, "fake-main-looper").apply { isDaemon = true }',
		'        }',
		'        private val current = ThreadLocal<Looper?>()',
		'        fun getMainLooper(): Looper = MAIN',
		'        fun myLooper(): Looper? = current.get()',
		'    }',
		'}',
		'class Handler(private val looper: Looper) {',
		'    fun post(r: Runnable): Boolean { Looper.mainThreadPool.execute(r); return true }',
		'    fun postDelayed(r: Runnable, delayMs: Long): Boolean {',
		'        Looper.mainThreadPool.schedule(r, delayMs, java.util.concurrent.TimeUnit.MILLISECONDS)',
		'        return true',
		'    }',
		'    fun removeCallbacks(r: Runnable) {}',
		'}',
		'class Bundle {',
		'    val values = linkedMapOf<String, Any?>()',
		'    fun putBoolean(k: String, v: Boolean) { values[k] = v }',
		'    fun putInt(k: String, v: Int) { values[k] = v }',
		'    fun putLong(k: String, v: Long) { values[k] = v }',
		'    fun putString(k: String, v: String?) { values[k] = v }',
		'    fun putStringArray(k: String, v: Array<String>) { values[k] = v.copyOf() }',
		'    fun putParcelable(k: String, v: Any?) { values[k] = v }',
		'    fun keySet(): Set<String> = values.keys',
		'    fun containsKey(k: String): Boolean = values.containsKey(k)',
		'    fun get(k: String): Any? = values[k]',
		'    fun getString(k: String): String? = values[k] as? String',
		'    @Suppress("UNCHECKED_CAST") fun getStringArray(k: String): Array<String>? = (values[k] as? Array<String>)?.copyOf()',
		'}',
		'class ParcelFileDescriptor private constructor(private val stream: FileInputStream) : Closeable {',
		'    override fun close() = stream.close()',
		'    class AutoCloseInputStream(private val fd: ParcelFileDescriptor) : InputStream() {',
		'        override fun read(): Int = fd.stream.read()',
		'        override fun read(b: ByteArray, off: Int, len: Int): Int = fd.stream.read(b, off, len)',
		'        override fun close() = fd.close()',
		'    }',
		'    companion object {',
		'        const val MODE_READ_ONLY = 0x10000000',
		'        fun open(file: File, mode: Int): ParcelFileDescriptor = ParcelFileDescriptor(FileInputStream(file))',
		'    }',
		'}',
	].join('\n'),
	'Aidl.kt': [
		'package app.rapier.sync',
		'import android.os.Bundle',
		'import android.os.IBinder',
		'import android.os.ParcelFileDescriptor',
		'abstract class IRapierPro : IBinder {',
		'    override val isBinderAlive: Boolean get() = true',
		'    override val interfaceDescriptor: String get() = SyncProtocol.ENTITLEMENT_DESCRIPTOR',
		'    abstract fun hasProEntitlement(major: Int): Bundle',
		'    abstract class Stub : IRapierPro() {',
		'        companion object { fun asInterface(b: IBinder): IRapierPro = b as IRapierPro }',
		'    }',
		'}',
		'abstract class IRapierSync : IBinder {',
		'    abstract fun negotiate(major: Int, minor: Int, requiredCapabilities: Array<out String>): Bundle',
		'    abstract fun resume(major: Int, destinationId: String, controlId: String, generation: Long): Bundle',
		'    abstract fun pause(major: Int, controlId: String, generation: Long): Bundle',
		'    abstract fun authorize(major: Int, entitlement: IRapierPro?): Bundle',
		'    abstract fun plainStatus(major: Int): Bundle',
		'    abstract fun plainList(major: Int, destinationId: String, area: String): Bundle',
		'    abstract fun plainGet(major: Int, destinationId: String, area: String, name: String): Bundle',
		'    abstract fun plainPut(major: Int, destinationId: String, area: String, name: String, bytes: ParcelFileDescriptor, byteCount: Long, sha256: String, ifAbsent: Boolean, ifRev: String?): Bundle',
		'    abstract fun plainRemove(major: Int, destinationId: String, area: String, name: String, ifRev: String): Bundle',
		'    abstract fun plainEnqueue(major: Int, destinationId: String, area: String, name: String, bytes: ParcelFileDescriptor, byteCount: Long, sha256: String, ifAbsent: Boolean, ifRev: String?, operationId: String, op: String, batchId: String, batchIndex: Int, batchSize: Int, dependencies: String): Bundle',
		'    abstract fun plainOutbox(major: Int, destinationId: String): Bundle',
		'    abstract fun plainOutboxGet(major: Int, destinationId: String, operationId: String): Bundle',
		'    abstract fun plainOutboxAcknowledge(major: Int, destinationId: String, operationId: String, sha256: String, disposition: String): Bundle',
		'    abstract fun detach(major: Int, controlId: String, generation: Long): Bundle',
		'    abstract fun plainOutboxRetire(major: Int, destinationId: String, operationId: String, sha256: String): Bundle',
		'    abstract fun plainBatchCommit(major: Int, destinationId: String, batchId: String, operationIds: Array<out String>): Bundle',
		'    abstract fun plainBatchRetire(major: Int, destinationId: String, batchId: String, operationIds: Array<out String>, sha256s: Array<out String>): Bundle',
		'    abstract fun plainLocate(major: Int, destinationId: String, area: String, id: String, operationId: String?): Bundle',
		'    abstract fun plainMove(major: Int, destinationId: String, area: String, from: String, to: String, id: String, ifRev: String, operationId: String): Bundle',
		'    abstract fun plainGitHubBatchCommit(major: Int, destinationId: String, batchId: String, operationIds: Array<out String>, place: String, expectedHead: String): Bundle',
		'    abstract fun plainGitHubCensus(major: Int, destinationId: String): Bundle',
		'    abstract class Stub : IRapierSync() {',
		'        companion object { fun asInterface(b: IBinder): IRapierSync = b as IRapierSync }',
		'    }',
		'}',
	].join('\n'),
	'Witness.kt': [
		'package app.rapier',
		'import android.content.ComponentName',
		'import android.content.Context',
		'import android.content.pm.PackageInfo',
		'import android.content.pm.PermissionInfo',
		'import android.content.pm.ServiceInfo',
		'import android.content.pm.Signature',
		'import android.os.Bundle',
		'import android.os.ParcelFileDescriptor',
		'import app.rapier.sync.IRapierPro',
		'import app.rapier.sync.IRapierSync',
		'import app.rapier.sync.SyncProtocol',
		'import org.json.JSONArray',
		'import org.json.JSONObject',
		'import java.io.BufferedReader',
		'import java.io.File',
		'import java.io.InputStreamReader',
		'internal class NativeFrame(val op: String, val requestId: String, val generation: String?, val meta: JSONObject, val bytes: ByteArray, val from: Int, val to: Int)',
		'class FakeCompanionPeer(private val scratch: File, var marker: String, val destination: String) : IRapierSync.Stub() {',
		'    @Volatile var alive: Boolean = true',
		'    override val isBinderAlive: Boolean get() = alive',
		'    override val interfaceDescriptor: String get() = SyncProtocol.DESCRIPTOR',
		'    private fun checkAlive() { if (!alive) throw IllegalStateException("DeadObjectException: companion process died or updated") }',
		'    override fun negotiate(major: Int, minor: Int, requiredCapabilities: Array<out String>): Bundle {',
		'        checkAlive()',
		'        return Bundle().apply {',
		'            putBoolean("ok", true)',
		'            putInt("protocolMajor", SyncProtocol.MAJOR)',
		'            putInt("protocolMinor", SyncProtocol.MINOR)',
		'            putStringArray("capabilities", (SyncProtocol.TRANSFER + SyncProtocol.PLAIN_OUTBOX + SyncProtocol.PLAIN_BATCH_RETIRE + SyncProtocol.PLAIN_GITHUB_BATCH).toTypedArray())',
		'        }',
		'    }',
		'    override fun authorize(major: Int, entitlement: IRapierPro?): Bundle { checkAlive(); return Bundle().apply { putBoolean("ok", true) } }',
		'    override fun plainStatus(major: Int): Bundle {',
		'        checkAlive()',
		'        return Bundle().apply { putBoolean("ok", true); putStringArray("destinations", arrayOf(destination + "/dropbox/" + marker)) }',
		'    }',
		'    override fun plainOutbox(major: Int, destinationId: String): Bundle {',
		'        checkAlive()',
		'        val bytes = JSONObject().put("jobs", JSONArray()).put("retirements", JSONArray()).toString().toByteArray(Charsets.UTF_8)',
		'        val f = File(scratch, "outbox-" + System.nanoTime() + ".json").apply { writeBytes(bytes) }',
		'        return Bundle().apply {',
		'            putBoolean("ok", true)',
		'            putParcelable("page", ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY))',
		'            putLong("size", bytes.size.toLong())',
		'        }',
		'    }',
		'    override fun pause(major: Int, controlId: String, generation: Long): Bundle { checkAlive(); return Bundle().apply { putBoolean("ok", true) } }',
		'    override fun detach(major: Int, controlId: String, generation: Long): Bundle { checkAlive(); return Bundle().apply { putBoolean("ok", true) } }',
		'    override fun resume(major: Int, destinationId: String, controlId: String, generation: Long): Bundle = error("unused")',
		'    override fun plainList(major: Int, destinationId: String, area: String): Bundle = error("unused")',
		'    override fun plainGet(major: Int, destinationId: String, area: String, name: String): Bundle = error("unused")',
		'    override fun plainPut(major: Int, destinationId: String, area: String, name: String, bytes: ParcelFileDescriptor, byteCount: Long, sha256: String, ifAbsent: Boolean, ifRev: String?): Bundle = error("unused")',
		'    override fun plainRemove(major: Int, destinationId: String, area: String, name: String, ifRev: String): Bundle = error("unused")',
		'    override fun plainEnqueue(major: Int, destinationId: String, area: String, name: String, bytes: ParcelFileDescriptor, byteCount: Long, sha256: String, ifAbsent: Boolean, ifRev: String?, operationId: String, op: String, batchId: String, batchIndex: Int, batchSize: Int, dependencies: String): Bundle = error("unused")',
		'    override fun plainOutboxGet(major: Int, destinationId: String, operationId: String): Bundle = error("unused")',
		'    override fun plainOutboxAcknowledge(major: Int, destinationId: String, operationId: String, sha256: String, disposition: String): Bundle = error("unused")',
		'    override fun plainOutboxRetire(major: Int, destinationId: String, operationId: String, sha256: String): Bundle = error("unused")',
		'    override fun plainBatchCommit(major: Int, destinationId: String, batchId: String, operationIds: Array<out String>): Bundle = error("unused")',
		'    override fun plainBatchRetire(major: Int, destinationId: String, batchId: String, operationIds: Array<out String>, sha256s: Array<out String>): Bundle = error("unused")',
		'    override fun plainLocate(major: Int, destinationId: String, area: String, id: String, operationId: String?): Bundle = error("unused")',
		'    override fun plainMove(major: Int, destinationId: String, area: String, from: String, to: String, id: String, ifRev: String, operationId: String): Bundle = error("unused")',
		'    override fun plainGitHubBatchCommit(major: Int, destinationId: String, batchId: String, operationIds: Array<out String>, place: String, expectedHead: String): Bundle = error("unused")',
		'    override fun plainGitHubCensus(major: Int, destinationId: String): Bundle = error("unused")',
		'}',
		'object CompanionLifecycleWitness {',
		'    @JvmStatic fun main(args: Array<String>) {',
		'        val root = File(args[0]).apply { mkdirs() }',
		'        val cert = Signature("rapier-release-cert".toByteArray())',
		'        val context = Context()',
		'        context.packageManager.installed["' + RAPIER_ID + '"] = PackageInfo(arrayOf(cert))',
		'        val serviceComp = ComponentName("' + SYNC_ID + '", "app.rapier.sync.SyncService")',
		'        val destination = "a".repeat(32)',
		'        var currentPeer: FakeCompanionPeer? = null',
		'        fun installCompanion(marker: String) {',
		'            currentPeer?.alive = false',
		'            val next = FakeCompanionPeer(root, marker, destination)',
		'            currentPeer = next',
		'            context.packageManager.installed["' + SYNC_ID + '"] = PackageInfo(arrayOf(cert))',
		'            context.packageManager.services[serviceComp] = ServiceInfo()',
		'            context.packageManager.permissions["app.rapier.sync.permission.SYNC"] = PermissionInfo()',
		'            context.binderSupplier = { comp: ComponentName -> if (comp == serviceComp) currentPeer else null }',
		'        }',
		'        fun uninstallCompanion() {',
		'            currentPeer?.alive = false',
		'            currentPeer = null',
		'            context.packageManager.installed.remove("' + SYNC_ID + '")',
		'            context.packageManager.services.remove(serviceComp)',
		'            context.packageManager.permissions.remove("app.rapier.sync.permission.SYNC")',
		'            context.binderSupplier = null',
		'        }',
		'        val entitlement = object : IRapierPro.Stub() {',
		'            override fun hasProEntitlement(major: Int) = Bundle().apply {',
		'                putInt("protocolMajor", SyncProtocol.MAJOR)',
		'                putBoolean("entitled", true)',
		'            }',
		'        }',
		'        val transfers = RapierSyncClient.Transfers(context, entitlement)',
		'        val courier = RapierSyncCourier(root = root, offer = { RapierSyncLink.offer(context) }, pauseExisting = transfers::pause, detachExisting = transfers::detach, session = transfers::session)',
		'        val reader = BufferedReader(InputStreamReader(System.`in`, Charsets.UTF_8))',
		'        while (true) {',
		'            val line = reader.readLine() ?: break',
		'            val msg = JSONObject(line)',
		'            when (msg.optString("ctl")) {',
		'                "install" -> { installCompanion(msg.getString("marker")); println(JSONObject().put("ok", true).toString()) }',
		'                "uninstall" -> { uninstallCompanion(); println(JSONObject().put("ok", true).toString()) }',
		'                else -> {',
		'                    val op = msg.getString("op")',
		'                    val opArgs = msg.optJSONObject("args") ?: JSONObject()',
		'                    try {',
		'                        val result = courier.request(op, opArgs)',
		'                        println(JSONObject().put("ok", true).put("result", result).toString())',
		'                    } catch (e: RapierSyncSession.Refused) {',
		'                        println(JSONObject().put("ok", false).put("error", "Rapier Sync refused the transfer (" + e.code + ")").put("refused", e.code).toString())',
		'                    } catch (e: Throwable) {',
		'                        println(JSONObject().put("ok", false).put("error", e.javaClass.name + ": " + (e.message ?: "")).toString())',
		'                    }',
		'                }',
		'            }',
		'            System.out.flush()',
		'        }',
		'        transfers.close()',
		'    }',
		'}',
	].join('\n'),
};

async function startHarness(work) {
	const kotlinc = await resolveKotlinc();
	const java = await resolveJava();
	const jsonJar = await resolveOrgJson();
	const stdlibJar = join(dirname(dirname(kotlinc)), 'lib', 'kotlin-stdlib.jar');
	const harnessPaths = [];
	for (const [name, content] of Object.entries(HARNESS_FILES)) {
		const target = join(work, name);
		await writeFile(target, content);
		harnessPaths.push(target);
	}
	const jar = join(work, 'lifecycle.jar');
	const sources = [
		join(repoRoot, 'android/sync-contract/kotlin/app/rapier/sync/SyncProtocol.kt'),
		join(repoRoot, 'android/app/src/main/java/app/rapier/NativeTransport.kt'),
		join(repoRoot, 'android/app/src/main/java/app/rapier/RapierSyncLink.kt'),
		join(repoRoot, 'android/app/src/main/java/app/rapier/RapierSyncSession.kt'),
		join(repoRoot, 'android/app/src/main/java/app/rapier/RapierSyncCourier.kt'),
		join(repoRoot, 'android/app/src/main/java/app/rapier/RapierSyncClient.kt'),
		await hexOwnerFile(repoRoot, work),
		...harnessPaths,
	];
	await exec(kotlinc, ['-language-version', '2.0', '-nowarn', '-cp', jsonJar, '-d', jar, ...sources], {
		maxBuffer: 16 * 1024 * 1024,
	});
	const scratch = join(work, 'scratch');
	const child = spawn(java, ['-cp', `${jar}:${jsonJar}:${stdlibJar}`, 'app.rapier.CompanionLifecycleWitness', scratch]);
	const rl = createInterface({input: child.stdout});
	const lines = [];
	const waiters = [];
	rl.on('line', line => {
		if (waiters.length) waiters.shift().resolve(JSON.parse(line));
		else lines.push(JSON.parse(line));
	});
	child.on('exit', code => {
		while (waiters.length) waiters.shift().reject(new Error(`Harness exited (${code})`));
	});
	const send = payload => new Promise((resolve, reject) => {
		if (lines.length) resolve(lines.shift());
		else waiters.push({resolve, reject});
		child.stdin.write(JSON.stringify(payload) + '\n');
	});
	const call = async (op, args = {}) => {
		const reply = await send({op, args});
		if (!reply.ok) {
			const err = new Error(reply.error);
			if (reply.refused) err.refused = reply.refused;
			throw err;
		}
		return reply.result;
	};
	return {
		call,
		install: marker => send({ctl: 'install', marker}),
		uninstall: () => send({ctl: 'uninstall'}),
		close: () => { child.stdin.end(); child.kill(); },
	};
}

async function seedConnectedFolder(destination, marker) {
	const data = new Map();
	const folder = createFolder({store: createByteStore({memory: data}), shared: false});
	await folder.create('# Kept note\r\nWritten on Android\r\n', 'Kept note.md');
	const place = `companion:${destination}:${marker}:notes`;
	await updateSyncState(folder, () => ({
		plain: {
			layout: 'plain',
			provider: 'companion',
			place,
			device: 'android1',
			connectionId: '1'.repeat(32),
		},
	}));
	return folder;
}

test('companion missing or updated across RapierSyncClient.Transfers and createPlainCompanionSession', async () => {
	const work = await mkdtemp(join(tmpdir(), 'companion-lifecycle-'));
	const destination = 'a'.repeat(32);
	const marker1 = 'b'.repeat(32);
	const marker2 = 'c'.repeat(32);
	const harness = await startHarness(work);
	try {
		const coldFolder = await seedConnectedFolder(destination, marker1);
		const coldCompanion = createPlainCompanionSession({folder: coldFolder, call: harness.call});
		await coldCompanion.forget();
		assert.equal((await readSyncState(coldFolder)).plain, undefined, 'cold missing companion must allow forget() to retire connection');

		await harness.install(marker1);
		const status1 = await harness.call('plain.status', {});
		assert.equal(status1.destinations[0].marker, marker1);

		await harness.install(marker2);
		const status2 = await harness.call('plain.status', {});
		assert.equal(status2.destinations[0].marker, marker2, 'updated companion must rebind instead of using dead binder');

		const boundFolder = await seedConnectedFolder(destination, marker2);
		const boundCompanion = createPlainCompanionSession({folder: boundFolder, call: harness.call});
		await harness.uninstall();
		await boundCompanion.forget();
		assert.equal((await readSyncState(boundFolder)).plain, undefined, 'uninstalled companion after bind must allow forget()');
	} finally {
		harness.close();
		await rm(work, {recursive: true, force: true});
	}
});
