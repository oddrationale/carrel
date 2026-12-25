package org.carrel.downloads

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.InetAddress
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import javax.net.SocketFactory
import okhttp3.Call
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

/** What came of a file. */
enum class Outcome {
  /** It has its name, and is whole and right. */
  DONE,
  /** No connection, or an answer that isn't Carrel's. What has come stays. */
  LATER,
  /** Carrel doesn't take the sign-in any more. */
  ENDED,
  GONE,
  /** The server has another version by now. */
  CHANGED,
  /** It arrived whole, and wasn't right. */
  DAMAGED,
  FULL,
  /** It isn't wanted any more, or someone else is at it now. */
  STOPPED,
}

/** Runs something that writes, if it may still be done. Null: it may not. While it runs, nobody can take it back. */
interface Gate {
  fun <T : Any> ifMine(run: () -> T): T?
}

/** Gets one file at a time. */
class Fetcher(
  sockets: SocketFactory? = null,
  /** The addresses of a name. */
  look: ((String) -> List<InetAddress>)? = null,
  /** Room to leave on the phone. */
  private val spare: Long = 25L * 1024 * 1024,
) {
  private val client =
    OkHttpClient.Builder()
      .connectTimeout(20, TimeUnit.SECONDS)
      .readTimeout(30, TimeUnit.SECONDS)
      .apply {
        if (sockets != null) socketFactory(sockets)
        if (look != null)
          dns(
            object : Dns {
              override fun lookup(hostname: String) = look(hostname)
            }
          )
      }
      .build()
  @Volatile private var call: Call? = null
  @Volatile private var isClosed = false

  /** Breaks off what is on its way. */
  fun stop() {
    call?.cancel()
  }

  /** The same, and nothing is asked with this one any more. */
  fun close() {
    isClosed = true
    stop()
  }

  fun get(item: Item, headers: Map<String, String>, gate: Gate, onBytes: (Long) -> Unit): Outcome =
    try {
      fetch(item, headers, gate, onBytes) ?: finish(item, gate)
    } catch (e: IOException) {
      when {
        gate.ifMine {} == null -> Outcome.STOPPED
        isFull(e) -> Outcome.FULL
        else -> Outcome.LATER
      }
    } finally {
      call = null
    }

  /** Null: all of it is there. */
  private fun fetch(
    item: Item,
    headers: Map<String, String>,
    gate: Gate,
    onBytes: (Long) -> Unit,
  ): Outcome? {
    val part = File(item.part)
    val there =
      gate.ifMine {
        part.parentFile?.mkdirs()
        if (part.length() > item.size) part.delete()
        part.length()
      } ?: return Outcome.STOPPED
    if (there == item.size) return null
    val folder = part.parentFile
    if (folder != null && folder.usableSpace < item.size - there + spare) return Outcome.FULL

    val request = Request.Builder().url(item.url)
    headers.forEach { (name, value) -> request.header(name, value) }
    // (Not packed: a part has to fit the rest.)
    request.header("Accept-Encoding", "identity")
    if (there > 0) request.header("Range", "bytes=$there-").header("If-Range", "\"${item.tag}\"")
    val asked = client.newCall(request.build())
    call = asked
    // (It can have been taken back just before there was something to stop.)
    if (gate.ifMine {} == null) return Outcome.STOPPED
    if (isClosed) return Outcome.LATER
    asked.execute().use { answer ->
      refusal(answer, headers)?.let { return it }
      if (tagOf(answer) != item.tag) return Outcome.CHANGED
      val from = if (answer.code == 206) startOf(answer) else 0L
      // (Never bytes from another place than where they go.)
      if (from != 0L && from != there) return Outcome.LATER
      val body = answer.body ?: return Outcome.LATER
      val length = body.contentLength()
      if (length >= 0 && from + length != item.size) return Outcome.CHANGED
      val file = gate.ifMine { FileOutputStream(part, from > 0) } ?: return Outcome.STOPPED
      file.use { out ->
        val input = body.byteStream()
        val buffer = ByteArray(64 * 1024)
        var done = from
        while (true) {
          val n = input.read(buffer)
          if (n < 0) break
          if (done + n > item.size) return Outcome.CHANGED
          gate.ifMine { out.write(buffer, 0, n) } ?: return Outcome.STOPPED
          done += n
          onBytes(done)
        }
        // (So that it is all there when it gets its name, also if the phone goes off right then.)
        out.fd.sync()
        return if (done == item.size) null else Outcome.LATER
      }
    }
  }

  private fun refusal(answer: Response, headers: Map<String, String>): Outcome? {
    // The page of a hotel, or a proxy without the server behind it, can answer with any number.
    val carrel = answer.header(LEVEL_HEADER) != null
    val page = answer.header("Content-Type").orEmpty().startsWith("text/html", ignoreCase = true)
    if (!carrel || page) return Outcome.LATER
    if (answer.code == 200 || answer.code == 206) return null
    val says = answer.peekBody(2048).string()
    // (Sent on to another address, it was asked without the sign-in: OkHttp doesn't take that along.)
    val withSignIn = headers.all { (name, value) -> answer.request.header(name) == value }
    return when {
      answer.code == 401 && withSignIn && "\"unauthorized\"" in says -> Outcome.ENDED
      answer.code == 404 && "\"not_found\"" in says -> Outcome.GONE
      else -> Outcome.LATER
    }
  }

  private fun finish(item: Item, gate: Gate): Outcome {
    val part = File(item.part)
    val sum = MessageDigest.getInstance("SHA-256")
    part.inputStream().use { input ->
      val buffer = ByteArray(256 * 1024)
      while (true) {
        // (A large one takes a while, and Android can have stopped this by now.)
        if (gate.ifMine {} == null) return Outcome.STOPPED
        if (isClosed) return Outcome.LATER
        val n = input.read(buffer)
        if (n < 0) break
        sum.update(buffer, 0, n)
      }
    }
    val right = sum.digest().joinToString("") { "%02x".format(it) }.startsWith(item.tag)
    return gate.ifMine {
      if (!right) {
        part.delete()
        Outcome.DAMAGED
      } else if (part.renameTo(File(item.path))) Outcome.DONE
      else Outcome.LATER
    } ?: Outcome.STOPPED
  }

  companion object {
    /** In every answer of Carrel's. (API_LEVEL_HEADER in packages/shared) */
    const val LEVEL_HEADER = "Carrel-Api-Level"

    private fun tagOf(answer: Response) =
      answer.header("ETag").orEmpty().removePrefix("W/").replace("\"", "")

    private fun startOf(answer: Response) =
      Regex("^bytes (\\d+)-").find(answer.header("Content-Range").orEmpty())
        ?.groupValues?.get(1)?.toLongOrNull() ?: -1L

    private fun isFull(e: IOException) =
      Regex("ENOSPC|No space left", RegexOption.IGNORE_CASE).containsMatchIn(e.toString())
  }
}
