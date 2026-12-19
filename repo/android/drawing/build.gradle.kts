
plugins {
    id("com.android.asset-pack") version "9.3.1"
}

assetPack {
    packName.set("rapierdrawing")
    dynamicDelivery {
        deliveryType.set("on-demand")
    }
}

val stageRapierDrawing = tasks.register<Sync>("stageRapierDrawing") {
    dependsOn(":app:stageRapierAssets")
    from(rootProject.layout.projectDirectory.file("app/build/generated/rapier-page/parts/rapier-drawing.txt"))
    into(layout.projectDirectory.dir("src/main/assets/parts"))
}
tasks.configureEach { if (name != stageRapierDrawing.name && !name.startsWith("clean")) dependsOn(stageRapierDrawing) }
