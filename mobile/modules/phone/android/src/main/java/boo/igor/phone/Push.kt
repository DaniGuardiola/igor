package boo.igor.phone

import android.content.Context
import android.content.Intent
import android.util.Log
import org.json.JSONObject
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.MessagingReceiver
import org.unifiedpush.android.connector.UnifiedPush
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage
import java.util.concurrent.Executors

/** igor's news get here through Play services, as a web page's get to a browser: encrypted, and straight from the owner's igor. */
internal object Push {
  /** Signs up with igor's key. Asked for at every start: Play services answers with the same address, or with a new one that igor has to know. */
  fun register(context: Context, key: String) {
    if (Igor.id(context) == null) return
    UnifiedPush.saveDistributor(context, context.packageName)
    UnifiedPush.register(context, vapid = key)
  }

  fun unregister(context: Context) = UnifiedPush.unregister(context)
}

/** Here and not in a service: while it's at it, Android lets the app do its work also when the phone sleeps. */
@Suppress("DEPRECATION")
class PushReceiver : MessagingReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val pending = goAsync()
    executor.execute {
      try {
        super.onReceive(context, intent)
      } catch (e: Exception) {
        // such as news from an igor that's newer: not worth the app's end
        Log.w("igor", "couldn’t take a push", e)
      } finally {
        pending.finish()
      }
    }
  }

  override fun onNewEndpoint(context: Context, endpoint: PushEndpoint, instance: String) {
    val phone = Igor.id(context) ?: return
    val keys = endpoint.pubKeySet ?: return
    val to = JSONObject().put("endpoint", endpoint.url).put("keys", JSONObject().put("p256dh", keys.pubKey).put("auth", keys.auth))
    Igor.ask(context, "PUT", "/api/phones/$phone/push", to)
  }

  override fun onMessage(context: Context, message: PushMessage, instance: String) {
    if (!message.decrypted || Igor.address(context) == null) return
    val said = JSONObject(String(message.content))
    val gone = said.optJSONArray("gone")
    val ring = said.optJSONObject("ring")
    if (gone != null) List(gone.length(), gone::getString).let {
      Ringing.gone(context, it)
      Notifications.gone(context, it)
    } else if (ring != null) Ringing.begin(context, Ring.from(ring))
    else News.from(said).let {
      Faces.get(context, it.avatar)
      Notifications.arrive(context, it)
    }
  }

  override fun onRegistrationFailed(context: Context, reason: FailedReason, instance: String) = Unit

  override fun onUnregistered(context: Context, instance: String) = Unit

  private companion object {
    val executor = Executors.newSingleThreadExecutor()
  }
}
