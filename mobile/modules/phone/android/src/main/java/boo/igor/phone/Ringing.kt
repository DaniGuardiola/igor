package boo.igor.phone

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationChannelGroupCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject
import kotlin.concurrent.thread

/** An assistant that calls (Ring in src/shared/ring.ts). */
internal class Ring(val id: String, val from: String, val avatar: String?, val folder: String, val path: String, val topic: String, val ringtone: String) {
  fun json(): String =
    JSONObject().put("id", id).put("from", from).put("avatar", avatar).put("folder", folder).put("path", path).put("topic", topic).put("ringtone", ringtone).toString()

  companion object {
    fun from(o: JSONObject) = Ring(
      id = o.getString("id"), from = o.getString("from"), avatar = if (o.isNull("avatar")) null else o.getString("avatar"), folder = o.getString("folder"),
      path = o.getString("path"), topic = o.getString("topic"), ringtone = o.optString("ringtone"),
    )
  }
}

/** The phone rings for an assistant, like for anybody who calls: a notification that rings until it's answered, and the whole screen when nobody uses the phone. */
internal object Ringing {
  private const val GROUP = "ringing"
  private const val QUIET = "ring.quiet"
  private val BUZZ = longArrayOf(0, 500, 300, 500, 1_700)
  private val TUNES = mapOf("ripple" to R.raw.ring_ripple, "porch" to R.raw.ring_porch, "lantern" to R.raw.ring_lantern, "hop" to R.raw.ring_hop, "orbit" to R.raw.ring_orbit)

  /** what rings. Android may end the app meanwhile, and the notification rings on: then that says it */
  @Volatile private var now: Ring? = null
  private val later = Handler(Looper.getMainLooper())
  private fun tag(id: String) = "ring:$id"
  /** they said here that they pick it up: what igor tells the others isn't for this phone */
  @Volatile var answering: String? = null
  /** its screen */
  @Volatile var onOver: ((String) -> Unit)? = null

  /** Whether it still rings. */
  fun isOn(context: Context, ring: Ring): Boolean {
    if (now?.id != ring.id && context.getSystemService(NotificationManager::class.java).activeNotifications.any { it.tag == tag(ring.id) }) now = ring
    return now?.id == ring.id
  }

  fun begin(context: Context, ring: Ring) {
    // then igor doesn't hear that this phone rings, and the computer does
    if (!canRing(context, ring)) return
    // igor says how long it still rings, or that it's over
    val said = say(context, ring.id, "rings") ?: say(context, ring.id, "rings") ?: return
    Faces.get(context, ring.avatar)
    now = ring
    val ms = maxOf(1_000, said)
    show(context, ring, ms)
    // without a connection the phone never hears that it's over
    val app = context.applicationContext
    later.postDelayed({ if (now?.id == ring.id && answering != ring.id) over(app) }, ms)
  }

  /** How long it goes on, in ms; null: it's over, or igor can't be reached. */
  fun say(context: Context, id: String, did: String): Long? = Igor.ask(context, "POST", "/api/voice/ring/$id", JSONObject().put("did", did))?.optLong("ms")

  /** Answered or declined, here or anywhere else, or nobody did. */
  fun gone(context: Context, ids: List<String>) {
    for (id in ids) if (id != answering) if (id == now?.id) over(context) else silence(context, id)
  }

  fun over(context: Context) {
    val id = now?.id
    now = null
    answering = null
    if (id == null) return
    silence(context, id)
    onOver?.invoke(id)
  }

  /** No sound any more. It can still be answered. */
  fun silence(context: Context, id: String) = NotificationManagerCompat.from(context).cancel(tag(id), 0)

  fun hush(context: Context, ring: Ring) {
    if (now?.id != ring.id || answering == ring.id) return
    silence(context, ring.id)
    show(context, ring, null)
  }

  private fun channel(ring: Ring) = "ring.${if (ring.ringtone in TUNES) ring.ringtone else TUNES.keys.first()}"

  private fun canRing(context: Context, ring: Ring): Boolean {
    val android = NotificationManagerCompat.from(context)
    // Android leaves its channels as they were when the group is turned off
    return android.areNotificationsEnabled() && android.getNotificationChannelGroupCompat(GROUP)?.isBlocked != true && android.getNotificationChannelCompat(channel(ring))?.importance != NotificationManagerCompat.IMPORTANCE_NONE
  }

  /** `ms`: for so long, with its sound; null: only to see */
  @SuppressLint("MissingPermission")
  private fun show(context: Context, ring: Ring, ms: Long?) {
    val android = NotificationManagerCompat.from(context)
    android.createNotificationChannelGroup(NotificationChannelGroupCompat.Builder(GROUP).setName("Assistants that call").build())
    val channel = if (ms == null) QUIET else channel(ring)
    android.createNotificationChannel(if (ms == null) quiet() else loud(context, channel))
    val screen = PendingIntent.getActivity(context, 0, RingActivity.intent(context, ring), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    val answer = PendingIntent.getActivity(context, 1, RingActivity.intent(context, ring).setAction(RingActivity.ANSWER), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    val no = Intent(context, DeclineReceiver::class.java).setData(Uri.fromParts("igor", ring.id, null)).addFlags(Intent.FLAG_RECEIVER_FOREGROUND)
    val decline = PendingIntent.getBroadcast(context, 0, no, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    val it = NotificationCompat.Builder(context, channel)
      .setSmallIcon(R.drawable.igor_phone)
      .setColor(0xffc56a3e.toInt())
      .setStyle(NotificationCompat.CallStyle.forIncomingCall(Faces.person(context, ring.from, ring.avatar, ring.folder), decline, answer))
      .setContentText(if (Notifications.hides(context)) "An assistant of yours" else ring.topic)
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(if (ms == null) NotificationCompat.PRIORITY_LOW else NotificationCompat.PRIORITY_MAX)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setContentIntent(screen)
      .setFullScreenIntent(screen, true)
      .setTimeoutAfter(ms ?: 60_000)
      .build()
    // again and again, until somebody does something
    if (ms != null) it.flags = it.flags or Notification.FLAG_INSISTENT
    android.notify(tag(ring.id), 0, it)
  }

  /** One for each ringtone: a channel's sound can't be changed. By its name, because the number may be another one in the next version. */
  private fun loud(context: Context, id: String): NotificationChannelCompat {
    val tune = id.removePrefix("ring.")
    val sound = Uri.parse("android.resource://${context.packageName}/raw/${context.resources.getResourceEntryName(TUNES[tune]!!)}")
    return NotificationChannelCompat.Builder(id, NotificationManagerCompat.IMPORTANCE_HIGH)
      .setName(tune.replaceFirstChar(Char::uppercase))
      .setGroup(GROUP)
      .setSound(sound, AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
      .setVibrationEnabled(true)
      .setVibrationPattern(BUZZ)
      .build()
  }

  private fun quiet() =
    NotificationChannelCompat.Builder(QUIET, NotificationManagerCompat.IMPORTANCE_LOW).setName("Silenced").setGroup(GROUP).build()

  /** Android 14 asks for it on some phones. Without it, a locked phone rings with only a notification. */
  fun mayTakeScreen(context: Context) = Build.VERSION.SDK_INT < 34 || context.getSystemService(NotificationManager::class.java).canUseFullScreenIntent()

  fun askForScreen(context: Context) {
    if (Build.VERSION.SDK_INT < 34) return
    context.startActivity(Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.fromParts("package", context.packageName, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
  }

  fun decline(context: Context, id: String) {
    if (now?.id == id) over(context) else silence(context, id)
    val began = SystemClock.elapsedRealtime()
    // Android gives a notification's button ten seconds, and one try may take eight
    if (say(context, id, "decline") == null && SystemClock.elapsedRealtime() - began < 1_500) say(context, id, "decline")
  }
}

/** Decline, in the notification. */
class DeclineReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val id = intent.data?.schemeSpecificPart ?: return
    val pending = goAsync()
    thread {
      try {
        Ringing.decline(context, id)
      } finally {
        pending.finish()
      }
    }
  }
}
