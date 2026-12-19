import rapier.build.AssetPackPolicy

plugins {
    id("com.android.asset-pack") version "9.3.1"
}

assetPack {
    packName.set("rapierjxlcomplete")
    dynamicDelivery {
        deliveryType.set("on-demand")
    }
}

val stageRapierJxlComplete = tasks.register<Sync>("stageRapierJxlComplete") {
    dependsOn(":app:stageRapierAssets")
    from(rootProject.layout.projectDirectory.dir("app/build/generated/rapier-page/parts")) {
        include(AssetPackPolicy.COMPLETE_PARTS.map { "rapier-$it.txt" })
        into("parts")
    }
    from(rootProject.layout.projectDirectory.file("../images/vendor/mediabunny/MPL-2.0.txt")) {
        into("licenses/mediabunny")
    }
    into(layout.projectDirectory.dir("src/main/assets"))
}
tasks.configureEach { if (name != stageRapierJxlComplete.name && !name.startsWith("clean")) dependsOn(stageRapierJxlComplete) }
