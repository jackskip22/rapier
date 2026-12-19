package app.rapier

import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException

internal class NotesStartup internal constructor(val root: File, val stageDir: File) {
    val staging = ProviderStaging(NoteOwners.shared, root, stageDir)
    private val completion = CompletableFuture<Unit>()

    internal fun finish(error: Throwable? = null) {
        if (error == null) completion.complete(Unit) else completion.completeExceptionally(error)
    }

    fun awaitReady(mayWait: Boolean) {
        if (!mayWait && !completion.isDone) throw IllegalStateException("Notes recovery is pending; retry off the main thread")
        try { completion.get() }
        catch (error: InterruptedException) {
            Thread.currentThread().interrupt()
            throw IOException("Waiting for Notes recovery was interrupted", error)
        } catch (error: ExecutionException) {
            throw IOException("Notes recovery did not complete; restart the app to retry", error.cause)
        }
    }
}

internal class NotesStartupOwner(
    private val launch: (() -> Unit) -> Unit = { action ->
        Thread(action, "RapierNotesRecovery").apply { isDaemon = true }.start()
    },
    private val recover: (ProviderStaging) -> List<File> = { it.recover() },
) {
    private val roots = mutableMapOf<String, NotesStartup>()

    fun ensure(root: File, stageDir: File, recovered: (List<File>) -> Unit = {}): NotesStartup {
        val folder = root.absoluteFile.toPath().normalize().toFile()
        val stages = stageDir.absoluteFile.toPath().normalize().toFile()
        var start = false
        val state = synchronized(roots) {
            roots[folder.path]?.also { require(it.stageDir == stages) { "Notes recovery configuration changed" } }
                ?: NotesStartup(folder, stages).also { roots[folder.path] = it; start = true }
        }
        if (start) try {
            launch {
                val copies = try {
                    require(!Files.isSymbolicLink(folder.toPath())) { "The Notes folder cannot be a symbolic link" }
                    if (!folder.isDirectory && !folder.mkdirs()) throw IOException("The Notes folder cannot be created")
                    recover(state.staging)
                } catch (error: Throwable) { state.finish(error); return@launch }
                state.finish()
                runCatching { recovered(copies) }
            }
        } catch (error: Throwable) { state.finish(error) }
        return state
    }
}
