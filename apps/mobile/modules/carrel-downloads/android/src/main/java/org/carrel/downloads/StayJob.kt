package org.carrel.downloads

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.annotation.RequiresApi

/** What the notification says. The words come from the app, so that they can change over the air. */
data class Says(val title: String, val text: String, val percent: Int, val link: String)

/**
 * Does nothing itself: while it runs, Android lets the app go on in the background, for something it sends. It is
 * only as long as the app runs, and doesn't come back when that was ended.
 */
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
class StayJob : JobService() {
  private var params: JobParameters? = null

  override fun onStartJob(params: JobParameters): Boolean {
    val says = Stay.says ?: return false
    this.params = params
    Stay.job = this
    show(says)
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean {
    Log.i(Carrier.TAG, "Can't stay in the background: ${params.stopReason}")
    Stay.job = null
    Stay.says = null
    Stay.onStop?.invoke()
    return false
  }

  fun show(says: Says) {
    val params = params ?: return
    getSystemService(NotificationManager::class.java).createNotificationChannel(channelOf(this))
    val open =
      PendingIntent.getActivity(
        this,
        StayJob::class.java.hashCode(),
        Intent(Intent.ACTION_VIEW, Uri.parse(says.link)).setPackage(packageName),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
      )
    val notification =
      Notification.Builder(this, CHANNEL)
        .setSmallIcon(R.drawable.carrel_download)
        .setContentIntent(open)
        .setCategory(Notification.CATEGORY_PROGRESS)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setShowWhen(false)
        .setContentTitle(says.title)
        .setContentText(says.text)
        .setProgress(100, says.percent.coerceIn(0, 100), says.percent < 0)
        .build()
    setNotification(params, NOTIFICATION, notification, JOB_END_NOTIFICATION_POLICY_REMOVE)
  }

  fun leave() {
    params?.let { jobFinished(it, false) }
    params = null
  }

  private companion object {
    const val NOTIFICATION = 116
  }
}

/** Called on the main thread. */
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
object Stay {
  private const val JOB = 116_001
  internal var says: Says? = null
  internal var job: StayJob? = null
  /** Android ended it: from now on the app can be stopped any moment. */
  var onStop: (() -> Unit)? = null

  /** Begins, or says something else. False: Android doesn't take it. */
  fun stay(context: Context, says: Says): Boolean {
    val before = this.says
    this.says = says
    if (before != null) {
      if (says != before) job?.show(says)
      return true
    }
    val network =
      NetworkRequest.Builder()
        .clearCapabilities()
        .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        .build()
    val info =
      JobInfo.Builder(JOB, ComponentName(context, StayJob::class.java))
        .setUserInitiated(true)
        .setRequiredNetwork(network)
        .setEstimatedNetworkBytes(JobInfo.NETWORK_BYTES_UNKNOWN.toLong(), JobInfo.NETWORK_BYTES_UNKNOWN.toLong())
        .build()
    val isTaken =
      try {
        jobs(context).schedule(info) == JobScheduler.RESULT_SUCCESS
      } catch (e: RuntimeException) {
        Log.w(Carrier.TAG, "Android doesn't let the app stay", e)
        false
      }
    if (!isTaken) this.says = null
    return isTaken
  }

  fun leave(context: Context) {
    if (says == null) return
    says = null
    job?.leave() ?: jobs(context).cancel(JOB)
    job = null
  }

  private fun jobs(context: Context) = context.getSystemService(JobScheduler::class.java)
}
