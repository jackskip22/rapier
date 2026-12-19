package app.rapier.sync

import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class ShrinkRulesContractTest {
    @Test fun releaseKeepRulesPreserveReflectedWorkManagerAndRoomConstructors() {
        val candidates = listOf(
            File("src/main/keepRules/shrink-rules.keep"),
            File("android-sync/src/main/keepRules/shrink-rules.keep"),
        )
        val keepFile = candidates.firstOrNull { it.isFile }
            ?: error("Missing android-sync/src/main/keepRules/shrink-rules.keep")
        val text = keepFile.readText(Charsets.UTF_8)
        assertTrue(
            "RoomDatabase no-arg constructor must be kept for WorkDatabase_Impl",
            Regex("""-keepclassmembers\s+class\s+\*\s+extends\s+androidx\.room\.RoomDatabase\s*\{\s*<init>\(\);\s*\}""").containsMatchIn(text),
        )
        assertTrue(
            "InputMerger public no-arg constructor must be kept for DexReferences.unconstructible",
            Regex("""-keepclassmembers\s+class\s+\*\s+extends\s+androidx\.work\.InputMerger\s*\{\s*public\s+<init>\(\);\s*\}""").containsMatchIn(text),
        )
        assertTrue(
            "Concrete ListenableWorker constructors must be kept for WorkerFactory",
            Regex("""-keep\s+public\s+!abstract\s+class\s+\*\s+extends\s+androidx\.work\.ListenableWorker\s*\{\s*public\s+<init>\(\.\.\.\);\s*\}""").containsMatchIn(text),
        )
    }
}
