package boo.igor.phone

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import java.nio.ByteOrder
import java.util.concurrent.TimeUnit

/**
 * A call: the microphone and the assistant's voice, over a WebSocket to igor (src/shared/voice.ts; the browser's is
 * src/web/lib/call-line.ts). All of it is here and not in JavaScript, whose timers stand still while the app is in the back.
 * `hello`: what it says first, each time it gets through. `isLoud`: see `loud`. `tell`: what the app hears of it. Throws when there's
 * no microphone.
 */
internal class CallLine(private val context: Context, val who: Contact, @Volatile var hello: String, isLoud: Boolean, private val tell: (event: String, what: String) -> Unit) {
  val since = System.currentTimeMillis()
  private val address = Igor.address(context)!!
  private val main = Handler(Looper.getMainLooper())
  private val again = Runnable { dial() }
  private val tooLong = Runnable { lose("The connection to igor was lost.") }
  private var ws: WebSocket? = null
  @Volatile private var isThrough = false
  /** igor has this call */
  @Volatile private var isIn = false
  /** The timer started. A reconnect doesn't start another call. */
  @Volatile private var connected = false
  @Volatile private var isMuted = false
  /** when the line broke; 0: it didn't, or igor has said something since */
  @Volatile private var brokenAt = 0L
  @Volatile private var isOver = false
  /** all of what's below is there, so that it can be closed */
  private var isWhole = false
  /** why it was over before that: the sound and the microphone have threads of their own */
  private var lostEarly: String? = null

  private val audio = CallAudio(context, isLoud, { tell("sound", it ?: "") }) { lose("The call ended: something else on the phone needed the sound.") }
  /** how far the voice is, also of what is still heard when the line is dead: igor goes on from there */
  @Volatile private var played: JSONObject? = null
  private val voice = CallVoice { clip, ms, isOver ->
    val now = JSONObject().put("clip", clip).put("ms", ms).put("over", isOver)
    played = now
    send(JSONObject(now.toString()).put("type", "played").toString())
  }
  private val mic = try {
    CallMic({ if (connected && isThrough && !isMuted) ws?.send(it.toByteString()) }, { lose("The microphone is gone.") })
  } catch (e: Exception) {
    voice.close()
    audio.close()
    throw e
  }
  // for the tries to get back, with the screen off. No call is that long: a lock without an end is one too many
  private val awake = context.getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "igor:call").apply {
    setReferenceCounted(false)
    acquire(4 * 60 * 60_000L)
  }

  init {
    synchronized(this) {
      isWhole = true
      try {
        lostEarly?.let { error(it) }
        CallService.start(context, this)
      } catch (e: Exception) {
        close()
        throw e
      }
      dial()
    }
  }

  @Synchronized
  private fun dial() {
    if (isOver) return
    val request = Request.Builder().url(address + PATH)
    Igor.headers(context, address).forEach(request::header)
    ws = http.newWebSocket(request.build(), object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        synchronized(this@CallLine) {
          if (isOver || ws !== webSocket) return
          webSocket.send(if (isIn) JSONObject(hello).put("again", true).put("played", played).toString() else hello)
          if (isMuted) webSocket.send("""{"type":"mute","on":true}""")
          isThrough = true
        }
      }

      override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
        if (isOver || ws !== webSocket) return
        val data = bytes.asByteBuffer().order(ByteOrder.LITTLE_ENDIAN)
        val clip = data.int.toLong() and 0xffffffffL
        voice.add(clip, ShortArray(data.remaining() / 2).also { data.asShortBuffer().get(it) })
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        if (isOver || ws !== webSocket) return
        if (brokenAt != 0L) {
          brokenAt = 0
          main.removeCallbacks(tooLong)
        }
        val m = JSONObject(text)
        when (m.getString("type")) {
          "clip-end" -> voice.whole(m.getLong("clip"))
          "duck" -> voice.duck(m.getBoolean("on"))
          "hush" -> voice.hush(m.getLong("upTo"))
          "taken" -> voice.tick()
          "ended" -> end("message", text)
          "alive" -> {}
          else -> {
            if (!connected && m.getString("type") == "state" && m.getString("state") != "starting") {
              voice.connected()
              connected = true
              webSocket.send("""{"type":"connected"}""")
            }
            isIn = true
            tell("message", text)
          }
        }
      }

      override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
        webSocket.close(1000, null)
        broke(webSocket)
      }

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = broke(webSocket)
    })
  }

  @Synchronized
  private fun broke(which: WebSocket) {
    if (isOver || ws !== which) return
    ws = null
    isThrough = false
    val now = SystemClock.elapsedRealtime()
    if (brokenAt == 0L) {
      brokenAt = now
      // whatever the tries are doing then: one may still wait for an answer
      main.postDelayed(tooLong, BACK_MS)
    }
    voice.clear()
    tell("broken", "")
    main.postDelayed(again, minOf(2_000, 250 + (now - brokenAt) / 2))
  }

  fun send(text: String) {
    if (isThrough) ws?.send(text)
  }

  /** The microphone stays on, and nothing of it leaves the phone. */
  fun mute(on: Boolean) {
    isMuted = on
  }

  /** Out of the speaker, or for the ear. */
  fun loud(on: Boolean) = audio.loud(on)

  fun loudness(): Double = mic.peak.also { mic.peak = 0.0 }

  /** The button in the notification. */
  fun hangUp() = end("hungUp", "")

  /** It's no use any more, and why. */
  fun lose(why: String) = end("lost", why)

  @Synchronized
  private fun end(event: String, what: String) {
    if (isOver) return
    if (!isWhole) {
      lostEarly = what
      return
    }
    // or igor waits for this phone to come back
    send("""{"type":"end"}""")
    tell(event, what)
    close()
  }

  @Synchronized
  fun close() {
    if (isOver) return
    isOver = true
    main.removeCallbacks(again)
    main.removeCallbacks(tooLong)
    // what was sent before still goes out
    if (isThrough) ws?.close(1000, null) else ws?.cancel()
    isThrough = false
    mic.close()
    if (connected) {
      voice.close(audio.afterTone())
    } else {
      voice.close()
      audio.close()
    }
    awake.release()
    CallService.stop(context, this)
  }

  private companion object {
    const val PATH = "/api/voice/call"
    /** igor keeps a call for this long when its line breaks */
    const val BACK_MS = 20_000L

    /** the timeouts are for getting through: OkHttp waits without one for what comes in an open WebSocket, and pings instead */
    val http by lazy { OkHttpClient.Builder().connectTimeout(5, TimeUnit.SECONDS).readTimeout(5, TimeUnit.SECONDS).pingInterval(10, TimeUnit.SECONDS).build() }
  }
}
