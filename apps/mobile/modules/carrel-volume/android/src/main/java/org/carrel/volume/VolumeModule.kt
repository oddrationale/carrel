package org.carrel.volume

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** See the README. */
class VolumeModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("CarrelVolume")
    Events("press")

    OnStartObserving("press") { VolumeButtons.onPress = { sendEvent("press", mapOf("dir" to it)) } }
    OnStopObserving("press") { VolumeButtons.onPress = null }
    // (A reload of the JavaScript ends the module without taking its listeners away.)
    OnDestroy { VolumeButtons.onPress = null }
  }
}
