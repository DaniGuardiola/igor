package boo.igor.phone

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.app.RemoteInput
import androidx.core.content.LocusIdCompat
import androidx.core.content.edit
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import kotlin.concurrent.thread

/** Something an assistant wrote or asked (PhoneNews in src/shared/api.ts), or what the owner answered from here. */
internal data class News(
  val id: String,
  /** message, approval, takeover; mine: an answer */
  val kind: String,
  val chat: String,
  val from: String,
  val avatar: String?,
  val folder: String,
  val text: String,
  val detail: String?,
  val path: String,
  val at: Long,
  val until: Long?,
  val state: State = State.WAITING,
  val shown: Long = System.currentTimeMillis(),
) {
  enum class State { WAITING, SENDING, NOT_SENT, TOO_LATE }

  /** what's said in a chat is one notification, each thing to decide or do is its own */
  val tag get() = if (kind == "message" || kind == "mine") chat else id

  fun json(): JSONObject =
    JSONObject().put("id", id).put("kind", kind).put("chat", chat).put("from", from).put("avatar", avatar).put("folder", folder).put("text", text).put("detail", detail)
      .put("path", path).put("at", iso.format(at)).put("until", until?.let { iso.format(it) })
      .put("state", state.name).put("shown", shown)

  companion object {
    val iso get() = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSX", Locale.ROOT).apply { timeZone = TimeZone.getTimeZone("UTC") }

    fun from(o: JSONObject): News {
      val text = { key: String -> if (o.isNull(key)) null else o.getString(key) }
      return News(
        id = o.getString("id"), kind = o.getString("kind"), chat = o.getString("chat"), from = o.getString("from"), avatar = text("avatar"),
        folder = o.getString("folder"), text = o.getString("text"), detail = text("detail"), path = o.getString("path"),
        at = iso.parse(o.getString("at"))!!.time, until = text("until")?.let { iso.parse(it)!!.time },
        state = text("state")?.let(State::valueOf) ?: State.WAITING, shown = o.optLong("shown", System.currentTimeMillis()),
      )
    }
  }
}

/** An answer that igor hasn't got yet. The app takes it along when it's opened; its number is from here, so it arrives once. */
internal class Answer(val id: String, val chat: String, val text: String)

internal object Notifications {
  private const val MESSAGES = "messages"
  private const val NEEDS_YOU = "needs-you"
  private const val AT_ONCE = 8
  private val HIDDEN = mapOf("approval" to "Needs your OK", "takeover" to "Needs your hands", "mine" to "Your answer")
  /** Android takes a moment to have what it was given */
  private const val MOMENT = 5_000L

  /** the chat on the screen */
  @Volatile var looking: String? = null
  @Volatile var isInFront = false
  /** an answer didn't get out, and the app is running */
  @Volatile var onUnsent: (() -> Unit)? = null

  // ── what is shown ─────────────────────────────────────────────────────────

  private fun kept(context: Context) = context.getSharedPreferences("news", Context.MODE_PRIVATE)
  private fun JSONArray.objects() = List(length(), ::getJSONObject)

  private fun shown(context: Context) = JSONArray(kept(context).getString("shown", "[]")).objects().map(News::from)
  private fun setShown(context: Context, all: List<News>) = kept(context).edit { putString("shown", JSONArray(all.map(News::json)).toString()) }

  private fun onAndroid(context: Context) = context.getSystemService(NotificationManager::class.java).activeNotifications

  /** Without what was swiped away. */
  private fun stillShown(context: Context): List<News> {
    val tags = onAndroid(context).map { it.tag }.toSet()
    val justNow = System.currentTimeMillis() - MOMENT
    return shown(context).filter { it.tag in tags || it.shown > justNow }
  }

  @Synchronized
  fun arrive(context: Context, news: News) {
    // read before it got here
    if (news.id in gone(context)) return
    if (isInFront && looking == news.chat) return
    // two that come at once may come the wrong way round
    val all = (stillShown(context).filter { it.id != news.id } + news).sortedBy { it.at }
    setShown(context, all)
    draw(context, news.tag, all, rings = true)
  }

  /** Read or answered, here or anywhere else. */
  @Synchronized
  fun gone(context: Context, ids: List<String>) {
    kept(context).edit { putString("gone", JSONArray((gone(context) + ids).takeLast(100)).toString()) }
    drop(context) { it.id in ids }
  }

  private fun gone(context: Context): List<String> = JSONArray(kept(context).getString("gone", "[]")).let { List(it.length(), it::getString) }

  /** They're looking at the chat itself now. */
  fun seen(context: Context) {
    val chat = looking
    if (isInFront && chat != null) thread { drop(context) { it.chat == chat && it.kind == "message" } }
  }

  /** When the last of a chat's messages here was said. */
  fun newest(context: Context, chat: String) = stillShown(context).lastOrNull { it.chat == chat && it.kind == "message" }?.at

  @Synchronized
  fun drop(context: Context, which: (News) -> Boolean) {
    val all = stillShown(context)
    val (off, left) = all.partition(which)
    if (off.isEmpty()) return
    setShown(context, left)
    off.map { it.tag }.distinct().forEach { draw(context, it, left) }
  }

  @Synchronized
  fun change(context: Context, id: String, to: News.State) {
    val all = stillShown(context).map { if (it.id == id) it.copy(state = to, shown = System.currentTimeMillis()) else it }
    val news = all.find { it.id == id } ?: return
    setShown(context, all)
    // Yes closes what it was pressed in, so they'd think it worked
    draw(context, news.tag, all, rings = news.kind == "approval" && to != News.State.SENDING)
  }

  @Synchronized
  fun add(context: Context, answer: Answer) {
    val all = stillShown(context)
    val last = all.lastOrNull { it.tag == answer.chat } ?: return
    val more = all + last.copy(id = answer.id, kind = "mine", text = answer.text, at = System.currentTimeMillis(), state = News.State.SENDING, shown = System.currentTimeMillis())
    setShown(context, more)
    draw(context, answer.chat, more)
  }

  // ── answers that aren't sent ──────────────────────────────────────────────

  private fun answers(context: Context) = JSONArray(kept(context).getString("unsent", "[]")).objects().map { Answer(it.getString("id"), it.getString("chat"), it.getString("text")) }
  private fun setAnswers(context: Context, all: List<Answer>) = kept(context).edit(commit = true) {
    putString("unsent", JSONArray(all.map { JSONObject().put("id", it.id).put("chat", it.chat).put("text", it.text) }).toString())
  }

  @Synchronized
  fun keep(context: Context, answer: Answer) = setAnswers(context, answers(context) + answer)

  @Synchronized
  fun sent(context: Context, answer: Answer) {
    setAnswers(context, answers(context).filter { it.id != answer.id })
    // what came while it was on its way isn't answered by it
    val since = shown(context).find { it.id == answer.id }?.shown ?: return
    drop(context) { it.tag == answer.chat && (it.id == answer.id || it.kind != "mine" && it.shown <= since) }
  }

  /** The app sends them from here on: those in the chats it knows. */
  @Synchronized
  fun takeUnsent(context: Context, chats: List<String>): List<Answer> {
    val (taken, left) = answers(context).partition { it.chat in chats }
    if (taken.isEmpty()) return taken
    setAnswers(context, left)
    drop(context) { it.kind == "mine" && it.chat in chats }
    return taken
  }

  @Synchronized
  fun forget(context: Context) {
    Ringing.over(context)
    NotificationManagerCompat.from(context).cancelAll()
    kept(context).edit(commit = true) { clear() }
  }

  /** Only who it is from: somebody else may look at this phone. */
  fun hides(context: Context) = kept(context).getBoolean("hides", false)

  @Synchronized
  fun setHides(context: Context, on: Boolean) {
    kept(context).edit(commit = true) { putBoolean("hides", on) }
    val all = stillShown(context)
    all.map { it.tag }.distinct().forEach { draw(context, it, all) }
  }

  // ── how it looks ──────────────────────────────────────────────────────────

  @SuppressLint("MissingPermission")
  private fun draw(context: Context, tag: String, all: List<News>, rings: Boolean = false) {
    val android = NotificationManagerCompat.from(context)
    val hides = hides(context)
    val here = all.filter { it.tag == tag }.takeLast(AT_ONCE)
    val last = here.lastOrNull { it.kind != "mine" } ?: here.lastOrNull() ?: return cancel(context, tag)
    val person = Faces.person(context, last.from, last.avatar, last.folder)
    Faces.needShortcut(context, last, person)
    for ((id, name) in listOf(MESSAGES to "Messages", NEEDS_YOU to "Needs you")) {
      android.createNotificationChannel(NotificationChannelCompat.Builder(id, NotificationManagerCompat.IMPORTANCE_HIGH).setName(name).build())
    }

    val talk = NotificationCompat.MessagingStyle(Person.Builder().setName("You").build())
    for (news in here) {
      // the question comes last: closed, only that is seen, and open it stands above its buttons
      if (!hides && !news.detail.isNullOrEmpty()) talk.addMessage("${news.detail}\n", news.at, person)
      talk.addMessage(words(if (hides) news.copy(text = HIDDEN[news.kind] ?: "New message") else news), news.at, if (news.kind == "mine") null else person)
    }
    val builder = NotificationCompat.Builder(context, if (last.kind == "message" || last.kind == "mine") MESSAGES else NEEDS_YOU)
      .setSmallIcon(R.drawable.igor_mark)
      .setColor(0xffc56a3e.toInt())
      .setStyle(talk)
      .setShortcutId(last.chat)
      .setLocusId(LocusIdCompat(last.chat))
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setWhen(here.last().at)
      .setShowWhen(true)
      .setAutoCancel(true)
      .setOnlyAlertOnce(!rings)
      .setContentIntent(PendingIntent.getActivity(context, 0, Faces.open(context, withNumber(last)), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
    if (last.until != null) builder.setTimeoutAfter(maxOf(1, last.until - System.currentTimeMillis()))
    when (last.kind) {
      "message" -> builder.addAction(reply(context, last.chat)).addAction(read(context, last.chat))
      "mine" -> builder.addAction(reply(context, last.chat))
      // before Android 12 anybody could press them on a locked phone; and nobody says yes to what they can't see
      "approval" -> if (!hides && Build.VERSION.SDK_INT >= 31 && last.state in listOf(News.State.WAITING, News.State.NOT_SENT)) {
        builder.addAction(decide(context, last.id, "Don’t", false)).addAction(decide(context, last.id, "Yes", true))
      }
    }
    if (context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == 0 || Build.VERSION.SDK_INT < 33) android.notify(tag, 0, builder.build())
  }

  @SuppressLint("MissingPermission")
  private fun cancel(context: Context, tag: String) {
    val android = NotificationManagerCompat.from(context)
    // Since Android 15 one that was replied to stays when it's taken away, unless it was given anew after that.
    onAndroid(context).find { it.tag == tag }?.let {
      it.notification.flags = it.notification.flags or Notification.FLAG_ONLY_ALERT_ONCE
      android.notify(tag, 0, it.notification)
    }
    android.cancel(tag, 0)
  }

  private fun words(news: News): String = when (news.state) {
    News.State.NOT_SENT -> "Not sent: ${news.text}"
    News.State.TOO_LATE -> "Too late: ${news.text}"
    else -> news.text
  }

  /** `n`: Android opens the last one again when the app comes back from the recent ones (mobile/app/+native-intent.ts) */
  private fun withNumber(news: News) = Uri.parse(news.path).buildUpon().appendQueryParameter("n", news.id).build().toString()

  private fun answer(context: Context, what: String, to: String, flags: Int): PendingIntent {
    val intent = Intent(context, AnswerReceiver::class.java).setAction(what).setData(Uri.fromParts("igor", to, null)).addFlags(Intent.FLAG_RECEIVER_FOREGROUND)
    return PendingIntent.getBroadcast(context, 0, intent, flags or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  private fun reply(context: Context, chat: String) =
    NotificationCompat.Action.Builder(null, "Reply", answer(context, AnswerReceiver.REPLY, chat, if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0))
      .addRemoteInput(RemoteInput.Builder(AnswerReceiver.REPLY).setLabel("Reply").build())
      .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
      .setShowsUserInterface(false)
      .setAllowGeneratedReplies(true)
      .build()

  private fun read(context: Context, chat: String) =
    NotificationCompat.Action.Builder(null, "Mark as read", answer(context, AnswerReceiver.READ, chat, PendingIntent.FLAG_IMMUTABLE))
      .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ)
      .setShowsUserInterface(false)
      .build()

  private fun decide(context: Context, id: String, label: String, yes: Boolean) =
    NotificationCompat.Action.Builder(null, label, answer(context, if (yes) AnswerReceiver.YES else AnswerReceiver.NO, id, PendingIntent.FLAG_IMMUTABLE))
      .setAuthenticationRequired(true)
      .setShowsUserInterface(false)
      .build()
}

/** Reply, Mark as read, Yes and Don't: straight to igor, also while the app isn't running. */
class AnswerReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val to = intent.data?.schemeSpecificPart ?: return
    val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(REPLY)?.toString()?.trim()
    val pending = goAsync()
    thread {
      try {
        when (intent.action) {
          REPLY -> if (!text.isNullOrEmpty()) reply(context, Answer(UUID.randomUUID().toString(), to, text))
          READ -> read(context, to)
          else -> decide(context, to, intent.action == YES)
        }
      } finally {
        pending.finish()
      }
    }
  }

  private fun reply(context: Context, answer: Answer) {
    // first: Android may end the app at any time
    Notifications.keep(context, answer)
    Notifications.add(context, answer)
    // they see it there for a moment; and Android is done with the reply (Notifications.cancel)
    val moment = System.currentTimeMillis() + 1_200
    if (Igor.ask(context, "POST", "/api/threads/${answer.chat}/messages", JSONObject().put("id", answer.id).put("text", answer.text)) != null) {
      Thread.sleep(maxOf(0, moment - System.currentTimeMillis()))
      return Notifications.sent(context, answer)
    }
    Notifications.change(context, answer.id, News.State.NOT_SENT)
    Notifications.onUnsent?.invoke()
  }

  private fun read(context: Context, chat: String) {
    val at = Notifications.newest(context, chat) ?: return
    // what came meanwhile isn't read
    if (Igor.ask(context, "POST", "/api/threads/$chat/read", JSONObject().put("at", News.iso.format(at))) != null) Notifications.drop(context) { it.chat == chat && it.kind == "message" && it.at <= at }
  }

  private fun decide(context: Context, id: String, yes: Boolean) {
    Notifications.change(context, id, News.State.SENDING)
    val now = Igor.ask(context, "POST", "/api/approvals/$id", JSONObject().put("approved", yes))
    when (now?.optString("status")) {
      null -> Notifications.change(context, id, News.State.NOT_SENT)
      if (yes) "approved" else "denied" -> Notifications.drop(context) { it.id == id }
      else -> Notifications.change(context, id, News.State.TOO_LATE)
    }
  }

  companion object {
    const val REPLY = "reply"
    const val READ = "read"
    const val YES = "yes"
    const val NO = "no"
  }
}
