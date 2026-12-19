package app.rapier

import org.json.JSONArray
import org.json.JSONObject
import java.io.File

internal class RapierWaterPro(directory: File, private val entitled: () -> Boolean) {
    private val palettes = WaterPalettes(File(directory, WaterPalettes.FILE_NAME))

    fun state(): JSONObject {
        val available = entitled()
        return JSONObject().put("available", available)
            .put("features", JSONArray(if (available) ProGate.WATER_FEATURES.toList() else emptyList<String>()))
    }

    fun authorize(feature: String): JSONObject {
        ProGate.requireWater(entitled(), feature)
        return JSONObject().put("authorized", true)
    }

    fun readPalettes(): JSONObject {
        ProGate.requireWater(entitled(), "palettes")
        return palettes.read()
    }

    fun writePalettes(args: JSONObject): JSONObject {
        ProGate.requireWater(entitled(), "palettes")
        return palettes.write(args.getString("revision"), args.getJSONArray("palettes"))
    }
}
