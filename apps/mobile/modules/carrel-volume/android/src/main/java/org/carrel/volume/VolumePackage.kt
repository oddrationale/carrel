package org.carrel.volume

import android.content.Context
import android.view.KeyEvent
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityHandler

/** Hears the keys that reach the app's screen: those that no view, the reader's page included, has used. */
class VolumePackage : Package {
  override fun createReactActivityHandlers(activityContext: Context): List<ReactActivityHandler> =
    listOf(
      object : ReactActivityHandler {
        override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean = VolumeButtons.down(keyCode, event)

        override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean = VolumeButtons.up(keyCode)
      },
    )
}

internal object VolumeButtons {
  /** Set while the app takes the buttons: 1 is volume down (forward), -1 volume up. */
  @Volatile var onPress: ((Int) -> Unit)? = null

  /** The buttons whose press was taken, until they are let go. */
  private val held = mutableSetOf<Int>()

  fun down(keyCode: Int, event: KeyEvent?): Boolean {
    val dir =
      when (keyCode) {
        KeyEvent.KEYCODE_VOLUME_DOWN -> 1
        KeyEvent.KEYCODE_VOLUME_UP -> -1
        else -> return false
      }
    // A button that is held repeats: it stays with whoever got the press.
    if ((event?.repeatCount ?: 0) > 0) return keyCode in held
    val take = onPress
    if (take == null) {
      held.remove(keyCode)
      return false
    }
    held.add(keyCode)
    take(dir)
    return true
  }

  fun up(keyCode: Int): Boolean = held.remove(keyCode)
}
