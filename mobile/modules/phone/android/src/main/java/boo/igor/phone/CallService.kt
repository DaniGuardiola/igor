package boo.igor.phone

import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat

/** Keeps the call going with the screen off or another app in front, and shows that it's on: Android wants both to be one thing. */
class CallService : Service() {
  override fun onBind(intent: Intent?) = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val line = line
    if (intent?.action == HANG_UP) line?.hangUp()
    else if (line != null) {
      // Android may not let it, when they left the app that very moment
      runCatching { ServiceCompat.startForeground(this, ID, notification(line), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE) }.onFailure { line.lose("Couldn’t start the microphone.") }
      return START_NOT_STICKY
    }
    stopSelf()
    return START_NOT_STICKY
  }

  /** The app was swiped away. */
  override fun onTaskRemoved(rootIntent: Intent?) {
    line?.hangUp()
  }

  private fun notification(line: CallLine): Notification {
    NotificationManagerCompat.from(this).createNotificationChannel(NotificationChannelCompat.Builder(CALLS, NotificationManagerCompat.IMPORTANCE_LOW).setName("Calls").build())
    val hangUp = PendingIntent.getService(this, 0, Intent(this, CallService::class.java).setAction(HANG_UP), PendingIntent.FLAG_IMMUTABLE)
    // `n`: as in Notifications.withNumber
    val open = PendingIntent.getActivity(this, 0, Faces.open(this, "${line.who.path}?n=${line.since}"), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    return NotificationCompat.Builder(this, CALLS)
      .setSmallIcon(R.drawable.igor_phone)
      .setColor(0xffc56a3e.toInt())
      .setStyle(NotificationCompat.CallStyle.forOngoingCall(Faces.person(this, line.who.name, line.who.avatar, line.who.folder), hangUp))
      .setContentText("On a call")
      .setContentIntent(open)
      .setWhen(line.since)
      .setUsesChronometer(true)
      .setOngoing(true)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .build()
  }

  companion object {
    private const val CALLS = "calls"
    private const val HANG_UP = "hang-up"
    /** the others have a tag */
    private const val ID = 1

    /** the call that is on */
    @Volatile internal var line: CallLine? = null
      private set

    /** The app is in front: later it couldn't be started any more. */
    internal fun start(context: Context, on: CallLine) {
      line = on
      context.startService(Intent(context, CallService::class.java))
    }

    internal fun stop(context: Context, on: CallLine) {
      if (line !== on) return
      line = null
      context.stopService(Intent(context, CallService::class.java))
    }
  }
}
