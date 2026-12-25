package org.carrel.sharing

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.OpenableColumns
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileNotFoundException

/** See the README. */
class SharingModule : Module() {
  private val context: Context
    get() = requireNotNull(appContext.reactContext) { "The app is closing." }

  override fun definition() = ModuleDefinition {
    Name("CarrelSharing")
    Events("shared")

    OnStartObserving("shared") { Shared.onChange = { sendEvent("shared") } }
    OnStopObserving("shared") { Shared.onChange = null }

    Function("offer") { books: Boolean, anyFile: Boolean ->
      offer(ReceiveFiles::class.java, books)
      offer(ReceiveAnyFile::class.java, anyFile)
    }
    AsyncFunction("take") { Shared.take().map(::describe) }
    AsyncFunction("copy") { uri: String, to: String ->
      val from = Uri.parse(uri)
      val file = File(requireNotNull(Uri.parse(to).path))
      val input = context.contentResolver.openInputStream(from) ?: throw FileNotFoundException(uri)
      input.use { file.outputStream().use { out -> it.copyTo(out, 256 * 1024) } }
    }
  }

  private fun offer(what: Class<*>, on: Boolean) {
    context.packageManager.setComponentEnabledSetting(
      ComponentName(context, what),
      if (on) PackageManager.COMPONENT_ENABLED_STATE_ENABLED
      else PackageManager.COMPONENT_ENABLED_STATE_DEFAULT,
      PackageManager.DONT_KILL_APP,
    )
  }

  private fun describe(uri: Uri): Map<String, Any?> {
    var name: String? = null
    var size: Double? = null
    try {
      context.contentResolver.query(uri, null, null, null, null)?.use {
        val names = it.getColumnIndex(OpenableColumns.DISPLAY_NAME)
        val sizes = it.getColumnIndex(OpenableColumns.SIZE)
        if (it.moveToFirst()) {
          if (names >= 0) name = it.getString(names)
          if (sizes >= 0 && !it.isNull(sizes)) size = it.getLong(sizes).toDouble()
        }
      }
    } catch (_: Exception) {
      // The other app can answer with anything. The file can still be there.
    }
    val type =
      try {
        context.contentResolver.getType(uri)
      } catch (_: Exception) {
        null
      }
    return mapOf("uri" to uri.toString(), "name" to name, "size" to size, "type" to type)
  }
}
