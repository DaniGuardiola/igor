package boo.igor.phone

import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** A call with an assistant. There's one at a time. */
class CallModule : Module() {
  private val context get() = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()

  /** JavaScript started again: a call it knows nothing of is no use, and nobody hears of it */
  @Volatile private var isGone = false

  override fun definition() = ModuleDefinition {
    Name("Call")
    Events("message", "broken", "lost", "hungUp", "sound")

    AsyncFunction("open") { who: Contact, hello: String, isLoud: Boolean ->
      CallService.line?.close()
      CallLine(context, who, hello, isLoud) { event, what -> if (!isGone) sendEvent(event, mapOf("what" to what)) }
      if (isGone) CallService.line?.close()
    }
    Function("hello") { hello: String -> CallService.line?.hello = hello }
    Function("send") { text: String -> CallService.line?.send(text) }
    Function("mute") { on: Boolean -> CallService.line?.mute(on) }
    Function("loud") { on: Boolean -> CallService.line?.loud(on) }
    Function("loudness") { CallService.line?.loudness() ?: 0.0 }
    Function("close") { CallService.line?.close() }

    OnDestroy {
      isGone = true
      CallService.line?.close()
    }
  }
}
