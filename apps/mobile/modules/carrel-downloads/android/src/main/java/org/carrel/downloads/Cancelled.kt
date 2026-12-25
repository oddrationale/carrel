package org.carrel.downloads

import java.io.File
import java.io.FileOutputStream
import java.io.IOException

/**
 * What people cancelled in the notification, until the app has written that down. By person, with nothing else about
 * them, so it can stay when their sign-in goes: without it the app would ask for the book again. (Not by server. The
 * same one can have another address by now, and a person's number is only theirs.)
 *
 * Each is an empty file next to `file`, with both numbers in its name. A full phone still takes that, but no folder
 * and nothing with something in it: the room of the partial file that a cancel deletes isn't there at once.
 */
class Cancelled(private val file: File, private val onStored: () -> Unit = {}) {
  fun of(person: String?): Set<String> {
    val start = fileOf(person, "").name
    val names = file.parentFile?.list().orEmpty()
    return names.filter { it.startsWith(start) }.mapTo(mutableSetOf()) { it.removePrefix(start) }
  }

  fun add(person: String, id: String) {
    try {
      FileOutputStream(fileOf(person, id)).use { it.fd.sync() }
      onStored()
    } catch (_: IOException) {
      // Then the app asks for it again.
    }
  }

  fun remove(person: String, id: String) {
    if (fileOf(person, id).delete()) onStored()
  }

  fun forget(person: String) = of(person).forEach { remove(person, it) }

  private fun fileOf(person: String?, id: String) = File("${file.path} $person $id")
}

/** All of it, or what was there before. */
internal fun writeWhole(file: File, text: String) {
  val next = File("${file.path}.new")
  FileOutputStream(next).use {
    it.write(text.toByteArray())
    it.fd.sync()
  }
  if (!next.renameTo(file)) throw IOException("${file.name} can't be written.")
}
