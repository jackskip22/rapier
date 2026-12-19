
plugins {
    id("com.android.asset-pack") version "9.3.1"
}

assetPack {
    packName.set("rapiernotes")
    dynamicDelivery {
        deliveryType.set("on-demand")
    }
}

val stageRapierNotes = tasks.register<Sync>("stageRapierNotes") {
    dependsOn(":app:stageRapierAssets")
    from(rootProject.layout.projectDirectory.file("app/build/generated/rapier-page/parts/rapier-notes.txt"))
    into(layout.projectDirectory.dir("src/main/assets/parts"))
}
tasks.configureEach { if (name != stageRapierNotes.name && !name.startsWith("clean")) dependsOn(stageRapierNotes) }
