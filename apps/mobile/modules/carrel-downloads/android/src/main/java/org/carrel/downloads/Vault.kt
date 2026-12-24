package org.carrel.downloads

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.io.FileOutputStream
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

/**
 * The headers that say who asks, for as long as there is something to fetch: Android can start the job without the
 * app, and the app's own copy can only be read from JavaScript. The file isn't backed up, and only this phone's
 * keystore has the key to it.
 */
class Vault(private val file: File) {
  private var known: Map<String, String>? = null

  @Synchronized
  fun put(headers: Map<String, String>) {
    if (headers == known && file.exists()) return
    val cipher = Cipher.getInstance(KIND)
    cipher.init(Cipher.ENCRYPT_MODE, key())
    val sealed = cipher.doFinal(JSONObject(headers).toString().toByteArray())
    val next = File("${file.path}.new")
    FileOutputStream(next).use {
      it.write(cipher.iv.size)
      it.write(cipher.iv)
      it.write(sealed)
      it.fd.sync()
    }
    if (!next.renameTo(file)) throw java.io.IOException("The sign-in can't be kept for downloads.")
    known = headers
  }

  /** Null: there is none, or it can't be opened. Then downloads wait until the app is opened. */
  @Synchronized
  fun get(): Map<String, String>? {
    known?.let { return it }
    return try {
      val bytes = file.readBytes()
      val ivSize = bytes[0].toInt()
      val cipher = Cipher.getInstance(KIND)
      cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 1, ivSize))
      val at = 1 + ivSize
      val all = JSONObject(String(cipher.doFinal(bytes, at, bytes.size - at)))
      all.keys().asSequence().associateWith { all.getString(it) }.also { known = it }
    } catch (_: Exception) {
      null
    }
  }

  @Synchronized
  fun clear() {
    known = null
    file.delete()
    File("${file.path}.new").delete()
  }

  private fun key(): SecretKey {
    val store = KeyStore.getInstance(STORE).apply { load(null) }
    (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
    val make = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE)
    make.init(
      KeyGenParameterSpec.Builder(
          ALIAS,
          KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build()
    )
    return make.generateKey()
  }

  private companion object {
    const val STORE = "AndroidKeyStore"
    const val ALIAS = "carrel.downloads"
    const val KIND = "AES/GCM/NoPadding"
  }
}
