
plugins {
    id("com.android.asset-pack") version "9.3.1"
}

assetPack {
    packName.set("rapierdocument")
    dynamicDelivery {
        deliveryType.set("on-demand")
    }
}

val stageRapierDocument = tasks.register<Sync>("stageRapierDocument") {
    dependsOn(":app:stageRapierAssets")
    from(rootProject.layout.projectDirectory.file("app/build/generated/rapier-page/parts/rapier-document.txt"))
    into(layout.projectDirectory.dir("src/main/assets/parts"))
}
tasks.configureEach { if (name != stageRapierDocument.name && !name.startsWith("clean")) dependsOn(stageRapierDocument, ":plugins:stageRapierPlugins") }
