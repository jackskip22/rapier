
plugins {
    id("com.android.asset-pack") version "9.3.1"
}

assetPack {
    packName.set("rapierplugins")
    dynamicDelivery {
        deliveryType.set("on-demand")
    }
}

val rapierRoot = rootProject.layout.projectDirectory.dir("..")
val stageRapierPlugins = tasks.register<Exec>("stageRapierPlugins") {
    val script = rapierRoot.file("tools/android-plugin-packs.mjs").asFile
    val all = layout.buildDirectory.dir("plugin-files").get().asFile
    inputs.files(script, rapierRoot.file("tools/stage-plugin-pack.mjs"), rapierRoot.file("shell/plugin-loader.js"), rapierRoot.file("images/ocr.mjs"),
        rapierRoot.file("draw/letters.mjs"), rapierRoot.file("tools/font-subset-resources.mjs"),
        rapierRoot.file("shell/font-subset-resources.json"))
    inputs.files(fileTree(rapierRoot.dir("draw/letters")) { include("*.json", "*.json.gz") })
    inputs.files(fileTree(rapierRoot.dir("draw/letters-partial")) { include("*.json", "*.json.gz") })
    inputs.files(rapierRoot.file("presets/pins.mjs"), rapierRoot.file("editor/composer.js"))
    inputs.files(fileTree(rapierRoot.dir("draw/templates")) { include("*.json", "*.json.gz") })
    inputs.files(fileTree(rapierRoot.dir("draw/elements")) { include("*.json", "*.json.gz") })
    inputs.files(fileTree(rapierRoot.dir("shell/vendor")) { include("rapier-math-*.js") })
    inputs.files(fileTree(rapierRoot.dir("shell/vendor/font-subset")) { include("*.js") })
    outputs.dir(all)
    for (pack in listOf("plugins", "document", "ocr", "presets", "borders", "letters", "elementsac", "elementsdn", "elementsoz")) outputs.dir(rootProject.layout.projectDirectory.dir("$pack/src/main/assets/plugins"))
    outputs.upToDateWhen { false }
    commandLine("node", script.absolutePath, rootProject.layout.projectDirectory.asFile.absolutePath, all.absolutePath)
}
tasks.configureEach { if (name != stageRapierPlugins.name && !name.startsWith("clean")) dependsOn(stageRapierPlugins) }
