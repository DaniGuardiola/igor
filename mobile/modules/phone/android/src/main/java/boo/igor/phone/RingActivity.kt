package boo.igor.phone

import android.animation.ValueAnimator
import android.app.Activity
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.TextUtils
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowManager
import android.view.animation.LinearInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * The whole screen while an assistant calls, over the lock screen, too. It looks like a call, and like igor: in its colour and with its
 * mark. Picking up opens the app, and on a locked phone that takes unlocking it: who talks can tell the assistant to do things.
 */
class RingActivity : Activity() {
  private lateinit var ring: Ring
  private lateinit var about: TextView
  private var isAnswering = false
  private val later = Handler(Looper.getMainLooper())
  private val px by lazy { resources.displayMetrics.density }
  private fun dp(n: Number) = (n.toFloat() * px).toInt()

  /** the button at the side: as with any call, it's quiet then */
  private val screenOff = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = hush()
  }

  override fun onCreate(saved: Bundle?) {
    super.onCreate(saved)
    setShowWhenLocked(true)
    setTurnScreenOn(true)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    WindowCompat.setDecorFitsSystemWindows(window, false)
    ContextCompat.registerReceiver(this, screenOff, IntentFilter(Intent.ACTION_SCREEN_OFF), ContextCompat.RECEIVER_NOT_EXPORTED)
    Ringing.onOver = { id -> runOnUiThread { if (id == ring.id) finishAndRemoveTask() } }
    take(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    take(intent)
  }

  override fun onConfigurationChanged(now: Configuration) {
    super.onConfigurationChanged(now)
    draw()
  }

  override fun onDestroy() {
    super.onDestroy()
    later.removeCallbacksAndMessages(null)
    unregisterReceiver(screenOff)
    if (isFinishing) Ringing.onOver = null
  }

  private fun take(intent: Intent) {
    ring = Ring.from(JSONObject(intent.getStringExtra(RING)!!))
    title = "${ring.from} is calling"
    later.removeCallbacksAndMessages(null)
    isAnswering = Ringing.answering == ring.id
    draw()
    if (intent.action == ANSWER) return answer()
    // it can be over by the time that Android shows this
    if (!Ringing.isOn(this, ring)) finishAndRemoveTask()
  }

  // ── what they do ──────────────────────────────────────────────────────────

  private fun answer() {
    val context = applicationContext
    if (!isAnswering) {
      isAnswering = true
      Ringing.answering = ring.id
      Ringing.silence(context, ring.id)
      // so nothing else rings while they unlock it. The app tells igor the rest.
      thread { Ringing.say(context, ring.id, "answer") }
      later.postDelayed({ Ringing.over(context); finishAndRemoveTask() }, UNLOCK_MS)
    }
    val keyguard = getSystemService(KeyguardManager::class.java)
    if (!keyguard.isKeyguardLocked) return open()
    about.text = "Unlock the phone to talk"
    keyguard.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
      override fun onDismissSucceeded() = open()
    })
  }

  private fun open() {
    // `n`: as in Notifications.withNumber
    startActivity(Faces.open(this, "${ring.path}?answer=${ring.id}&n=ring-${ring.id}"))
    Ringing.over(applicationContext)
    finishAndRemoveTask()
  }

  private fun decline() {
    val context = applicationContext
    val id = ring.id
    thread { Ringing.decline(context, id) }
    finishAndRemoveTask()
  }

  private fun hush() = Ringing.hush(applicationContext, ring)

  override fun onKeyDown(key: Int, event: KeyEvent): Boolean {
    if (key != KeyEvent.KEYCODE_VOLUME_DOWN && key != KeyEvent.KEYCODE_VOLUME_UP) return super.onKeyDown(key, event)
    hush()
    return true
  }

  // ── how it looks ──────────────────────────────────────────────────────────

  private fun draw() {
    val tall = resources.configuration.screenHeightDp >= 560
    val face = if (tall) 132 else 88
    about = words(if (Notifications.hides(this)) "is calling" else ring.topic, 18f, 0xe6ffffff.toInt()).apply {
      maxLines = 3
      ellipsize = TextUtils.TruncateAt.END
    }
    val mark = LinearLayout(this).apply {
      gravity = Gravity.CENTER
      addView(ImageView(context).apply { setImageResource(R.drawable.igor_mark) }, dp(22), dp(22))
      addView(words("igor", 15f, 0xe6ffffff.toInt()).apply { setPadding(dp(6), 0, 0, 0) })
    }
    val who = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      clipChildren = false
      addView(Waves(context, dp(face)).apply {
        addView(ImageView(context).apply { setImageDrawable(Faces.round(context, ring.from, ring.avatar, ring.folder)) }, FrameLayout.LayoutParams(dp(face), dp(face), Gravity.CENTER))
      }, LinearLayout.LayoutParams(MATCH_PARENT, dp(if (tall) 260 else 120)))
      addView(words(ring.from, 34f, Color.WHITE).apply { typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL) })
      addView(about, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(8) })
    }
    val buttons = LinearLayout(this).apply {
      gravity = Gravity.CENTER
      addView(button("Decline", 0xffc0362c.toInt(), 135f, ::decline))
      addView(View(context), dp(88), 1)
      addView(button("Answer", 0xff2f8f57.toInt(), 0f, ::answer))
    }
    val page = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      clipChildren = false
      addView(mark, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
      addView(who, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
      addView(buttons, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    }
    val edge = dp(if (tall) 40 else 12)
    ViewCompat.setOnApplyWindowInsetsListener(page) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      view.setPadding(bars.left + dp(24), bars.top + edge, bars.right + dp(24), bars.bottom + edge)
      insets
    }
    setContentView(page)
    if (isAnswering) about.text = "Unlock the phone to talk"
  }

  private fun words(text: String, size: Float, color: Int) = TextView(this).apply {
    this.text = text
    textSize = size
    setTextColor(color)
    gravity = Gravity.CENTER
  }

  private fun button(label: String, color: Int, turned: Float, press: () -> Unit) = LinearLayout(this).apply {
    orientation = LinearLayout.VERTICAL
    gravity = Gravity.CENTER
    contentDescription = label
    isFocusable = true
    setOnClickListener { press() }
    val round = GradientDrawable().apply {
      shape = GradientDrawable.OVAL
      setColor(color)
    }
    addView(ImageView(context).apply {
      setImageResource(R.drawable.handset)
      background = RippleDrawable(ColorStateList.valueOf(0x40ffffff), round, ColorDrawable(Color.WHITE))
      scaleType = ImageView.ScaleType.FIT_CENTER
      setPadding(dp(22), dp(22), dp(22), dp(22))
      rotation = turned
      isDuplicateParentStateEnabled = true
    }, dp(76), dp(76))
    addView(words(label, 15f, Color.WHITE).apply {
      setPadding(0, dp(10), 0, 0)
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    })
  }

  /** Rings that go out from who calls. */
  private class Waves(context: Context, private val face: Int) : FrameLayout(context) {
    private var at = 0f
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeWidth = 2 * resources.displayMetrics.density
    }
    private val clock = ValueAnimator.ofFloat(0f, 1f).apply {
      duration = 3_000
      repeatCount = ValueAnimator.INFINITE
      interpolator = LinearInterpolator()
      addUpdateListener {
        at = it.animatedValue as Float
        invalidate()
      }
    }

    init {
      setWillNotDraw(false)
    }

    override fun onAttachedToWindow() {
      super.onAttachedToWindow()
      clock.start()
    }

    override fun onDetachedFromWindow() {
      super.onDetachedFromWindow()
      clock.cancel()
    }

    override fun onDraw(canvas: Canvas) {
      for (i in 0..2) {
        val far = (at + i / 3f) % 1f
        paint.color = Color.argb((150 * (1 - far)).toInt(), 255, 255, 255)
        canvas.drawCircle(width / 2f, height / 2f, face / 2f * (1 + far * 1.1f), paint)
      }
    }
  }

  companion object {
    const val ANSWER = "answer"
    private const val RING = "ring"
    /** as long as igor waits for it (ring.ts) */
    private const val UNLOCK_MS = 40_000L

    internal fun intent(context: Context, ring: Ring): Intent =
      Intent(context, RingActivity::class.java).putExtra(RING, ring.json()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION)
  }
}
