package app.rapier

import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class AppFunctionsIndexTest {
    @Test fun theIndexNamesTheServicesFunctions() {
        val index = File("src/rapier/assets/app_functions.xml")
        val root = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(index).documentElement
        assertEquals("appfunctions", root.tagName)
        val functions = root.getElementsByTagName("appfunction")
        val ids = (0 until functions.length).map { i ->
            val function = functions.item(i) as org.w3c.dom.Element
            assertEquals("true", function.getElementsByTagName("enabled_by_default").item(0).textContent)
            function.getElementsByTagName("function_id").item(0).textContent
        }
        val tools = org.json.JSONObject(File("src/rapier/assets/app_functions_tools.json").readText()).keys().asSequence().toList()
        assertEquals(listOf(AgentFunctions.LIST_TOOLS, AgentFunctions.CALL_TOOL) + tools.map { AgentFunctions.PREFIX + it }, ids)
        val manifest = File("src/main/AndroidManifest.xml").readText()
        assertTrue(Regex("""android:name="\.RapierAgentService"[^>]*android:permission="android\.permission\.BIND_APP_FUNCTION_SERVICE"""").containsMatchIn(manifest))
        assertTrue(manifest.contains("""<property android:name="android.app.appfunctions" android:value="${index.name}" />"""))
        val v2 = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(File("src/rapier/assets/app_functions_v2.xml")).documentElement
        val v2Ids = v2.getElementsByTagName("functionId").let { list -> (0 until list.length).map { list.item(it).textContent } }
        assertEquals(ids, v2Ids)
        for (file in listOf("app_functions_v2.xml", "app_functions_schema.xsd")) {
            assertTrue(File("src/rapier/assets/$file").isFile)
            assertTrue(manifest.contains("""android:value="$file" />"""))
        }
    }
}
