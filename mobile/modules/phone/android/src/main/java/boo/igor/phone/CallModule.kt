package boo.igor.phone

import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** A call with an assistant. There's one at a time. */
class CallModule : Module() {
  private val context get() = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("Call")
    Events("message", "broken", "lost", "hungUp")

    AsyncFunction("open") { who: Contact, hello: String ->
      CallService.line?.close()
      CallLine(context, who, hello) { event, what -> sendEvent(event, mapOf("what" to what)) }
      // or the line itself would go to JavaScript
      Unit
    }
    Function("hello") { hello: String -> CallService.line?.hello = hello }
    Function("send") { text: String -> CallService.line?.send(text) }
    Function("mute") { on: Boolean -> CallService.line?.mute(on) }
    Function("loudness") { CallService.line?.loudness() ?: 0.0 }
    Function("close") { CallService.line?.close() }

    OnDestroy { CallService.line?.close() }
  }
}
