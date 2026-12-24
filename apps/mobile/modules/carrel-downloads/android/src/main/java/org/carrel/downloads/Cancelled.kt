package org.carrel.downloads

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import org.json.JSONArray
import org.json.JSONObject

/**
 * What people cancelled in the notification, until the app has written that down. By person, with nothing else about
 * them, so it can stay when their sign-in goes: without it the app would ask for the book again. (Not by server. The
 * same one can have another address by now, and a person's number is only theirs.)
 */
class Cancelled(private val file: File, private val onStored: () -> Unit = {}) {
  private val all = mutableMapOf<String, MutableSet<String>>()
  private var isSaved = true

  init {
    try {
      val told = JSONObject(file.readText())
      for (person in told.keys()) {
        val list = told.getJSONArray(person)
        all[person] = (0 until list.length()).mapTo(mutableSetOf()) { list.getString(it) }
      }
    } catch (_: Exception) {
      // Nothing yet.
      all.clear()
    }
  }

  fun of(person: String?): Set<String> = all[person]?.toSet().orEmpty()

  fun add(person: String, id: String) {
    if (all.getOrPut(person) { mutableSetOf() }.add(id)) isSaved = false
    save()
  }

  /** Returns whether it is gone from the phone as well. */
  fun remove(person: String, id: String): Boolean {
    val theirs = all[person]
    if (theirs != null && theirs.remove(id)) {
      if (theirs.isEmpty()) all.remove(person)
      isSaved = false
    }
    save()
    return isSaved
  }

  fun forget(person: String) {
    if (all.remove(person) == null) return
    isSaved = false
    save()
  }

  /** Again, if it couldn't be written before: the phone was full. */
  fun save() {
    if (isSaved) return
    if (all.isEmpty()) {
      val was = file.exists()
      isSaved = !was || file.delete()
      if (was && isSaved) onStored()
      return
    }
    try {
      writeWhole(file, JSONObject(all.mapValues { JSONArray(it.value) }).toString())
      isSaved = true
    } catch (_: IOException) {
      return // Later.
    }
    onStored()
  }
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
