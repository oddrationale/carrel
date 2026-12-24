package org.carrel.downloads

import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.util.Log
import androidx.annotation.RequiresApi
import java.io.File

/**
 * The one queue of this app, the sign-in that goes with it, and the job that works on it. One thing at a time, so
 * that the end of one job can't take the sign-in from what was just added. (It can ask the queue, never the other
 * way round.)
 */
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
class Carrier private constructor(private val context: Context) {
  // (Not backed up: another phone has neither the files nor the key.)
  val queue = Queue(File(context.noBackupFilesDir, "downloads.json"))
  val vault = Vault(File(context.noBackupFilesDir, "downloads.key"))
  private val signIn = SignIn(queue, vault)
  private val settings = context.getSharedPreferences("carrel.downloads", Context.MODE_PRIVATE)

  /** JavaScript, while the app is open. */
  @Volatile var onChange: (() -> Unit)? = null

  /** Its screens run, not only the job. */
  val isAppOpen
    get() = onChange != null

  /** The job, while it is at work. */
  @Volatile var job: DownloadJob? = null

  var wifiOnly: Boolean
    get() = settings.getBoolean(WIFI_ONLY, false)
    @Synchronized set(value) {
      if (value == wifiOnly) return
      settings.edit().putBoolean(WIFI_ONLY, value).commit()
      if (queue.isEmpty()) return
      // (First of all the one that may use anything: Android can refuse the next one, and then this waits.)
      if (value) end()
      schedule()
    }

  /** Who is signed in, and where. What is on its way for them goes on; what is someone else's goes. */
  @Synchronized
  fun open(owner: String, server: String, headers: Map<String, String>) {
    queue.open(owner, server)
    if (queue.isEmpty()) return drop()
    try {
      vault.put(headers)
    } catch (e: Exception) {
      // (Not with the one from before.) The app knows what is missing, and adds it again.
      Log.w(TAG, "The sign-in can't be kept", e)
      clear()
      return queue.open(owner, server)
    }
    wake()
  }

  /** False: Android won't take it. Then nothing is left of it here. */
  @Synchronized
  fun add(entry: Entry, headers: Map<String, String>): Boolean {
    try {
      vault.put(headers)
    } catch (e: Exception) {
      Log.w(TAG, "The sign-in can't be kept", e)
      return false
    }
    if (!queue.add(entry)) return false.also { if (queue.isEmpty()) drop() }
    if (queue.isRunning()) {
      job?.tellSize()
      return true
    }
    if (schedule()) return true
    queue.remove(entry.id)
    if (queue.isEmpty()) drop()
    return false
  }

  /** Once this returns, nothing of it is written any more. */
  @Synchronized
  fun remove(id: String) {
    queue.remove(id)
    afterRemoval()
  }

  @Synchronized
  fun cancel(id: String) {
    if (queue.cancel(id)) afterRemoval()
    onChange?.invoke()
  }

  @Synchronized fun forget(person: String) = queue.forget(person)

  /** The same for everything, and the sign-in goes. */
  @Synchronized
  fun clear() {
    queue.clear()
    drop()
  }

  /** The app is on the screen: what waited tries again now. */
  @Synchronized
  fun wake() {
    if (queue.isEmpty()) return
    if (queue.isRunning()) job?.hurry() else schedule()
  }

  /** The job is over, or Android stopped it. */
  @Synchronized
  fun finished() = signIn.wipeIfDone()

  /** The server doesn't take these any more. */
  @Synchronized
  fun refused(run: Int, headers: Map<String, String>) = signIn.refused(run, headers)

  /** The queue was emptied: no sign-in, and no job. */
  private fun drop() {
    vault.clear()
    end()
  }

  /** Nothing is fetched any more, until there is another job. */
  private fun end() {
    queue.stopped()
    job?.breakOff()
    context.getSystemService(JobScheduler::class.java).cancel(JOB)
  }

  private fun afterRemoval() {
    if (queue.isEmpty()) drop() else job?.breakOffUnwanted()
  }

  /**
   * Whether the job may use this one. Android only knows that Wi-Fi has to be there, not that nothing else may. (If
   * nobody can say what it is, it is gone.)
   */
  fun mayUse(network: Network?): Boolean {
    if (!wifiOnly) return true
    val networks = context.getSystemService(ConnectivityManager::class.java)
    return networks.getNetworkCapabilities(network)?.let(Wifi::isOnly) ?: false
  }

  /** Only possible while the app is on the screen. A job that is there already is replaced. */
  private fun schedule(): Boolean {
    // Any network that is meant to reach further: one at home without the internet will do, and so will a VPN,
    // which also says what is under it.
    val network =
      NetworkRequest.Builder()
        .clearCapabilities()
        .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        .apply { if (wifiOnly) Wifi.KINDS.forEach(::addTransportType) }
        .build()
    val info =
      JobInfo.Builder(JOB, ComponentName(context, DownloadJob::class.java))
        .setUserInitiated(true)
        .setRequiredNetwork(network)
        .setEstimatedNetworkBytes(queue.bytesLeft(), 0)
        .setBackoffCriteria(5 * 60_000L, JobInfo.BACKOFF_POLICY_LINEAR)
        .setPersisted(true)
        .build()
    return try {
      context.getSystemService(JobScheduler::class.java).schedule(info) ==
        JobScheduler.RESULT_SUCCESS
    } catch (e: RuntimeException) {
      Log.w(TAG, "Android doesn't take the download", e)
      false
    }
  }

  companion object {
    const val TAG = "CarrelDownloads"
    private const val JOB = 286_001
    private const val WIFI_ONLY = "wifiOnly"
    @Volatile private var only: Carrier? = null

    /** Whether the app itself is on Wi-Fi now, and nothing else. */
    fun isOnWifi(context: Context) = ofApp(context)?.let(Wifi::isOnly) ?: false

    fun isMixed(context: Context) = ofApp(context)?.let(Wifi::isMixed) ?: false

    private fun ofApp(context: Context): NetworkCapabilities? {
      val networks = context.getSystemService(ConnectivityManager::class.java)
      return networks.getNetworkCapabilities(networks.activeNetwork)
    }

    fun of(context: Context): Carrier =
      only
        ?: synchronized(this) {
          only ?: Carrier(context.applicationContext).also { only = it }
        }
  }
}

/** Cancel, in the notification. */
class CancelReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return
    Log.i(Carrier.TAG, "Cancelled in the notification")
    intent.data?.lastPathSegment?.let { Carrier.of(context).cancel(it) }
  }
}
