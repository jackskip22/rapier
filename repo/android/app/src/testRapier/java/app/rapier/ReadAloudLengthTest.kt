package app.rapier

import android.app.Application
import android.speech.tts.TextToSpeech
import android.webkit.WebView
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.util.ReflectionHelpers

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class ReadAloudLengthTest {
    private lateinit var controller: ActivityController<MainActivity>

    @After fun close() { controller.pause().stop().destroy() }

    @Test fun aLongDocumentIsSpokenInPiecesAndroidAccepts() {
        controller = Robolectric.buildActivity(MainActivity::class.java).create().start().resume()
        val activity = controller.get()
        val bridge = RapierBridge(activity, WebView(activity), ReflectionHelpers.getField(activity, "documents"),
            ReflectionHelpers.getField(activity, "billing"))
        val engine = TextToSpeech(activity) {}
        ReflectionHelpers.setField(bridge, "tts", engine)
        val text = (1..1500).joinToString(" ") { "word$it" } + " 🐝".repeat(2000)
        ReflectionHelpers.callInstanceMethod<Boolean>(bridge, "speakNow",
            ReflectionHelpers.ClassParameter.from(String::class.java, text),
            ReflectionHelpers.ClassParameter.from(String::class.java, "rapier-tts-1"),
            ReflectionHelpers.ClassParameter.from(Double::class.javaPrimitiveType, 1.0))
        val spoken = shadowOf(engine).spokenTextList
        assertTrue(spoken.size > 1 && spoken.all { it.length <= TextToSpeech.getMaxSpeechInputLength() })
        assertEquals(text, spoken.joinToString(""))
    }
}
