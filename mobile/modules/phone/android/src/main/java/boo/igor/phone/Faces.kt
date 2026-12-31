package boo.igor.phone

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import android.net.Uri
import androidx.core.app.Person
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.createBitmap
import androidx.core.graphics.drawable.IconCompat
import androidx.core.graphics.drawable.RoundedBitmapDrawableFactory
import com.caverock.androidsvg.SVG
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.io.File
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.sin

/** An assistant, as Android knows it: the one who writes, and a shortcut on the app's icon. */
class Contact : Record {
  @Field val chat: String = ""
  @Field val name: String = ""
  @Field val avatar: String? = null
  @Field val folder: String = ""
  @Field val path: String = ""
}

internal object Faces {
  /** Opens the app at one of its pages. */
  fun open(context: Context, path: String): Intent =
    Intent(Intent.ACTION_VIEW, Uri.parse("igor://$path")).setComponent(context.packageManager.getLaunchIntentForPackage(context.packageName)!!.component)

  fun person(context: Context, name: String, avatar: String?, folder: String): Person =
    Person.Builder().setName(name).setKey(name).setIcon(icon(context, name, avatar, folder)).build()

  /** All of them, the first ones in the menu of the app's icon. */
  fun setShortcuts(context: Context, all: List<Contact>) {
    val first = all.take(ShortcutManagerCompat.getMaxShortcutCountPerActivity(context))
    val gone = ShortcutManagerCompat.getShortcuts(context, ANY).map { it.id } - first.map { it.chat }.toSet()
    if (gone.isNotEmpty()) ShortcutManagerCompat.removeLongLivedShortcuts(context, gone)
    first.forEach { get(context, it.avatar) }
    ShortcutManagerCompat.setDynamicShortcuts(context, first.mapIndexed { rank, it -> shortcut(context, it.chat, it.path, person(context, it.name, it.avatar, it.folder), rank) })
  }

  /** Without one, Android doesn't take it for a conversation. */
  fun needShortcut(context: Context, news: News, person: Person) {
    if (ShortcutManagerCompat.getShortcuts(context, ANY).any { it.id == news.chat }) return
    ShortcutManagerCompat.pushDynamicShortcut(context, shortcut(context, news.chat, news.path.substringBefore('?'), person, 0))
  }

  fun dropShortcuts(context: Context) {
    ShortcutManagerCompat.removeLongLivedShortcuts(context, ShortcutManagerCompat.getShortcuts(context, ANY).map { it.id })
    ShortcutManagerCompat.removeAllDynamicShortcuts(context)
  }

  private const val ANY = ShortcutManagerCompat.FLAG_MATCH_DYNAMIC or ShortcutManagerCompat.FLAG_MATCH_CACHED or ShortcutManagerCompat.FLAG_MATCH_PINNED

  private fun shortcut(context: Context, chat: String, path: String, person: Person, rank: Int) =
    ShortcutInfoCompat.Builder(context, chat)
      .setShortLabel(person.name!!)
      .setIcon(person.icon)
      .setIntent(open(context, path))
      .setPerson(person)
      .setLongLived(true)
      .setCategories(setOf("android.shortcut.conversation"))
      .setRank(rank)
      .build()

  /** Round, as it's shown when they call. */
  fun round(context: Context, name: String, avatar: String?, folder: String): Drawable {
    val whole = face(context, name, avatar, folder, 198)
    val middle = Bitmap.createBitmap(whole, whole.width / 6, whole.height / 6, whole.width * 2 / 3, whole.height * 2 / 3)
    return RoundedBitmapDrawableFactory.create(context.resources, middle).apply { isCircular = true }
  }

  private fun icon(context: Context, name: String, avatar: String?, folder: String) = IconCompat.createWithAdaptiveBitmap(face(context, name, avatar, folder, 108))

  /** With a sixth of it around, for Android to cut off. */
  private fun face(context: Context, name: String, avatar: String?, folder: String, dp: Int): Bitmap {
    val size = (dp * context.resources.displayMetrics.density).toInt()
    val face = createBitmap(size, size)
    val canvas = Canvas(face)
    val picture = avatar?.let { picture(context, it, size) }
    if (picture == null) letter(canvas, name, folder, size)
    else {
      // Android cuts a circle out of the middle two thirds, and may show a bit of what's around it
      val smooth = Paint(Paint.FILTER_BITMAP_FLAG)
      val side = minOf(picture.width, picture.height)
      val middle = Rect((picture.width - side) / 2, (picture.height - side) / 2, (picture.width + side) / 2, (picture.height + side) / 2)
      canvas.drawColor(Color.WHITE)
      canvas.drawBitmap(picture, middle, RectF(0f, 0f, size.toFloat(), size.toFloat()), smooth)
      canvas.drawBitmap(picture, middle, RectF(size / 6f, size / 6f, size * 5 / 6f, size * 5 / 6f), smooth)
    }
    return face
  }

  private fun kept(context: Context, path: String) = File(context.cacheDir, "faces/${path.replace(Regex("[^A-Za-z0-9.-]"), "_")}")

  /** Gets an assistant's picture from igor, once. Another picture has another path. */
  fun get(context: Context, path: String?) {
    val kept = kept(context, path ?: return)
    if (kept.exists()) return
    val bytes = Igor.picture(context, path) ?: return
    kept.parentFile!!.mkdirs()
    kept.writeBytes(bytes)
  }

  /** As the app shows it, if it's here. */
  private fun picture(context: Context, path: String, size: Int): Bitmap? = runCatching {
    val kept = kept(context, path)
    if (!kept.exists()) return null
    if (!path.substringBefore('?').endsWith(".svg")) return BitmapFactory.decodeFile(kept.path)
    val svg = kept.inputStream().use(SVG::getFromInputStream)
    svg.setDocumentWidth("100%")
    svg.setDocumentHeight("100%")
    createBitmap(size, size).also { svg.renderToCanvas(Canvas(it)) }
  }.getOrNull()

  /** Without a picture: the first letters, in a colour that comes from the folder (hueOf in src/client/format.ts) */
  private fun letter(canvas: Canvas, name: String, folder: String, size: Int) {
    val hue = (folder.lowercase().replace(Regex("[^a-z0-9_]+"), "-").fold(2166136261u) { h, c -> (h xor c.code.toUInt()) * 16777619u } % 360u).toDouble()
    canvas.drawColor(oklch(0.9, 0.05, hue))
    val letters = name.trim().split(Regex("\\s+")).take(2).joinToString("") { it.take(1) }.uppercase()
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = oklch(0.42, 0.09, hue)
      textSize = size * 2 / 3f * 0.42f
      textAlign = Paint.Align.CENTER
      typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    }
    canvas.drawText(letters, size / 2f, size / 2f - (paint.ascent() + paint.descent()) / 2, paint)
  }

  private fun oklch(l: Double, c: Double, h: Double): Int {
    val a = c * cos(Math.toRadians(h))
    val b = c * sin(Math.toRadians(h))
    val long = (l + 0.3963377774 * a + 0.2158037573 * b).pow(3)
    val medium = (l - 0.1055613458 * a - 0.0638541728 * b).pow(3)
    val short = (l - 0.0894841775 * a - 1.291485548 * b).pow(3)
    val light = { x: Double -> (if (x <= 0.0031308) 12.92 * x else 1.055 * x.pow(1 / 2.4) - 0.055).coerceIn(0.0, 1.0).toFloat() }
    return Color.rgb(
      light(4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short),
      light(-1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short),
      light(-0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short),
    )
  }
}
