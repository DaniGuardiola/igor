package boo.igor.phone

import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaRecorder
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.core.net.toUri
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

/** Records what's said. expo-audio can too, but takes the app down when that goes to the back while a recording ends. */
class VoiceModule : Module() {
  private val context get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()
  private val audio get() = context.getSystemService(AudioManager::class.java)
  private var recorder: MediaRecorder? = null
  private var file: File? = null

  override fun definition() = ModuleDefinition {
    Name("Voice")

    AsyncFunction("start") {
      end()
      val to = File(context.cacheDir, "voice-${System.currentTimeMillis()}.m4a")
      @Suppress("DEPRECATION")
      val it = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) MediaRecorder(context) else MediaRecorder()
      recorder = it
      file = to
      hush(true)
      try {
        it.setAudioSource(MediaRecorder.AudioSource.MIC)
        it.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
        it.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
        it.setAudioSamplingRate(44_100)
        // half a megabyte a minute, enough for speech
        it.setAudioEncodingBitRate(64_000)
        it.setOutputFile(to.path)
        it.prepare()
        it.start()
      } catch (e: Exception) {
        end()
        throw e
      }
    }

    // since the last time it was asked, from 0 to 1
    Function("loudness") { runCatching { recorder!!.maxAmplitude / 32_767.0 }.getOrDefault(0.0) }

    AsyncFunction("stop") { end() }

    OnDestroy { end() }
  }

  /** Where the recording is; null when there's nothing in it. */
  @Synchronized
  private fun end(): String? {
    val it = recorder ?: return null
    recorder = null
    val isDone = runCatching { it.stop() }.isSuccess
    it.release()
    hush(false)
    return if (isDone) file!!.toUri().toString() else null
  }

  @delegate:RequiresApi(Build.VERSION_CODES.O)
  private val focus by lazy { AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE).build() }

  /** Music, and whatever else plays, stops for it and goes on after. */
  private fun hush(on: Boolean) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    if (on) audio.requestAudioFocus(focus) else audio.abandonAudioFocusRequest(focus)
  }
}
