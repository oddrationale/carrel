package org.carrel.downloads

import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import androidx.annotation.RequiresApi
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject

/**
 * For src/offline/carrier.ts. Before Android 14 `isAvailable` is false, and then only `network` may be called. `stay`
 * and `leave` are for sending files (#116) and not used yet.
 */
class DownloadsModule : Module() {
  @get:RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
  private val carrier
    get() = Carrier.of(requireNotNull(appContext.reactContext) { "The app is closing." })

  override fun definition() = ModuleDefinition {
    Name("CarrelDownloads")
    Events("change", "stopped")

    Constant("isAvailable") {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE
    }

    /** What the app uses now. Null: nothing. Metered: it can cost something, as mobile data does and some Wi-Fi. */
    Function("network") {
      appContext.reactContext?.let(Wifi::ofApp)?.let {
        mapOf(
          "isOnlyWifi" to Wifi.isOnly(it),
          "isMetered" to !it.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED),
        )
      }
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
      Function("isOnWifi") { appContext.reactContext?.let(Wifi::ofApp)?.let(Wifi::isOnly) ?: false }
      Function("isMixed") { appContext.reactContext?.let(Wifi::ofApp)?.let(Wifi::isMixed) ?: false }
      Property("wifiOnly").get { carrier.wifiOnly }.set { value: Boolean -> carrier.wifiOnly = value }

      OnStartObserving("stopped") { Stay.onStop = { sendEvent("stopped") } }
      OnStopObserving("stopped") { Stay.onStop = null }
      /** Again to say something else. `percent` below 0: nobody knows. */
      AsyncFunction("stay") { title: String, text: String, percent: Int, link: String ->
          Stay.stay(requireNotNull(appContext.reactContext), Says(title, text, percent, link))
        }
        .runOnQueue(Queues.MAIN)
      AsyncFunction("leave") { appContext.reactContext?.let { Stay.leave(it) } }.runOnQueue(Queues.MAIN)
    }
  }

  private fun pathOf(uri: String) = requireNotNull(Uri.parse(uri).path)
}
