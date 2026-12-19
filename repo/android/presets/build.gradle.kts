
plugins {
    id("com.android.asset-pack") version "9.3.1"
}

assetPack {
    packName.set("rapierpresets")
    dynamicDelivery {
        deliveryType.set("on-demand")
    }
}

val stageRapierPresets = tasks.register<Sync>("stageRapierPresets") {
    dependsOn(":app:stageRapierAssets")
    from(rootProject.layout.projectDirectory.file("app/build/generated/rapier-page/parts/rapier-presets.txt"))
    into(layout.projectDirectory.dir("src/main/assets/parts"))
}
tasks.configureEach { if (name != stageRapierPresets.name && !name.startsWith("clean")) dependsOn(stageRapierPresets, ":plugins:stageRapierPlugins") }
