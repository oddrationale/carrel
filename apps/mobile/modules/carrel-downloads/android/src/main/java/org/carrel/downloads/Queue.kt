package org.carrel.downloads

import java.io.File
import java.io.IOException
import org.json.JSONArray
import org.json.JSONObject

/** A file: from `url` into `part`, and to `path` once it is whole. `tag`: the start of its SHA-256. */
data class Item(
  val url: String,
  val part: String,
  val path: String,
  val size: Long,
  val tag: String,
)

/** An ebook or audiobook (an edition), with the files that are missing. `had`: the size of those that aren't. */
data class Entry(val id: String, val title: String, val items: List<Item>, val had: Long = 0)

data class Next(val entry: Entry, val item: Item)

/**
 * What is to be fetched, in order, for one person on one server. It is written down before anything is done with
 * it, so it is there after the app or the phone was restarted.
 *
 * It is also the one that says who may write. Everything that touches a book's file runs in `ifMine`, and that
 * and every change here exclude each other. So once `remove`, `clear` or `end` has returned, nothing of what was
 * going on before is written any more.
 *
 * What was cancelled is in a second file, and the phone can go off between the two. A book that is in both is
 * cancelled. So a cancel is written before the list, and leaves only once the list on the phone is without the book.
 * Only when someone asks for that book again it leaves first. `onStored`: one of the two was changed (for tests).
 */
class Queue(private val file: File, private val onStored: () -> Unit = {}) {
  private val cancelled = Cancelled(File("${file.path}.cancelled"), onStored)
  /** Whose books these are, and which server they come from. */
  private var owner: String? = null
  private var server: String? = null
  private val entries = mutableListOf<Entry>()
  /** What JavaScript hasn't heard yet: why an entry isn't here any more. Whole ones it sees by their files. */
  private val results = linkedMapOf<String, String>()
  /** Which run of the job is at work, and whether one is. An older one may not write. */
  private var run = 0
  private var running = false
  /** Whether nothing is in the list on the phone that isn't here any more. */
  private var isSaved = true

  init {
    read()
  }

  /** Something else than these can't stay: another person signed in, or the server has another address. */
  @Synchronized
  fun open(owner: String, server: String) {
    if (this.owner == owner && this.server == server) return
    // (Written with the first download: on a full phone this may not be what keeps the app from starting.)
    clear()
    this.owner = owner
    this.server = server
  }

  /** False: it can't be written down, so it isn't here. */
  @Synchronized
  fun add(entry: Entry): Boolean {
    val before = entries.toList()
    val at = entries.indexOfFirst { it.id == entry.id }
    if (at >= 0 && entries[at] == entry) return true
    // (The one that is going on keeps its place.)
    if (at >= 0) entries[at] = entry else entries.add(entry)
    val old = results.remove(entry.id)
    try {
      // (They want it after all. First this: with both on the phone, the cancel is what counts.)
      if (owner?.let { cancelled.remove(it, entry.id) } == false) throw IOException("It can't be written.")
      write()
      return true
    } catch (_: IOException) {
      entries.clear()
      entries.addAll(before)
      if (old != null) results[entry.id] = old
      saveList()
      return false
    }
  }

  @Synchronized
  fun remove(id: String) {
    val had = entries.removeAll { it.id == id }
    if (results.remove(id) != null || had) writeAnyhow()
    uncancel(id)
  }

  /** Someone tapped Cancel in the notification. The app can be closed, so what has come goes here. */
  @Synchronized
  fun cancel(id: String): Boolean {
    val entry = entries.find { it.id == id } ?: return false
    entries.remove(entry)
    owner?.let { cancelled.add(it, id) }
    for (item in entry.items) File(item.part).delete()
    // (On a full phone there can be room for it only now.)
    cancelled.save()
    writeAnyhow()
    return true
  }

  /** They have signed out, and nothing of theirs stays. */
  @Synchronized
  fun forget(person: String) {
    saveList()
    cancelled.forget(person)
  }

  /** (What was cancelled stays until the app has heard it, also when the sign-in has ended by then.) */
  @Synchronized
  fun clear() {
    entries.clear()
    results.clear()
    owner = null
    server = null
    run++
    running = false
    isSaved = false
    if (!deleteList()) writeAnyhow()
  }

  /** Why these stopped. Told until `heard`. */
  @Synchronized
  fun results(): Map<String, String> {
    cancelled.save()
    return results + cancelled.of(owner).associateWith { "cancelled" }
  }

  @Synchronized
  fun heard(id: String) {
    if (results.remove(id) != null) writeAnyhow()
    uncancel(id)
  }

  /** (If the list can't be put right, the cancel stays, and is told again.) */
  private fun uncancel(id: String) {
    if (saveList()) owner?.let { cancelled.remove(it, id) }
  }

  @Synchronized fun ids(): List<String> = entries.map { it.id }

  @Synchronized fun isEmpty(): Boolean = entries.isEmpty()

  @Synchronized fun isRunning(): Boolean = running

  /** What is still to come, in bytes. */
  @Synchronized
  fun bytesLeft(): Long =
    entries.sumOf { e -> e.items.sumOf { if (isThere(it)) 0L else it.size - File(it.part).length() } }
      .coerceAtLeast(0L)

  /** How far this one is, from 0 to 100. */
  @Synchronized
  fun percent(id: String): Int {
    val (_, _, items, had) = entries.find { it.id == id } ?: return 0
    val total = had + items.sumOf { it.size }
    if (total == 0L) return 0
    val done = had + items.sumOf { if (isThere(it)) it.size else File(it.part).length() }
    return (done * 100 / total).toInt().coerceIn(0, 100)
  }

  // ---- The job

  /** A run of the job begins. The number is for everything it does; the one before may not write any more. */
  @Synchronized
  fun begin(): Int {
    running = true
    return ++run
  }

  /** Whatever run there is, it is over. */
  @Synchronized
  fun stopped() {
    running = false
    run++
  }

  /** The next file. Null: there is nothing left, and this run is over (or was already). */
  @Synchronized
  fun next(mine: Int): Next? {
    if (mine != run) return null
    while (entries.isNotEmpty()) {
      val entry = entries.first()
      entry.items.firstOrNull { !isThere(it) }?.let { return Next(entry, it) }
      entries.removeAt(0)
      writeAnyhow()
    }
    running = false
    run++
    return null
  }

  /** This run gives up for now. */
  @Synchronized
  fun rest(mine: Int) {
    if (mine != run) return
    running = false
    run++
  }

  @Synchronized fun isCurrent(mine: Int): Boolean = mine == run

  /** This one can't be fetched. (Not what took its place in the meantime.) */
  @Synchronized
  fun fail(mine: Int, entry: Entry, why: String) {
    if (mine != run || !entries.removeAll { it === entry }) return
    results[entry.id] = why
    writeAnyhow()
  }

  /** The sign-in isn't taken any more: nothing here can be fetched with it. */
  @Synchronized
  fun end(mine: Int) {
    if (mine != run) return
    for (e in entries) results[e.id] = "ended"
    entries.clear()
    writeAnyhow()
  }

  /** For a run that is at work on this entry. */
  fun gate(mine: Int, entry: Entry): Gate =
    object : Gate {
      override fun <T : Any> ifMine(run: () -> T): T? =
        synchronized(this@Queue) {
          if (mine == this@Queue.run && entries.any { it === entry }) run() else null
        }
    }

  private fun isThere(item: Item) = File(item.path).length() == item.size && item.size > 0

  // ---- On the phone

  private fun read() {
    try {
      take(JSONObject(file.readText()))
    } catch (_: Exception) {
      // Nothing yet, or it can't be read. The app knows what is missing, and adds it again.
      entries.clear()
      results.clear()
      owner = null
    }
  }

  private fun take(all: JSONObject) {
    owner = all.optString("owner").ifEmpty { null }
    server = all.optString("server").ifEmpty { null }
    val list = all.optJSONArray("entries") ?: JSONArray()
    for (i in 0 until list.length()) entryOf(list.getJSONObject(i))?.let { entries.add(it) }
    val told = all.optJSONObject("results") ?: JSONObject()
    for (id in told.keys()) results[id] = told.getString(id)
    // (Cancelled, and the phone went off before this list could say so.)
    val gone = cancelled.of(owner)
    for (e in entries.filter { it.id in gone }) e.items.forEach { File(it.part).delete() }
    // (Written now: once the app has heard of the cancel, only this list still knows.)
    if (entries.removeAll { it.id in gone }) writeAnyhow()
  }

  private fun write() {
    val all =
      JSONObject()
        .put("owner", owner)
        .put("server", server)
        .put("entries", JSONArray(entries.map(::jsonOf)))
        .put("results", JSONObject(results.toMap()))
    writeWhole(file, all.toString())
    isSaved = true
    onStored()
  }

  /**
   * What is taken out must not come back after a restart, also on a full phone. Without the file nothing is
   * fetched until the app is opened, which knows what is missing.
   */
  private fun writeAnyhow() {
    isSaved = false
    try {
      write()
    } catch (_: IOException) {
      deleteList()
    }
  }

  private fun deleteList(): Boolean {
    val was = file.exists()
    if (was && !file.delete()) return false
    isSaved = true
    if (was) onStored()
    return true
  }

  /** Again, if it couldn't be done before. */
  private fun saveList(): Boolean {
    if (!isSaved) writeAnyhow()
    return isSaved
  }

  companion object {
    fun entryOf(o: JSONObject): Entry? {
      val list = o.optJSONArray("items") ?: return null
      return Entry(
        o.getString("id"),
        o.optString("title"),
        (0 until list.length()).map {
          val i = list.getJSONObject(it)
          Item(
            i.getString("url"),
            i.getString("part"),
            i.getString("path"),
            i.getLong("size"),
            i.getString("tag"),
          )
        },
        o.optLong("had"),
      )
    }

    private fun jsonOf(e: Entry) =
      JSONObject()
        .put("id", e.id)
        .put("title", e.title)
        .put("had", e.had)
        .put(
          "items",
          JSONArray(
            e.items.map {
              JSONObject()
                .put("url", it.url)
                .put("part", it.part)
                .put("path", it.path)
                .put("size", it.size)
                .put("tag", it.tag)
            }
          ),
        )
  }
}
