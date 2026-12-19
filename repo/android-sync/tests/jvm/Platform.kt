package android.os

import java.io.Closeable
import java.io.File
import java.io.FileDescriptor
import java.io.FileInputStream
import java.io.InputStream

interface IBinder {
    val isBinderAlive: Boolean get() = true
    val interfaceDescriptor: String get() = ""
}
object Binder { var uid = 12001; fun getCallingUid() = uid }
object Build { object VERSION { var SDK_INT = 28 }; object VERSION_CODES { const val P = 28; const val R = 30 } }
class Bundle {
    val values = linkedMapOf<String, Any?>()
    fun putBoolean(key: String, value: Boolean) { values[key] = value }
    fun putInt(key: String, value: Int) { values[key] = value }
    fun putLong(key: String, value: Long) { values[key] = value }
    fun putString(key: String, value: String?) { values[key] = value }
    fun putStringArray(key: String, value: Array<String>) { values[key] = value.copyOf() }
    fun putParcelable(key: String, value: Any?) { values[key] = value }
    fun keySet(): Set<String> = values.keys
    fun containsKey(key: String): Boolean = values.containsKey(key)
    fun get(key: String): Any? = values[key]
    fun getString(key: String): String? = values[key] as? String
    @Suppress("UNCHECKED_CAST") fun getStringArray(key: String): Array<String>? = (values[key] as? Array<String>)?.copyOf()
    @Suppress("UNCHECKED_CAST") fun <T> getParcelable(key: String): T? = values[key] as T?
}
class ParcelFileDescriptor private constructor(private val stream: FileInputStream) : Closeable {
    var closes = 0; private set
    val fileDescriptor: FileDescriptor get() { app.rapier.sync.TestEffects.privileged++; return stream.fd }
    override fun close() { closes++; stream.close() }
    class AutoCloseInputStream(private val fd: ParcelFileDescriptor) : InputStream() {
        init { app.rapier.sync.TestEffects.privileged++ }
        override fun read(): Int = fd.stream.read()
        override fun read(b: ByteArray, off: Int, len: Int): Int = fd.stream.read(b, off, len)
        override fun close() = fd.close()
    }
    companion object {
        const val MODE_READ_ONLY = 0x10000000
        const val MODE_READ_WRITE = 0x30000000
        fun open(file: File, mode: Int): ParcelFileDescriptor {
            require(mode == MODE_READ_ONLY || mode == MODE_READ_WRITE)
            app.rapier.sync.TestEffects.privileged++
            val stream = FileInputStream(file)
            android.system.Os.register(stream, file.length(), mode == MODE_READ_ONLY)
            return ParcelFileDescriptor(stream)
        }
    }
}
