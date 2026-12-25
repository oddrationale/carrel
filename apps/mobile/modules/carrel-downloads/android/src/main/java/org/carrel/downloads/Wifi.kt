package org.carrel.downloads

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.NetworkCapabilities.TRANSPORT_CELLULAR
import android.net.NetworkCapabilities.TRANSPORT_ETHERNET
import android.net.NetworkCapabilities.TRANSPORT_VPN
import android.net.NetworkCapabilities.TRANSPORT_WIFI

/** What "Only on Wi-Fi" goes by. A VPN says what is under it, and that can be mobile data as well. */
object Wifi {
  /** (A cable costs nothing either.) */
  val KINDS = listOf(TRANSPORT_WIFI, TRANSPORT_ETHERNET)

  fun isOnly(has: (Int) -> Boolean) = KINDS.any(has) && !has(TRANSPORT_CELLULAR)

  /** On Wi-Fi, and still not only: people can't see why it waits. */
  fun isMixed(has: (Int) -> Boolean) =
    has(TRANSPORT_VPN) && KINDS.any(has) && has(TRANSPORT_CELLULAR)

  fun isOnly(network: NetworkCapabilities) = isOnly(network::hasTransport)

  fun isMixed(network: NetworkCapabilities) = isMixed(network::hasTransport)

  /** What the app itself uses now. */
  fun ofApp(context: Context): NetworkCapabilities? {
    val networks = context.getSystemService(ConnectivityManager::class.java)
    return networks.getNetworkCapabilities(networks.activeNetwork)
  }
}
