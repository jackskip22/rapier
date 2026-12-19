package android.system

import java.io.FileDescriptor
import java.io.FileInputStream
import java.util.Collections
import java.util.IdentityHashMap

class StructStat(val st_mode: Int, val st_size: Long)
class ErrnoException(functionName: String, val errno: Int) : Exception("$functionName: $errno")
object Os {
    private class Opened(val stream: FileInputStream, val size: Long, val readOnly: Boolean) {
        var regular = true
        var writeErrno: Int? = null
    }
    private val opened = Collections.synchronizedMap(IdentityHashMap<FileDescriptor, Opened>())
    var fcntlCalls = 0
    var writeCalls = 0
    fun register(stream: FileInputStream, size: Long, readOnly: Boolean) { opened[stream.fd] = Opened(stream, size, readOnly) }
    fun regular(fd: FileDescriptor, value: Boolean) { find(fd).regular = value }
    fun failZeroWrite(fd: FileDescriptor, errno: Int) { find(fd).writeErrno = errno }
    private fun find(fd: FileDescriptor): Opened { app.rapier.sync.TestEffects.privileged++; return opened[fd] ?: error("an unknown descriptor") }
    fun fstat(fd: FileDescriptor): StructStat = find(fd).let { StructStat(if (it.regular) 0x8000 else 0x1000, it.size) }
    fun fcntlInt(fd: FileDescriptor, cmd: Int, arg: Int): Int {
        fcntlCalls++
        check(android.os.Build.VERSION.SDK_INT >= 30) { "fcntlInt is public only from API 30" }
        check(cmd == OsConstants.F_GETFL && arg == 0)
        return if (find(fd).readOnly) OsConstants.O_RDONLY else OsConstants.O_RDWR
    }
    fun write(fd: FileDescriptor, bytes: ByteArray, offset: Int, count: Int): Int {
        writeCalls++
        check(bytes.isEmpty() && offset == 0 && count == 0) { "the admission probe must never write a byte" }
        val value = find(fd)
        check(value.regular) { "a zero write is only safe to probe after fstat admits a regular file" }
        value.writeErrno?.let { throw ErrnoException("write", it) }
        if (value.readOnly) throw ErrnoException("write", OsConstants.EBADF)
        return 0
    }
    fun lseek(fd: FileDescriptor, offset: Long, whence: Int): Long = find(fd).stream.channel.position()
    fun open(path: String, flags: Int, mode: Int): FileDescriptor {
        check(flags == (OsConstants.O_WRONLY or OsConstants.O_CREAT or OsConstants.O_EXCL or OsConstants.O_NOFOLLOW) && mode == 384)
        java.nio.file.Files.createFile(java.nio.file.Paths.get(path))
        return java.io.RandomAccessFile(path, "rw").fd
    }
    fun posix_fallocate(descriptor: FileDescriptor, offset: Long, length: Long) { check(descriptor.valid() && offset == 0L && length > 0) }
}
object OsConstants {
    const val F_GETFL = 3; const val O_ACCMODE = 3; const val O_RDONLY = 0; const val O_RDWR = 2; const val SEEK_CUR = 1
    const val EBADF = 9; const val EIO = 5
    const val O_WRONLY = 1; const val O_CREAT = 64; const val O_EXCL = 128; const val O_NOFOLLOW = 131072; const val ENOSPC = 28; const val EOPNOTSUPP = 95
    fun S_ISREG(mode: Int): Boolean = mode and 0xF000 == 0x8000
}
