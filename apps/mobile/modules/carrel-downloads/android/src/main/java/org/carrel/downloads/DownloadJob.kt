package org.carrel.downloads

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobParameters
import android.app.job.JobService
import android.content.Intent
import android.graphics.drawable.Icon
import android.net.Network
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.util.Log
import androidx.annotation.RequiresApi
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.thread
import kotlin.concurrent.withLock

/** Fetches what is in the queue, one file after the other. Android keeps it going without the app. */
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
class DownloadJob : JobService() {
  private val carrier by lazy { Carrier.of(this) }
  private val queue
    get() = carrier.queue

  @Volatile private var params: JobParameters? = null
  private var run = 0
  private var network: Network? = null
  @Volatile private var fetcher: Fetcher? = null
  @Volatile private var at: Entry? = null

  /** Between two tries. */
  @Volatile
  var isWaiting = false
    private set
  private val pause = ReentrantLock()
  private val goOn = pause.newCondition()
  private var hurried = false
  private var shown = ""

  override fun onStartJob(params: JobParameters): Boolean {
    this.params = params
    // (Android wants to see one within seconds.)
    show(null, waiting = false)
    val run = queue.begin().also { this.run = it }
    fetcher = fetcherOn(params.network)
    carrier.job = this
    thread(name = "carrel-downloads") { work(params, run) }
    carrier.onChange?.invoke()
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean {
    Log.i(Carrier.TAG, "Stopped by Android: ${params.stopReason}")
    // (First of all, so that `work` leaves it to this.)
    this.params = null
    // (Only this run: the next one can have been asked for by now.)
    queue.rest(run)
    leave()
    carrier.finished()
    carrier.onChange?.invoke()
    return !queue.isEmpty()
  }

  /** From Wi-Fi to mobile, or back. */
  override fun onNetworkChanged(params: JobParameters) {
    // (Android also says so when the same one only got faster, or slower.)
    if (params.network == network) return
    val old = fetcher
    fetcher = fetcherOn(params.network)
    old?.close()
    hurry()
  }

  /** Only on the network Android gave this job: another one can be mobile data, with "Only on Wi-Fi" on. */
  private fun fetcherOn(network: Network?): Fetcher? {
    this.network = network
    return network?.let { Fetcher(it.socketFactory, { name -> it.getAllByName(name).toList() }) }
  }

  /** Doesn't wait any longer to try again. */
  fun hurry() = pause.withLock {
    hurried = true
    goOn.signalAll()
  }

  /** Nothing is wanted any more. */
  fun breakOff() {
    fetcher?.stop()
    hurry()
  }

  /** The one it is at can have been taken out. */
  fun breakOffUnwanted() {
    val now = at ?: return
    if (now.id !in queue.ids()) breakOff()
  }

  fun tellSize() {
    val params = params ?: return
    updateEstimatedNetworkBytes(params, queue.bytesLeft(), 0)
  }

  private fun leave() {
    fetcher?.close()
    hurry()
    if (carrier.job === this) carrier.job = null
  }

  private fun work(params: JobParameters, run: Int) {
    var again = false
    try {
      again = !fetchAll(run)
    } catch (e: Exception) {
      Log.e(Carrier.TAG, "The download broke off", e)
      queue.rest(run)
      again = !queue.isEmpty()
    }
    // (Android has stopped it, and starts it again by itself.)
    if (this.params !== params) return
    carrier.finished()
    leave()
    jobFinished(params, again)
    carrier.onChange?.invoke()
  }

  /** False: it is to be tried again later. */
  private fun fetchAll(run: Int): Boolean {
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
      show(entry, waiting = tries > 0)
      var got = false
      val outcome =
        fetcher?.get(item, headers, queue.gate(run, entry)) {
          if (!got) {
            got = true
            tries = 0
          }
          quietSince = SystemClock.elapsedRealtime()
          tell(entry)
        } ?: Outcome.LATER
      if (!queue.isCurrent(run)) return true
      when (outcome) {
        Outcome.DONE -> {
          tries = 0
          carrier.onChange?.invoke()
        }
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
          if (SystemClock.elapsedRealtime() - quietSince > PATIENCE_MS) {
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

  private var toldAt = 0L

  private fun tell(entry: Entry) {
    val now = SystemClock.elapsedRealtime()
    if (now - toldAt < TELL_MS) return
    toldAt = now
    show(entry, waiting = false)
    carrier.onChange?.invoke()
  }

  /** Only when it says something else than before: Android ignores an app that changes it all the time. */
  private fun show(entry: Entry?, waiting: Boolean) {
    val params = params ?: return
    val percent = entry?.let { queue.percent(it.id) } ?: 0
    val more = (queue.ids().size - 1).coerceAtLeast(0)
    val now = "${params.jobId} ${entry?.id} $percent $more $waiting"
    if (entry != null && now == shown) return
    shown = now
    val notification = notificationOf(entry, percent, more, waiting)
    setNotification(params, NOTIFICATION, notification, JOB_END_NOTIFICATION_POLICY_REMOVE)
  }

  private fun notificationOf(entry: Entry?, percent: Int, more: Int, waiting: Boolean): Notification {
    val channel =
      NotificationChannel(
        CHANNEL,
        getString(R.string.carrel_downloads_channel),
        NotificationManager.IMPORTANCE_LOW,
      )
    channel.setShowBadge(false)
    getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    val open =
      PendingIntent.getActivity(
        this,
        0,
        Intent(Intent.ACTION_VIEW, Uri.parse("carrel://downloads")).setPackage(packageName),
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
    val says =
      if (waiting) R.string.carrel_downloads_waiting else R.string.carrel_downloads_running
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
    const val CHANNEL = "downloads"
    const val NOTIFICATION = 286
    const val TELL_MS = 500L
    const val RETRY_MS = 5_000L
    const val RETRY_MAX_MS = 60_000L
    /** Without a byte for this long, the phone may rest. Android starts the job again after a while. */
    const val PATIENCE_MS = 10 * 60_000L
  }
}
