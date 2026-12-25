package org.carrel.downloads

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.GeneralSecurityException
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
class Vault(private val file: File, private val seal: Seal = KeystoreSeal()) {
  private var known: Map<String, String>? = null

  @Synchronized
  fun put(headers: Map<String, String>) {
    if (headers == known && file.exists()) return
    val sealed = seal.close(JSONObject(headers).toString().toByteArray())
    val next = File("${file.path}.new")
    try {
      FileOutputStream(next).use {
        it.write(sealed)
        it.fd.sync()
      }
      if (!next.renameTo(file)) throw IOException("The sign-in can't be kept for downloads.")
    } catch (e: IOException) {
      next.delete()
      throw e
    }
    known = headers
  }

  /** Null: there is none, or it can't be opened. Then downloads wait until the app is opened. */
  @Synchronized
  fun get(): Map<String, String>? {
    known?.let { return it }
    return try {
      val all = JSONObject(String(seal.open(file.readBytes())))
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
}

/** When the sign-in goes. Only the `Carrier` calls this, one thing at a time. */
class SignIn(private val queue: Queue, private val vault: Vault) {
  init {
    // (The phone can have gone off between the last download and this.)
    wipeIfDone()
  }

  /** With nothing left to fetch, it isn't kept. */
  fun wipeIfDone() {
    if (queue.isEmpty()) vault.clear()
  }

  /** The server didn't take these. If there is a newer sign-in by now, that is still good. */
  fun refused(run: Int, headers: Map<String, String>) {
    if (vault.get() != headers) return
    queue.end(run)
    wipeIfDone()
  }
}

interface Seal {
  fun close(bytes: ByteArray): ByteArray

  fun open(sealed: ByteArray): ByteArray
}

/** With a key that never leaves this phone's keystore. */
class KeystoreSeal : Seal {
  override fun close(bytes: ByteArray): ByteArray =
    try {
      closeWith(key(), bytes)
    } catch (_: GeneralSecurityException) {
      // (A keystore can lose a key, or keep one that doesn't work. A new one is as good: this is written anew.)
      KeyStore.getInstance(STORE).apply { load(null) }.deleteEntry(ALIAS)
      closeWith(key(), bytes)
    }

  private fun closeWith(key: SecretKey, bytes: ByteArray): ByteArray {
    val cipher = Cipher.getInstance(KIND)
    cipher.init(Cipher.ENCRYPT_MODE, key)
    val sealed = cipher.doFinal(bytes)
    return byteArrayOf(cipher.iv.size.toByte()) + cipher.iv + sealed
  }

  override fun open(sealed: ByteArray): ByteArray {
    val ivSize = sealed[0].toInt()
    val cipher = Cipher.getInstance(KIND)
    cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, sealed, 1, ivSize))
    val at = 1 + ivSize
    return cipher.doFinal(sealed, at, sealed.size - at)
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
