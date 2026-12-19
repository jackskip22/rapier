package app.rapier

import android.app.appsearch.GenericDocument
import androidx.annotation.RequiresApi
import org.json.JSONArray
import org.json.JSONObject

@RequiresApi(31)
internal object AppFunctionArguments {
    fun json(document: GenericDocument, shape: JSONObject): JSONObject {
        val out = JSONObject()
        for (name in document.propertyNames) {
            val rule = shape.optJSONObject(name) ?: continue
            val values = values(document.getProperty(name), rule.optJSONObject("properties") ?: JSONObject())
            if (rule.optBoolean("list")) out.put(name, JSONArray(values)) else values.firstOrNull()?.let { out.put(name, it) }
        }
        return out
    }

    private fun values(raw: Any?, properties: JSONObject): List<Any> = when (raw) {
        is Array<*> -> raw.mapNotNull { item -> if (item is GenericDocument) json(item, properties) else item }
        is LongArray -> raw.toList()
        is DoubleArray -> raw.toList()
        is BooleanArray -> raw.toList()
        else -> emptyList()
    }
}
