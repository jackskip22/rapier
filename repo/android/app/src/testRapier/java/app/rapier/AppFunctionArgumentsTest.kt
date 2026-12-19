package app.rapier

import android.app.Application
import android.app.appsearch.GenericDocument
import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class AppFunctionArgumentsTest {
    private val shapes = JSONObject(File("src/rapier/assets/app_functions_tools.json").readText())
    private fun doc() = GenericDocument.Builder<GenericDocument.Builder<*>>("", "", "")

    @Test fun anEditBecomesThePagesJson() {
        val first = doc().setPropertyString("old", "a").setPropertyString("new", "b").build()
        val second = doc().setPropertyString("old", "c").setPropertyString("new", "d").setPropertyString("heading", "Intro").build()
        val parameters = doc().setPropertyString("revision", "12").setPropertyDocument("changes", first, second)
            .setPropertyString("smuggled", "x").build()
        val json = AppFunctionArguments.json(parameters, shapes.getJSONObject("edit"))
        assertEquals(setOf("revision", "changes"), json.keys().asSequence().toSet())
        assertEquals("12", json.getString("revision"))
        val changes = json.getJSONArray("changes")
        assertEquals(2, changes.length())
        assertEquals("b", changes.getJSONObject(0).getString("new")); assertFalse(changes.getJSONObject(0).has("heading"))
        assertEquals("[\"Intro\"]", changes.getJSONObject(1).getJSONArray("heading").toString())
    }

    @Test fun numbersAndFlagsKeepTheirType() {
        val read = shapes.getJSONObject("read")
        val parameters = doc().setPropertyLong("limit", 20).setPropertyLong("lines", 3, 9).build()
        val json = AppFunctionArguments.json(parameters, read)
        assertEquals(20L, json.get("limit")); assertEquals("[3,9]", json.getJSONArray("lines").toString())
    }
}
