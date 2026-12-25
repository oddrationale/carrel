package org.carrel.downloads

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobParameters
import android.app.job.JobService
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.net.Network
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.annotation.RequiresApi
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.thread
import kotlin.concurrent.withLock

/**
 * Fetches what is in the queue, one file after the other. Android keeps it going without the app. It can stop this and
 * start it again on the same object, so everything of one run is in its `Work`. `work` is only changed where Android
 * calls: on the main thread.
 */
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
class DownloadJob : JobService() {
  private val carrier by lazy { Carrier.of(this) }
  private val queue
    get() = carrier.queue

  private val main = Handler(Looper.getMainLooper())
  @Volatile private var work: Work? = null

  /** Between two tries. */
  val isWaiting
    get() = work?.isWaiting ?: false

  override fun onStartJob(params: JobParameters): Boolean {
    val work = Work(params, queue.begin())
    this.work = work
    // (Android wants to see one within seconds.)
    work.show(null, waiting = false)
    carrier.job = this
    work.start()
    carrier.onChange?.invoke()
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean {
    Log.i(Carrier.TAG, "Stopped by Android: ${params.stopReason}")
    // (Only this run: the next one can have been asked for by now.)
    work?.let { queue.rest(it.run) }
    leave()
    carrier.onChange?.invoke()
    return !queue.isEmpty()
  }

  /** From Wi-Fi to mobile, or back. */
  override fun onNetworkChanged(params: JobParameters) {
    work?.useNetwork(params.network)
  }

  /** Doesn't wait any longer to try again. */
  fun hurry() {
    work?.hurry()
  }

  /** Nothing is wanted any more. */
  fun breakOff() {
    work?.breakOff()
  }

  /** The one it is at can have been taken out. */
  fun breakOffUnwanted() {
    val work = work ?: return
    val now = work.at ?: return
    if (now.id !in queue.ids()) work.breakOff()
  }

  fun tellSize() {
    val params = work?.params ?: return
    updateEstimatedNetworkBytes(params, queue.bytesLeft(), 0)
  }

  /** This run is over, one way or the other. */
  private fun leave() {
    work?.close()
    work = null
    if (carrier.job === this) carrier.job = null
    carrier.finished()
  }

  private inner class Work(val params: JobParameters, val run: Int) {
    @Volatile
    var at: Entry? = null
      private set

    @Volatile
    var isWaiting = false
      private set

    @Volatile private var network: Network? = params.network
    @Volatile private var fetcher = fetcherOn(network)
    private val pause = ReentrantLock()
    private val goOn = pause.newCondition()
    private var hurried = false
    @Volatile private var waitsForWifi = false
    private var shown = ""
    private var shownPercent = 0
    private var shownAt = 0L
    private var toldAt = 0L

    fun start() {
      thread(name = "carrel-downloads") {
        val again =
          try {
            !fetchAll()
          } catch (e: Exception) {
            Log.e(Carrier.TAG, "The download broke off", e)
            queue.rest(run)
            !queue.isEmpty()
          }
        main.post {
          // (Otherwise Android has stopped it, and starts it again by itself.)
          if (work === this) {
            leave()
            jobFinished(params, again)
            carrier.onChange?.invoke()
          }
        }
      }
    }

    fun useNetwork(next: Network?) {
      // (Android also says so when the same one only got faster or slower, or a VPN has something else under it.)
      if (next == network) {
        if (!carrier.mayUse(next)) fetcher?.stop() else if (waitsForWifi) hurry()
        return
      }
      network = next
      val old = fetcher
      fetcher = fetcherOn(next)
      old?.close()
      hurry()
    }

    /** Only on the network Android gave this job: another one can be mobile data, with "Only on Wi-Fi" on. */
    private fun fetcherOn(network: Network?): Fetcher? =
      network?.let { Fetcher(it.socketFactory, { name -> it.getAllByName(name).toList() }) }

    fun hurry() = pause.withLock {
      hurried = true
      goOn.signalAll()
    }

    fun breakOff() {
      fetcher?.stop()
      hurry()
    }

    fun close() {
      fetcher?.close()
      hurry()
    }

    /** False: it is to be tried again later. */
    private fun fetchAll(): Boolean {
      var tries = 0
      var quietSince = SystemClock.elapsedRealtime()
      var damaged: Item? = null
      while (true) {
        val (entry, item) = queue.next(run) ?: return true
        val headers = carrier.vault.get()
        if (headers == null) {
          // The app brings it when it is opened.
          queue.rest(run)
          return true
        }
        at = entry
        waitsForWifi = !carrier.mayUse(network)
        show(entry, waiting = tries > 0 || waitsForWifi)
        val outcome =
          if (waitsForWifi) Outcome.LATER
          else
            fetcher?.get(item, headers, queue.gate(run, entry)) {
              tries = 0
              quietSince = SystemClock.elapsedRealtime()
              tell(entry)
            } ?: Outcome.LATER
        if (!queue.isCurrent(run)) return true
        when (outcome) {
          Outcome.DONE -> tries = 0
          Outcome.STOPPED -> {}
          Outcome.DAMAGED -> {
            // Once can happen.
            if (damaged == item) queue.fail(run, entry, "damaged")
            damaged = item
          }
          Outcome.GONE -> queue.fail(run, entry, "gone")
          Outcome.CHANGED -> queue.fail(run, entry, "changed")
          Outcome.FULL -> queue.fail(run, entry, "full")
          Outcome.ENDED -> carrier.refused(run, headers)
          Outcome.LATER -> {
            waitsForWifi = !carrier.mayUse(network)
            val patience = if (waitsForWifi) WIFI_PATIENCE_MS else PATIENCE_MS
            if (SystemClock.elapsedRealtime() - quietSince > patience) {
              queue.rest(run)
              return false
            }
            tries++
            show(entry, waiting = true)
            rest((RETRY_MS shl (tries - 1).coerceAtMost(4)).coerceAtMost(RETRY_MAX_MS))
          }
        }
        if (outcome != Outcome.LATER) carrier.onChange?.invoke()
      }
    }

    private fun rest(ms: Long) = pause.withLock {
      val until = SystemClock.elapsedRealtime() + ms
      isWaiting = true
      carrier.onChange?.invoke()
      while (!hurried) {
        val left = until - SystemClock.elapsedRealtime()
        if (left <= 0) break
        goOn.awaitNanos(left * 1_000_000)
      }
      hurried = false
      isWaiting = false
    }

    // ---- What people see

    private fun tell(entry: Entry) {
      val now = SystemClock.elapsedRealtime()
      if (now - toldAt < TELL_MS) return
      toldAt = now
      if (!carrier.mayUse(network)) fetcher?.stop()
      show(entry, waiting = false)
      carrier.onChange?.invoke()
    }

    /**
     * Only when it says something else than before, and not every percent of a fast one: Android makes its buttons
     * anew each time, and a finger that is just on Cancel would have touched nothing.
     */
    fun show(entry: Entry?, waiting: Boolean) {
      if (work !== this) return
      val percent = entry?.let { queue.percent(it.id) } ?: 0
      val more = (queue.ids().size - 1).coerceAtLeast(0)
      val now = "${entry?.id} $more $waiting $waitsForWifi ${carrier.isAppOpen}"
      val time = SystemClock.elapsedRealtime()
      if (now == shown && (percent == shownPercent || time - shownAt < SHOW_MS)) return
      shown = now
      shownPercent = percent
      shownAt = time
      val says =
        when {
          !waiting -> R.string.carrel_downloads_running
          waitsForWifi -> R.string.carrel_downloads_waiting_wifi
          else -> R.string.carrel_downloads_waiting
        }
      val notification = notificationOf(entry, percent, more, says)
      setNotification(params, NOTIFICATION, notification, JOB_END_NOTIFICATION_POLICY_REMOVE)
    }
  }

  private fun notificationOf(entry: Entry?, percent: Int, more: Int, says: Int): Notification {
    getSystemService(NotificationManager::class.java).createNotificationChannel(channelOf(this))
    // An app that Android ended in the background comes back where it was, and Expo then loses the
    // address. So it starts anew, unless it is open: then it only goes to that screen.
    val anew =
      if (carrier.isAppOpen) 0 else Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK
    val open =
      PendingIntent.getActivity(
        this,
        // (Android tells two of these apart by the number, not by the flags.)
        anew,
        Intent(Intent.ACTION_VIEW, Uri.parse("carrel://downloads"))
          .setPackage(packageName)
          .addFlags(anew),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
      )
    val b =
      Notification.Builder(this, CHANNEL)
        .setSmallIcon(R.drawable.carrel_download)
        .setContentIntent(open)
        .setCategory(Notification.CATEGORY_PROGRESS)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setShowWhen(false)
    if (entry == null)
      return b.setContentTitle(getString(R.string.carrel_downloads_getting_ready))
        .setProgress(0, 0, true)
        .build()
    // (By its address each book has a Cancel of its own.)
    val cancel =
      PendingIntent.getBroadcast(
        this,
        0,
        Intent(this, CancelReceiver::class.java)
          .setData(Uri.Builder().scheme("carrel-download").authority("e").appendPath(entry.id).build()),
        PendingIntent.FLAG_IMMUTABLE,
      )
    b.setContentTitle(entry.title)
      .setContentText(getString(says, percent))
      .setProgress(100, percent, false)
      .addAction(
        Notification.Action.Builder(
            Icon.createWithResource(this, R.drawable.carrel_download),
            getString(R.string.carrel_downloads_cancel),
            cancel,
          )
          .build()
      )
    if (more > 0)
      b.setSubText(resources.getQuantityString(R.plurals.carrel_downloads_next, more, more))
    return b.build()
  }

  private companion object {
    const val NOTIFICATION = 286
    const val TELL_MS = 500L
    const val SHOW_MS = 10_000L
    const val RETRY_MS = 5_000L
    const val RETRY_MAX_MS = 60_000L
    /** Without a byte for this long, the phone may rest. Android starts the job again after a while. */
    const val PATIENCE_MS = 10 * 60_000L
    /** (A VPN can be like this for good.) */
    const val WIFI_PATIENCE_MS = 60_000L
  }
}

internal const val CHANNEL = "downloads"

/** In Android's settings: without a sound, and without a dot on the app's icon. */
internal fun channelOf(context: Context) =
  NotificationChannel(
      CHANNEL,
      context.getString(R.string.carrel_downloads_channel),
      NotificationManager.IMPORTANCE_LOW,
    )
    .apply { setShowBadge(false) }
