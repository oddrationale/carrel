package org.carrel.downloads

import java.io.File
import java.security.MessageDigest
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class DownloadsTest {
  @get:Rule val folder = TemporaryFolder()
  private val server = MockWebServer()
  private lateinit var queue: Queue
  private val fetcher = Fetcher(spare = 0)
  private val whale = ByteArray(300_000) { (it * 31 + it / 7).toByte() }

  @Before
  fun start() {
    server.start()
    queue = Queue(listFile())
    queue.open("ishmael", "https://a")
  }

  @After fun stop() = server.shutdown()

  private fun listFile() = File(folder.root, "downloads.json")

  private fun tagOf(bytes: ByteArray) =
    MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }.take(32)

  private fun item(name: String, bytes: ByteArray = whale) =
    Item(
      server.url("/files/$name").toString(),
      File(folder.root, "books/$name.part").path,
      File(folder.root, "books/$name").path,
      bytes.size.toLong(),
      tagOf(bytes),
    )

  private fun carrel(code: Int = 200) = MockResponse().setResponseCode(code).setHeader(Fetcher.LEVEL_HEADER, "20")

  private fun whole(bytes: ByteArray = whale) =
    carrel().setHeader("ETag", "\"${tagOf(bytes)}\"").setBody(Buffer().write(bytes))

  private fun rest(from: Int, bytes: ByteArray = whale) =
    carrel(206)
      .setHeader("ETag", "\"${tagOf(bytes)}\"")
      .setHeader("Content-Range", "bytes $from-${bytes.size - 1}/${bytes.size}")
      .setBody(Buffer().write(bytes, from, bytes.size - from))

  private fun error(code: Int, says: String) = carrel(code).setBody("""{"error":{"code":"$says"}}""")

  private fun get(entry: Entry, run: Int = queue.begin(), item: Item = entry.items[0]) =
    fetcher.get(item, mapOf("Authorization" to "Bearer whale"), queue.gate(run, entry)) {}

  private fun add(id: String, vararg items: Item) = Entry(id, id, items.toList()).also { assertTrue(queue.add(it)) }

  private fun part(item: Item, bytes: Int, of: ByteArray = whale) =
    File(item.part).apply { parentFile!!.mkdirs() }.writeBytes(of.copyOf(bytes))

  @Test
  fun `a file has its name once it is whole and right`() {
    val moby = add("moby", item("moby"))
    server.enqueue(whole())
    assertEquals(Outcome.DONE, get(moby))
    assertTrue(File(moby.items[0].path).readBytes().contentEquals(whale))
    assertFalse(File(moby.items[0].part).exists())
    val asked = server.takeRequest()
    assertEquals("Bearer whale", asked.getHeader("Authorization"))
    assertNull(asked.getHeader("Range"))
  }

  @Test
  fun `it goes on where the connection dropped, with the same version only`() {
    val moby = add("moby", item("moby"))
    server.enqueue(whole().setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY))
    assertEquals(Outcome.LATER, get(moby))
    val there = File(moby.items[0].part).length().toInt()
    assertTrue(there in 1 until whale.size)
    server.takeRequest()
    server.enqueue(rest(there))
    assertEquals(Outcome.DONE, get(moby))
    val asked = server.takeRequest()
    assertEquals("bytes=$there-", asked.getHeader("Range"))
    assertEquals("\"${tagOf(whale)}\"", asked.getHeader("If-Range"))
    assertTrue(File(moby.items[0].path).readBytes().contentEquals(whale))
  }

  @Test
  fun `a server that is away, or an answer from someone else, costs nothing`() {
    val moby = add("moby", item("moby"))
    part(moby.items[0], 1000)
    val hotel = MockResponse().setBody("<html>Sign in</html>").setHeader("Content-Type", "text/html")
    for (answer in
      listOf(
        MockResponse().setResponseCode(503),
        error(503, "unavailable"),
        MockResponse().setResponseCode(404),
        MockResponse().setResponseCode(401).setBody("\"unauthorized\""),
        hotel,
        rest(500),
      )) {
      server.enqueue(answer)
      assertEquals(Outcome.LATER, get(moby))
      assertEquals(1000, File(moby.items[0].part).length())
    }
    server.enqueue(rest(1000))
    assertEquals(Outcome.DONE, get(moby))
  }

  @Test
  fun `another version is never added to what is there`() {
    val moby = add("moby", item("moby"))
    part(moby.items[0], 1000)
    server.enqueue(whole(ByteArray(300_000) { 1 }))
    assertEquals(Outcome.CHANGED, get(moby))
    assertEquals(1000, File(moby.items[0].part).length())
  }

  @Test
  fun `the whole file replaces what is there when the server doesn't go on`() {
    val moby = add("moby", item("moby"))
    part(moby.items[0], 1000, ByteArray(1000) { 9 })
    server.enqueue(whole())
    assertEquals(Outcome.DONE, get(moby))
  }

  @Test
  fun `what arrived damaged doesn't get the name`() {
    val moby = add("moby", item("moby"))
    part(moby.items[0], 1000, ByteArray(1000) { 9 })
    server.enqueue(rest(1000))
    assertEquals(Outcome.DAMAGED, get(moby))
    assertFalse(File(moby.items[0].path).exists())
    assertFalse(File(moby.items[0].part).exists())
  }

  @Test
  fun `only Carrel itself can say that the sign-in or the file isn't there any more`() {
    val moby = add("moby", item("moby"))
    server.enqueue(error(401, "unauthorized"))
    assertEquals(Outcome.ENDED, get(moby))
    server.enqueue(error(404, "not_found"))
    assertEquals(Outcome.GONE, get(moby))
  }

  /** Holds a download in the middle, does something, and lets it go on. */
  private fun during(entry: Entry, run: Int, act: () -> Unit): Outcome {
    server.enqueue(whole().throttleBody(100_000, 300, TimeUnit.MILLISECONDS))
    val began = CountDownLatch(1)
    var outcome: Outcome? = null
    val at =
      thread {
        outcome =
          fetcher.get(entry.items[0], emptyMap(), queue.gate(run, entry)) { began.countDown() }
      }
    assertTrue(began.await(5, TimeUnit.SECONDS))
    act()
    at.join(10_000)
    return outcome!!
  }

  @Test
  fun `once a book is taken out, nothing of it is written any more`() {
    val moby = add("moby", item("moby"))
    val outcome =
      during(moby, queue.begin()) {
        queue.remove("moby")
        File(moby.items[0].part).delete()
      }
    assertEquals(Outcome.STOPPED, outcome)
    assertEquals(emptyList<String>(), File(folder.root, "books").list()!!.toList())
  }

  @Test
  fun `someone else's download stops when another person signs in`() {
    val moby = add("moby", item("moby"))
    val outcome = during(moby, queue.begin()) { queue.open("ahab", "https://a") }
    assertEquals(Outcome.STOPPED, outcome)
    assertTrue(queue.isEmpty())
    assertEquals(emptyMap<String, String>(), queue.results())
  }

  @Test
  fun `of two runs only the newer one writes`() {
    val moby = add("moby", item("moby"))
    var there = 0L
    val outcome =
      during(moby, queue.begin()) {
        queue.stopped()
        queue.begin()
        there = File(moby.items[0].part).length()
      }
    assertEquals(Outcome.STOPPED, outcome)
    assertEquals(there, File(moby.items[0].part).length())
  }

  @Test
  fun `Cancel takes away what has come, and is told until it was heard`() {
    val moby = add("moby", item("moby"))
    part(moby.items[0], 1000)
    assertTrue(queue.cancel("moby"))
    assertFalse(File(moby.items[0].part).exists())
    queue = Queue(listFile())
    assertEquals(mapOf("moby" to "cancelled"), queue.results())
    queue.heard("moby")
    assertEquals(emptyMap<String, String>(), Queue(listFile()).results())
  }

  private fun cancelledFile() = File("${listFile().path}.cancelled")

  @Test
  fun `a cancel is told once they are back, also after the sign-in ended and at another address`() {
    add("moby", item("moby"))
    queue.cancel("moby")
    queue.end(queue.begin())
    queue.clear()
    queue = Queue(listFile())
    assertEquals(emptyMap<String, String>(), queue.results())
    queue.open("ahab", "https://a")
    assertEquals(emptyMap<String, String>(), queue.results())
    queue.open("ishmael", "https://b")
    assertEquals(mapOf("moby" to "cancelled"), queue.results())
    queue.heard("moby")
    assertFalse(cancelledFile().exists())
  }

  @Test
  fun `a cancel on a full phone is written once there is room`() {
    add("moby", item("moby"))
    // (Nothing can be written there.)
    val full = File("${cancelledFile().path}.new").apply { mkdir() }
    queue.cancel("moby")
    assertFalse(cancelledFile().exists())
    assertEquals(mapOf("moby" to "cancelled"), queue.results())
    full.delete()
    queue.results()
    queue = Queue(listFile())
    queue.open("ishmael", "https://a")
    assertEquals(mapOf("moby" to "cancelled"), queue.results())
  }

  @Test
  fun `a cancel counts when the phone goes off before the list is written`() {
    val moby = add("moby", item("moby"))
    add("pip", item("pip"))
    part(moby.items[0], 1000)
    val list = listFile().readText()
    queue.cancel("moby")
    part(moby.items[0], 1000)
    listFile().writeText(list)
    queue = Queue(listFile())
    assertEquals(listOf("pip"), queue.ids())
    assertEquals("pip", queue.next(queue.begin())!!.entry.id)
    assertFalse(File(moby.items[0].part).exists())
    assertEquals(mapOf("moby" to "cancelled"), queue.results())
    // Also once the app has heard it, and the phone goes off again.
    queue.heard("moby")
    queue = Queue(listFile())
    assertEquals(listOf("pip"), queue.ids())
    assertEquals(emptyMap<String, String>(), queue.results())
  }

  @Test
  fun `a book that was cancelled and is asked for again is fetched, also after a restart`() {
    add("moby", item("moby"))
    queue.cancel("moby")
    add("moby", item("moby"))
    queue = Queue(listFile())
    queue.open("ishmael", "https://a")
    assertEquals(emptyMap<String, String>(), queue.results())
    assertEquals("moby", queue.next(queue.begin())!!.entry.id)
  }

  @Test
  fun `it isn't taken while the cancel can't be removed from the phone`() {
    val moby = add("moby", item("moby"))
    add("pip", item("pip"))
    queue.cancel("moby")
    queue.cancel("pip")
    val full = File("${cancelledFile().path}.new").apply { mkdir() }
    assertFalse(queue.add(moby))
    assertTrue(Queue(listFile()).isEmpty())
    full.delete()
    assertTrue(queue.add(moby))
    assertEquals(mapOf("pip" to "cancelled"), Queue(listFile()).results())
  }

  private class PhoneOff : Error()

  /**
   * The list and the cancels are two files, and the phone can go off after any change to either, or have no room
   * for one of them or both. Whatever it is: Moby was cancelled, and comes back only when someone asks for it.
   */
  @Test
  fun `wherever the phone goes off, only a book that is asked for again comes back`() {
    val moby = Entry("moby", "moby", listOf(item("moby")))
    val pip = Entry("pip", "pip", listOf(item("pip")))
    val noList = File("${listFile().path}.new")
    val noCancels = File("${cancelledFile().path}.new")
    // What they asked for last. (A cancel counts from the first change on the phone.)
    var asked = false
    fun want(queue: Queue) {
      asked = true
      queue.add(moby)
    }
    fun cancel(queue: Queue) {
      asked = false
      queue.cancel("moby")
    }
    val steps =
      mapOf<String, (Queue) -> Unit>(
        "nothing" to {},
        "cancel" to { cancel(it) },
        "heard" to { it.heard("moby") },
        "remove" to { it.remove("moby") },
        "clear" to { it.clear() },
        "forget" to { it.forget("ishmael") },
        "forget, clear" to { it.forget("ishmael"); it.clear() },
        "clear, forget" to { it.clear(); it.forget("ishmael") },
        "add" to { want(it) },
        "add, cancel" to { want(it); cancel(it) },
        "add, cancel, heard" to { want(it); cancel(it); it.heard("moby") },
      )
    var stops = 0
    // Before it: still in the list as well (the phone went off in the middle of the cancel), or not any more.
    val fulls = listOf(listOf(), listOf(noList), listOf(noCancels), listOf(noList, noCancels))
    for (torn in listOf(true, false)) {
      for (full in fulls) {
        for ((name, step) in steps) {
          var at = 0
          do {
            at++
            for (f in listOf(noList, noCancels, listFile(), cancelledFile())) f.delete()
            queue = Queue(listFile()).apply { open("ishmael", "https://a") }
            assertTrue(queue.add(moby) && queue.add(pip))
            val list = listFile().readText()
            queue.cancel("moby")
            if (torn) listFile().writeText(list)
            full.forEach { it.mkdir() }

            var left = at
            asked = false
            val wentOff =
              try {
                val now = Queue(listFile()) { if (--left == 0) throw PhoneOff() }
                now.open("ishmael", "https://a")
                step(now)
                false
              } catch (_: PhoneOff) {
                true
              }
            if (wentOff) stops++
            val case = "$name, torn: $torn, full: ${full.map { it.name }}, off after change $at: $wentOff"

            full.forEach { it.delete() }
            repeat(3) {
              queue = Queue(listFile()).apply { open("ishmael", "https://a") }
              if (!asked) assertFalse(case, "moby" in queue.ids())
              // (The app adds it again when it is neither coming nor cancelled.)
              if (asked) assertFalse(case, "moby" in queue.results())
              if (asked && !wentOff && full.isEmpty()) assertTrue(case, "moby" in queue.ids())
              if (full.isEmpty() && "clear" !in name) assertTrue(case, "pip" in queue.ids())
              // The app hears of it, and the phone is started again.
              queue.results().keys.forEach(queue::heard)
            }
            assertEquals(case, emptyMap<String, String>(), queue.results())
          } while (wentOff)
        }
      }
    }
    assertTrue("$stops", stops > 50)
  }

  @Test
  fun `a cancel is forgotten when they want it after all, or sign out`() {
    add("moby", item("moby"))
    add("pip", item("pip"))
    queue.cancel("moby")
    queue.cancel("pip")
    add("moby", item("moby"))
    assertEquals(setOf("pip"), queue.results().keys)
    queue.forget("ishmael")
    assertEquals(emptyMap<String, String>(), queue.results())
    assertFalse(cancelledFile().exists())
  }

  @Test
  fun `a VPN with mobile data under it isn't Wi-Fi`() {
    fun of(vararg kinds: Int) = kinds::contains
    val (mobile, wifi, cable, vpn) = listOf(0, 1, 3, 4)
    for (yes in listOf(of(wifi), of(cable), of(vpn, wifi))) assertTrue(Wifi.isOnly(yes))
    for (no in listOf(of(mobile), of(vpn), of(vpn, mobile), of(vpn, wifi, mobile))) assertFalse(Wifi.isOnly(no))
    assertTrue(Wifi.isMixed(of(vpn, wifi, mobile)))
    assertFalse(Wifi.isMixed(of(vpn, wifi)))
    assertFalse(Wifi.isMixed(of(vpn, mobile)))
  }

  @Test
  fun `checking a file ends when the job was stopped`() {
    val moby = add("moby", item("moby"))
    part(moby.items[0], whale.size)
    fetcher.close()
    assertEquals(Outcome.LATER, get(moby))
    assertTrue(File(moby.items[0].part).exists())
  }

  @Test
  fun `the queue is there after a restart, for the same person and server`() {
    val moby = add("moby", item("moby-1"), item("moby-2"))
    queue = Queue(listFile())
    queue.open("ishmael", "https://a")
    assertEquals(listOf("moby"), queue.ids())
    val run = queue.begin()
    assertEquals(Next(moby, moby.items[0]), queue.next(run))
    queue.open("ishmael", "https://b")
    assertTrue(queue.isEmpty())
    assertFalse(listFile().exists())
    assertNull(queue.next(run))
  }

  @Test
  fun `a file that is there already isn't fetched, and the end of the queue is the end of the run`() {
    val moby = add("moby", item("moby-1"), item("moby-2"))
    val pip = add("pip", item("pip"))
    File(folder.root, "books").mkdirs()
    File(moby.items[0].path).writeBytes(whale)
    val run = queue.begin()
    assertEquals(moby.items[1], queue.next(run)!!.item)
    assertEquals(50, queue.percent("moby"))
    File(moby.items[1].path).writeBytes(whale)
    assertEquals("pip", queue.next(run)!!.entry.id)
    queue.fail(run, pip, "gone")
    assertNull(queue.next(run))
    assertFalse(queue.isRunning())
  }

  @Test
  fun `how far it is counts the files that were there before, also after a restart`() {
    val two = item("moby-2")
    assertTrue(queue.add(Entry("moby", "moby", listOf(two), had = 3L * whale.size)))
    part(two, whale.size / 2)
    assertEquals(87, queue.percent("moby"))
    assertEquals(87, Queue(listFile()).percent("moby"))
  }

  @Test
  fun `when the sign-in ends, nothing waits any longer`() {
    add("moby", item("moby"))
    add("pip", item("pip"))
    queue.end(queue.begin())
    assertTrue(queue.isEmpty())
    assertEquals(setOf("moby", "pip"), queue.results().keys)
  }

  @Test
  fun `adding the same again doesn't disturb it, something else takes its place`() {
    val moby = add("moby", item("moby"))
    val gate = queue.gate(queue.begin(), moby)
    add("moby", item("moby"))
    assertEquals("yes", gate.ifMine { "yes" })
    add("moby", item("moby-2"))
    assertNull(gate.ifMine { "yes" })
  }

  @Test
  fun `the sign-in never goes to another address, and that one can't end it`() {
    val other = MockWebServer().apply { start() }
    try {
      server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", other.url("/files/moby")))
      other.enqueue(error(401, "unauthorized"))
      assertEquals(Outcome.LATER, get(add("moby", item("moby"))))
      assertEquals("Bearer whale", server.takeRequest().getHeader("Authorization"))
      assertNull(other.takeRequest().getHeader("Authorization"))
    } finally {
      other.shutdown()
    }
  }

  @Test
  fun `an ended sign-in counts after a redirect on the same server`() {
    server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", server.url("/elsewhere/moby")))
    server.enqueue(error(401, "unauthorized"))
    assertEquals(Outcome.ENDED, get(add("moby", item("moby"))))
  }

  @Test
  fun `an answer about the old version doesn't take out the new one`() {
    val old = add("moby", item("moby"))
    val run = queue.begin()
    val new = add("moby", item("moby", ByteArray(500) { 7 }))
    queue.fail(run, old, "changed")
    assertEquals(new, queue.next(run)?.entry)
    assertTrue(queue.results().isEmpty())
    queue.fail(run, new, "gone")
    assertEquals(mapOf("moby" to "gone"), queue.results())
  }

  /** Stands in for the phone's keystore. */
  private class Backwards : Seal {
    var isLost = false

    override fun close(bytes: ByteArray) = bytes.reversedArray()

    override fun open(sealed: ByteArray) =
      if (isLost) throw java.security.KeyStoreException("lost") else sealed.reversedArray()
  }

  private val key = Backwards()
  private val vaultFile by lazy { File(folder.root, "downloads.key") }
  private val first = mapOf("Authorization" to "Bearer first")
  private val second = mapOf("Authorization" to "Bearer second")

  @Test
  fun `a late refusal of the old sign-in leaves the new one alone`() {
    val vault = Vault(vaultFile, key)
    add("moby", item("moby"))
    val signIn = SignIn(queue, vault)
    val run = queue.begin()
    vault.put(first)
    vault.put(second)
    signIn.refused(run, first)
    assertEquals(listOf("moby"), queue.ids())
    assertEquals(second, vault.get())
    signIn.refused(run, second)
    assertEquals(mapOf("moby" to "ended"), queue.results())
    assertNull(vault.get())
    assertFalse(vaultFile.exists())
  }

  @Test
  fun `a sign-in left behind goes at the next start, unless there is something to fetch`() {
    Vault(vaultFile, key).put(first)
    add("moby", item("moby"))
    SignIn(queue, Vault(vaultFile, key))
    assertEquals(first, Vault(vaultFile, key).get())
    queue.remove("moby")
    SignIn(queue, Vault(vaultFile, key))
    assertFalse(vaultFile.exists())
  }

  @Test
  fun `a sign-in that can't be kept leaves nothing behind`() {
    vaultFile.mkdirs()
    File(vaultFile, "in the way").writeText("")
    assertTrue(runCatching { Vault(vaultFile, key).put(first) }.isFailure)
    assertFalse(File("${vaultFile.path}.new").exists())
  }

  @Test
  fun `without its key the sign-in can't be read, and nothing breaks`() {
    Vault(vaultFile, key).put(first)
    key.isLost = true
    assertNull(Vault(vaultFile, key).get())
  }

  @Test
  fun `it asks over the network it was given, and not after that is gone`() {
    val asked = mutableListOf<String>()
    val fetcher =
      Fetcher(
        javax.net.SocketFactory.getDefault(),
        { name -> asked.add(name); listOf(java.net.InetAddress.getLoopbackAddress()) },
        spare = 0,
      )
    val moby = add("moby", item("moby").let { it.copy(url = "http://carrel.example:${server.port}/files/moby") })
    val run = queue.begin()
    fun get() = fetcher.get(moby.items[0], first, queue.gate(run, moby)) {}
    server.enqueue(error(503, "busy"))
    assertEquals(Outcome.LATER, get())
    assertEquals(listOf("carrel.example"), asked)
    fetcher.close()
    assertEquals(Outcome.LATER, get())
    assertEquals(1, server.requestCount)
  }

  @Test
  fun `a full phone, or a broken list, doesn't keep the app from opening it`() {
    val list = File(folder.root, "nowhere/downloads.json")
    queue = Queue(list)
    queue.open("ishmael", "https://a")
    assertFalse(queue.add(Entry("moby", "moby", listOf(item("moby")))))
    assertTrue(queue.isEmpty())
    listFile().writeText("""{"owner":"ishmael","server":"https://a","entries":[{"title":"no id","items":[]}]}""")
    queue = Queue(listFile())
    assertTrue(queue.isEmpty())
    queue.open("ishmael", "https://a")
    add("moby", item("moby"))
    assertEquals(listOf("moby"), Queue(listFile()).ids())
  }

  @Test
  fun `the end of one run doesn't end the next one`() {
    val moby = add("moby", item("moby"))
    val old = queue.begin()
    queue.stopped()
    val new = queue.begin()
    queue.rest(old)
    assertTrue(queue.isRunning())
    assertEquals(moby, queue.next(new)?.entry)
  }
}
