
plugins {
    id("com.android.asset-pack") version "9.3.1"
}

assetPack {
    packName.set("rapierelementsdn")
    dynamicDelivery {
        deliveryType.set("on-demand")
    }
}

tasks.configureEach { if (!name.startsWith("clean")) dependsOn(":plugins:stageRapierPlugins") }
