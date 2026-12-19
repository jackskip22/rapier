package app.rapier

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceStartPolicyTest {
    private val main = File("src/main")
    private fun sources() = File(main, "java").walkTopDown().filter { it.extension == "kt" }.toList()

    @Test fun onlyTheBridgesVoiceBeginStartsTheService() {
        val starts = sources().filter { it.name != "VoiceCaptureService.kt" }.flatMap { f ->
            f.readLines().mapIndexedNotNull { i, line -> if (line.contains("VoiceCaptureService.start(") || line.contains("VoiceCaptureService::class")) "${f.name}:${i + 1}" else null }
        }
        assertEquals("one call site: $starts", 1, starts.size)
        assertTrue(starts.single(), starts.single().startsWith("RapierBridge.kt"))
        val bridge = File(main, "java/app/rapier/RapierBridge.kt").readText()
        val begin = bridge.substringAfter("\"voice.begin\" ->").substringBefore("\"voice.dialog\" ->")
        assertTrue("started only inside voice.begin, and only with the microphone", begin.contains("VoiceCaptureService.start(") && begin.contains("if (microphone)"))
    }

    @Test fun nothingBackgroundReachesTheService() {
        val others = sources().filter { it.name != "VoiceCaptureService.kt" && it.name != "RapierBridge.kt" }
        for (f in others) assertFalse("${f.name} must not start the microphone service", f.readText().contains("VoiceCaptureService.ACTION_START") || f.readText().contains("VoiceCaptureService.start"))
        val manifest = File(main, "AndroidManifest.xml").readText()
        val service = Regex("<service[^>]*VoiceCaptureService[^>]*?(/>|>.*?</service>)", RegexOption.DOT_MATCHES_ALL).find(manifest)?.value ?: error("service declared")
        assertTrue("private", service.contains("android:exported=\"false\""))
        assertFalse("no intent filter", service.contains("intent-filter"))
        assertEquals("microphone type only with foreground services on", RapierForeground.ON, service.contains("foregroundServiceType=\"microphone\""))
        assertTrue(File(main, "java/app/rapier/VoiceCaptureService.kt").readText().contains("return START_NOT_STICKY"))
    }
}
