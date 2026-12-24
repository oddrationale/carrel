package org.carrel.downloads

import android.net.Uri
import android.os.Build
import androidx.annotation.RequiresApi
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject

/** For src/offline/carrier.ts. Before Android 14 `isAvailable` is false, and nothing else may be called. */
class DownloadsModule : Module() {
  @get:RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
  private val carrier
    get() = Carrier.of(requireNotNull(appContext.reactContext) { "The app is closing." })

  override fun definition() = ModuleDefinition {
    Name("CarrelDownloads")
    Events("change")

    Constant("isAvailable") {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE
    }

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      OnStartObserving("change") { carrier.onChange = { sendEvent("change") } }
      OnStopObserving("change") { carrier.onChange = null }

      Function("open") { owner: String, server: String, headers: Map<String, String> ->
        carrier.open(owner, server, headers)
      }
      Function("add") { entry: String, headers: Map<String, String> ->
        val e = requireNotNull(Queue.entryOf(JSONObject(entry)))
        carrier.add(
          e.copy(items = e.items.map { it.copy(part = pathOf(it.part), path = pathOf(it.path)) }),
          headers,
        )
      }
      Function("remove") { id: String -> carrier.remove(id) }
      Function("clear") { carrier.clear() }
      Function("forget") { person: String -> carrier.forget(person) }
      Function("wake") { carrier.wake() }
      Function("heard") { id: String -> carrier.queue.heard(id) }
      /** `ids`: the first is the one it is at, while it `isRunning`. */
      Function("state") {
        mapOf(
          "ids" to carrier.queue.ids(),
          "isRunning" to carrier.queue.isRunning(),
          "isWaiting" to (carrier.job?.isWaiting ?: false),
          "results" to carrier.queue.results(),
        )
      }
      Function("isOnWifi") { appContext.reactContext?.let { Carrier.isOnWifi(it) } ?: false }
      Function("isMixed") { appContext.reactContext?.let { Carrier.isMixed(it) } ?: false }
      Property("wifiOnly").get { carrier.wifiOnly }.set { value: Boolean -> carrier.wifiOnly = value }
    }
  }

  private fun pathOf(uri: String) = requireNotNull(Uri.parse(uri).path)
}
