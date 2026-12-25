package org.carrel.sharing

import android.app.Activity
import android.content.ClipData
import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle

/** Another app shares files with Carrel, or opens one with it. */
open class ReceiveFiles : Activity() {
  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    // (Not once more when Android brings it back.)
    if (state == null) receive()
    finish()
  }

  private fun receive() {
    val files = filesOf(intent).filter(::isTheirs).distinct()
    val app = packageManager.getLaunchIntentForPackage(packageName) ?: return
    if (files.isNotEmpty()) {
      // The permission to read them goes to the app's own screen, and lasts as long as that.
      app.clipData = ClipData.newRawUri(null, files[0]).apply { files.drop(1).forEach { addItem(ClipData.Item(it)) } }
      app.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    try {
      startActivity(app)
    } catch (_: SecurityException) {
      // (Files that the other app didn't really let it read.)
      return
    }
    Shared.add(files)
  }

  private fun filesOf(intent: Intent): List<Uri> =
    when (intent.action) {
      Intent.ACTION_VIEW -> listOfNotNull(intent.data)
      Intent.ACTION_SEND -> listOfNotNull(oneOf(intent))
      Intent.ACTION_SEND_MULTIPLE -> severalOf(intent)
      else -> emptyList()
    }

  @Suppress("DEPRECATION")
  private fun oneOf(intent: Intent): Uri? =
    if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
    else intent.getParcelableExtra(Intent.EXTRA_STREAM)

  @Suppress("DEPRECATION")
  private fun severalOf(intent: Intent): List<Uri> =
    if (Build.VERSION.SDK_INT >= 33)
      intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
    else intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty()

  /** Not a file of Carrel's own: this app can read those, and the one that asks may not. */
  private fun isTheirs(uri: Uri): Boolean {
    if (uri.scheme != ContentResolver.SCHEME_CONTENT) return false
    // (`someone@authority` is the same one for another user of the phone.)
    val authority = uri.authority?.substringAfterLast('@') ?: return false
    return packageManager.resolveContentProvider(authority, 0)?.packageName != packageName
  }
}

/** The same for a file of which nobody knows what it is. A name of its own, so that it can be off. */
class ReceiveAnyFile : ReceiveFiles()

/** What has come, until the app takes it. */
internal object Shared {
  private val files = mutableListOf<Uri>()
  var onChange: (() -> Unit)? = null

  @Synchronized
  fun add(more: List<Uri>) {
    files.addAll(more)
    if (more.isNotEmpty()) onChange?.invoke()
  }

  @Synchronized fun take(): List<Uri> = files.toList().also { files.clear() }
}
