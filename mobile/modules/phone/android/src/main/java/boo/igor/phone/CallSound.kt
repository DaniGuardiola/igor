package boo.igor.phone

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AudioEffect
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.Process
import androidx.annotation.RequiresApi
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.concurrent.thread
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.sin

/** src/shared/voice.ts */
private const val UP_RATE = 16_000
private const val DOWN_RATE = 24_000

/** The microphone, a piece every 40 ms, without what the phone itself says. Throws when it can't be had. */
internal class CallMic(private val onPiece: (pcm: ByteBuffer) -> Unit, private val onGone: () -> Unit) {
  /** how loud it was since this was last set to 0, from 0 to 1 */
  @Volatile var peak = 0.0
  @Volatile private var isOver = false
  private val piece = ShortArray(UP_RATE / 25)
  private val effects = mutableListOf<AudioEffect>()

  // they were asked for it before (mobile/src/call-line.ts)
  @SuppressLint("MissingPermission")
  private val record = AudioRecord(
    MediaRecorder.AudioSource.VOICE_COMMUNICATION, UP_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
    maxOf(AudioRecord.getMinBufferSize(UP_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT), piece.size * 2 * 8),
  )

  init {
    try {
      val id = record.audioSessionId
      // on most phones they are on already for this source
      if (AcousticEchoCanceler.isAvailable()) AcousticEchoCanceler.create(id)?.let(effects::add)
      if (NoiseSuppressor.isAvailable()) NoiseSuppressor.create(id)?.let(effects::add)
      effects.forEach { it.enabled = true }
      record.startRecording()
      check(record.recordingState == AudioRecord.RECORDSTATE_RECORDING) { "The microphone is taken" }
    } catch (e: Exception) {
      release()
      throw e
    }
    thread(name = "call-mic") { listen() }
  }

  private fun listen() {
    Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
    while (!isOver) {
      val n = record.read(piece, 0, piece.size)
      if (n < 0) break
      peak = maxOf(peak, (0 until n).maxOfOrNull { abs(piece[it].toInt()) }.let { (it ?: 0) / 32_768.0 })
      val pcm = ByteBuffer.allocate(n * 2).order(ByteOrder.LITTLE_ENDIAN)
      pcm.asShortBuffer().put(piece, 0, n)
      if (!isOver && n > 0) onPiece(pcm)
    }
    release()
    if (!isOver) onGone()
  }

  private fun release() {
    effects.forEach { it.release() }
    record.release()
  }

  fun close() {
    isOver = true
  }
}

/**
 * The assistant's voice: its clips one after the other, and how far they were heard. The same as in the browser
 * (public/call-audio.js). It never stops, with silence in between: little waits in the phone's own buffer, so a stop is one at once.
 */
internal class CallVoice(private val onPlayed: (clip: Long, ms: Long, isOver: Boolean) -> Unit) {
  private class Clip(val n: Long) {
    val parts = ArrayDeque<ShortArray>()
    var isWhole = false
    /** in the first part */
    var at = 0
    /** samples that were taken */
    var gone = 0L
    val isOver get() = isWhole && parts.isEmpty()

    fun next(): Float {
      val part = parts.firstOrNull() ?: return 0f
      val x = part[at++] / 32_768f
      gone++
      if (at == part.size) {
        parts.removeFirst()
        at = 0
      }
      return x
    }
  }

  /** a clip was at `gone` samples when the phone has played its `frame`th */
  private class Mark(val frame: Long, val clip: Long, val gone: Long, val isOver: Boolean)

  private val clips = ArrayDeque<Clip>()
  private val marks = ArrayDeque<Mark>()
  /** what sounds on top: the soft sound, and the end of what was cut off, so that it doesn't click */
  private val extra = ArrayDeque<Float>()
  // Match public/call-audio.js. Keep incoming speech queued until the chime ends.
  private val ringback = FloatArray(DOWN_RATE * 46 / 100) {
    val t = it.toDouble() / DOWN_RATE
    val envelope = minOf(1.0, t * 50, (0.46 - t) * 50)
    (0.036 * envelope * (sin(2 * PI * 440 * t) + sin(2 * PI * 480 * t))).toFloat()
  }
  private val chime = FloatArray(DOWN_RATE / 4).also { notes ->
    for ((start, hz) in listOf(0 to 440, DOWN_RATE / 10 to 660)) {
      tone(hz, 0.1, 32).forEachIndexed { i, x -> notes[start + i] += x }
    }
  }
  private var live = false
  private var cue = 0

  @Synchronized
  fun connected() {
    if (live) return
    live = true
    cue = 0
  }

  private var gain = 1f
  private var loud = 1f
  private var said = 0
  /** frames given to the track */
  private var given = 0L
  private var afterTone: (() -> Unit)? = null
  @Volatile private var isOver = false

  init {
    thread(name = "call-voice") { speak() }
  }

  @Synchronized
  fun add(n: Long, pcm: ShortArray) {
    if (pcm.isEmpty()) return
    val clip = clips.find { it.n == n } ?: Clip(n).also(clips::add)
    clip.parts.add(pcm)
  }

  @Synchronized
  fun whole(n: Long) {
    clips.find { it.n == n }?.isWhole = true
  }

  @Synchronized
  fun duck(on: Boolean) {
    loud = if (on) 0.2f else 1f
  }

  /** Not another sound of the clips up to this one. */
  @Synchronized
  fun hush(upTo: Long) {
    val now = clips.firstOrNull()
    if (now != null && now.n <= upTo) mix(FloatArray(300) { now.next() * gain * (1 - it / 300f) })
    clips.removeAll { it.n <= upTo }
    loud = 1f
  }

  /** Nothing of a line that broke: the next one counts its clips from the start. */
  @Synchronized
  fun clear() {
    hush(Long.MAX_VALUE)
    marks.clear()
  }

  /** A short, soft sound: they were understood. */
  @Synchronized
  fun tick() = mix(tone(520))

  private fun tone(hz: Int, volume: Double = 0.05, decay: Int = 48) = FloatArray(DOWN_RATE * 3 / 20) {
    val t = it / DOWN_RATE.toFloat()
    val high = if (t < 0.01f) t / 0.01f else exp(-(t - 0.01f) * decay)
    (volume * high * sin(2 * PI * hz * t)).toFloat()
  }

  private fun mix(more: FloatArray) {
    for (i in more.indices) if (i < extra.size) extra[i] += more[i] else extra.add(more[i])
  }

  @Synchronized
  private fun fill(block: ShortArray) {
    for (i in block.indices) {
      if (!live || cue < chime.size) {
        val sample = if (live) chime[cue] else ringback.getOrNull(cue) ?: 0f
        block[i] = (sample * 32767).toInt().toShort()
        cue = (cue + 1) % (2 * DOWN_RATE)
        given++
        continue
      }
      gain += (loud - gain) * 0.002f
      val clip = clips.firstOrNull()
      val x = (extra.removeFirstOrNull() ?: 0f) + (clip?.next() ?: 0f) * gain
      block[i] = (x.coerceIn(-1f, 1f) * 32_767).toInt().toShort()
      given++
      if (clip == null) continue
      if (!clip.isOver && ++said < DOWN_RATE / 5) continue
      said = 0
      marks.add(Mark(given, clip.n, clip.gone, clip.isOver))
      if (clip.isOver) clips.removeFirst()
    }
  }

  /** What the phone has played by now. */
  @Synchronized
  private fun heard(upTo: Long): List<Mark> = buildList { while (marks.isNotEmpty() && marks.first().frame <= upTo) add(marks.removeFirst()) }

  private fun track() = AudioTrack.Builder()
    .setAudioAttributes(SPEECH)
    .setAudioFormat(AudioFormat.Builder().setSampleRate(DOWN_RATE).setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
    .setTransferMode(AudioTrack.MODE_STREAM)
    .setBufferSizeInBytes(AudioTrack.getMinBufferSize(DOWN_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT))
    .build()
    .apply { play() }

  private fun speak() {
    Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
    var track: AudioTrack? = null
    /** what was given to the tracks before this one */
    var before = 0L
    val block = ShortArray(DOWN_RATE / 100)
    while (!isOver) {
      val it = track ?: runCatching { track() }.getOrNull()
      if (it == null) {
        Thread.sleep(200)
        continue
      }
      track = it
      fill(block)
      // Android's audio went away under it, as it can when a headset comes or goes: another one goes on
      if (it.write(block, 0, block.size) < 0) {
        it.release()
        track = null
        before = given
        continue
      }
      for (m in heard(before + (it.playbackHeadPosition.toLong() and 0xffffffffL))) onPlayed(m.clip, m.gone * 1_000 / DOWN_RATE, m.isOver)
    }
    val done = afterTone
    try {
      if (done != null && track != null) {
        // As in call-line.ts. A buffer of silence after the notes lets them play before release.
        val end = ShortArray(DOWN_RATE / 4 + track.bufferSizeInFrames)
        for ((start, hz) in listOf(0 to 660, DOWN_RATE / 10 to 440)) {
          tone(hz).forEachIndexed { i, x -> end[start + i] = (end[start + i] + x * 32767).toInt().toShort() }
        }
        track.write(end, 0, end.size)
      }
    } finally {
      track?.release()
      done?.invoke()
    }
  }

  fun close(done: (() -> Unit)? = null) {
    afterTone = done
    isOver = true
  }
}

internal val SPEECH: AudioAttributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()

/**
 * The phone's sound is the call's: nothing else plays, and the voice comes out of the headset. Without one it's the speaker, or what
 * they hold to their ear, and then the screen is off while it's there. `onRoute`: which of the two it is; null: there's nothing to choose.
 */
internal class CallAudio(context: Context, private var isLoud: Boolean, private val onRoute: (String?) -> Unit, onTaken: () -> Unit) {
  private val audio = context.getSystemService(AudioManager::class.java)
  private val power = context.getSystemService(PowerManager::class.java)
  /** the screen is off while something is right in front of it, and on again after that */
  private val atEar =
    if (power.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) power.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "igor:ear").apply { setReferenceCounted(false) }
    else null
  private var isOver = false
  private val main = Handler(Looper.getMainLooper())

  @delegate:RequiresApi(Build.VERSION_CODES.O)
  private val focus by lazy {
    AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
      .setAudioAttributes(SPEECH)
      .setOnAudioFocusChangeListener({ if (it == AudioManager.AUDIOFOCUS_LOSS || it == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) onTaken() }, main)
      .build()
  }

  private val devices = object : AudioDeviceCallback() {
    override fun onAudioDevicesAdded(added: Array<AudioDeviceInfo>) = route()
    override fun onAudioDevicesRemoved(removed: Array<AudioDeviceInfo>) = route()
  }

  init {
    // A quick redial takes over the route. The old track mustn't reset it later.
    synchronized(Companion) {
      finishing?.close()
      finishing = null
    }
    // not while they are on the phone
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) check(audio.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) { "The sound is taken" }
    // the volume keys are the call's, and Android takes the voice out of what the microphone hears
    audio.mode = AudioManager.MODE_IN_COMMUNICATION
    // says at once what's there
    audio.registerAudioDeviceCallback(devices, main)
  }

  /** The speaker, or what they hold to their ear. A headset goes before both. */
  @Synchronized
  fun loud(on: Boolean) {
    isLoud = on
    route()
  }

  @Synchronized
  private fun route() {
    if (isOver) return
    val types = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) routeTo() else routeBefore12()
    val hasChoice = types.none { it in HEADSETS } && AudioDeviceInfo.TYPE_BUILTIN_EARPIECE in types
    if (hasChoice && !isLoud) atEar?.acquire(4 * 60 * 60_000L) else letScreenBe()
    onRoute(if (!hasChoice) null else if (isLoud) "speaker" else "ear")
  }

  /** What there is to choose from. */
  @RequiresApi(Build.VERSION_CODES.S)
  private fun routeTo(): List<Int> {
    val all = audio.availableCommunicationDevices
    val own = listOf(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, AudioDeviceInfo.TYPE_BUILTIN_EARPIECE)
    val to = (HEADSETS + if (isLoud) own else own.reversed()).firstNotNullOfOrNull { type -> all.find { it.type == type } }
    if (to != null && audio.communicationDevice?.id != to.id) audio.setCommunicationDevice(to)
    return all.map { it.type }
  }

  @Suppress("DEPRECATION")
  private fun routeBefore12(): List<Int> {
    val types = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).map { it.type }
    val isBluetooth = AudioDeviceInfo.TYPE_BLUETOOTH_SCO in types
    audio.isSpeakerphoneOn = types.none { it in HEADSETS } && (isLoud || AudioDeviceInfo.TYPE_BUILTIN_EARPIECE !in types)
    if (isBluetooth != audio.isBluetoothScoOn) if (isBluetooth) audio.startBluetoothSco() else audio.stopBluetoothSco()
    return types
  }

  /** Not against their ear: when it's still there, the screen waits until it isn't. */
  private fun letScreenBe() {
    if (atEar?.isHeld == true) atEar.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY)
  }

  /** Keep the route and audio focus through the last sound, even with JavaScript asleep. */
  fun afterTone(): () -> Unit {
    synchronized(Companion) { finishing = this }
    val finish = {
      synchronized(Companion) {
        if (finishing === this) {
          finishing = null
          close()
        }
      }
    }
    main.postDelayed({ finish() }, 1000)
    return finish
  }

  @Suppress("DEPRECATION")
  @Synchronized
  fun close() {
    isOver = true
    letScreenBe()
    audio.unregisterAudioDeviceCallback(devices)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) audio.clearCommunicationDevice()
    else {
      if (audio.isBluetoothScoOn) audio.stopBluetoothSco()
      audio.isSpeakerphoneOn = false
    }
    audio.mode = AudioManager.MODE_NORMAL
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) audio.abandonAudioFocusRequest(focus)
  }

  private companion object {
    var finishing: CallAudio? = null
    /** the first one there is */
    val HEADSETS = listOf(
      26, // AudioDeviceInfo.TYPE_BLE_HEADSET, since Android 12
      AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
      23, // AudioDeviceInfo.TYPE_HEARING_AID, since Android 9
      AudioDeviceInfo.TYPE_USB_HEADSET,
      // what Android isn't sure is one, such as headphones on an adapter
      AudioDeviceInfo.TYPE_USB_DEVICE,
      AudioDeviceInfo.TYPE_WIRED_HEADSET,
      AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
    )
  }
}
