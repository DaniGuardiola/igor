package boo.igor.phone

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.view.View
import android.webkit.MimeTypeMap
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.core.net.toFile
import androidx.core.net.toUri
import androidx.core.view.ContentInfoCompat
import androidx.core.view.ViewCompat
import expo.modules.kotlin.activityresult.AppContextActivityResultContract
import expo.modules.kotlin.activityresult.AppContextActivityResultLauncher
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.io.File
import java.util.UUID
import kotlin.concurrent.thread
import kotlin.math.roundToInt

private const val MAX_BYTES = 25L * 1024 * 1024
/** a picture's longer side: more than that is of no use to anybody here */
private const val MAX_SIDE = 2560

/** `uri`: the app's own copy, null when it's too big for igor. */
class Kept(@Field val uri: String?, @Field val name: String, @Field val mime: String, @Field val size: Long) : Record

/** Files on their way into the app (camera, gallery, clipboard, keyboard, other apps) and out of it, into the phone's own folders. */
class FilesModule : Module() {
  private val context get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()
  private lateinit var camera: AppContextActivityResultLauncher<String, Boolean>
  private lateinit var gallery: AppContextActivityResultLauncher<String, List<String>>

  override fun definition() = ModuleDefinition {
    Name("Files")
    Events("pasted")

    RegisterActivityContracts {
      camera = registerForActivityResult(TakePhoto()) { _, _ -> }
      gallery = registerForActivityResult(PickPhotos()) { _, _ -> }
    }
    AsyncFunction("photo") Coroutine { ->
      val to = File(context.cacheDir, "photo.jpg").apply { delete() }
      val isTaken = camera.launch(FileProvider.getUriForFile(context, "${context.packageName}.FileSystemFileProvider", to).toString())
      if (!isTaken) to.delete()
      to.toUri().toString().takeIf { isTaken }
    }

    AsyncFunction("photos") Coroutine { ->
      // the picker has numbers for names
      gallery.launch("").map { mapOf("uri" to it, "name" to if (context.contentResolver.getType(it.toUri())?.startsWith("video/") == true) "Video" else "Photo") }
    }

    AsyncFunction("keep") { uri: String, name: String? -> keep(context, uri.toUri(), name) }

    Function("shared") {
      val intent = ShareActivity.shared ?: return@Function null
      ShareActivity.shared = null
      val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
      val uris = ShareActivity.filesOf(intent).map { it.toString() }
      if (text.isNullOrBlank() && uris.isEmpty()) null else mapOf("text" to text, "uris" to uris)
    }

    AsyncFunction("takePastes") { field: View ->
      ViewCompat.setOnReceiveContentListener(field, arrayOf("image/*", "video/*", "audio/*", "application/*")) { view, pasted ->
        val parts = pasted.partition { it.uri != null }
        val files: ContentInfoCompat? = parts.first
        // they may be read for as long as `files` is held
        if (files != null) thread {
          val kept = (0 until files.clip.itemCount).mapNotNull { i -> runCatching { keep(context, files.clip.getItemAt(i).uri) }.getOrNull() }
          sendEvent("pasted", mapOf("field" to view.id, "files" to kept))
        }
        parts.second
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("save") { uri: String, name: String, mime: String ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return@AsyncFunction false
      val (shelf, folder) = when (mime.substringBefore('/')) {
        "image" -> MediaStore.Images.Media.EXTERNAL_CONTENT_URI to Environment.DIRECTORY_PICTURES
        "video" -> MediaStore.Video.Media.EXTERNAL_CONTENT_URI to Environment.DIRECTORY_MOVIES
        else -> MediaStore.Downloads.EXTERNAL_CONTENT_URI to Environment.DIRECTORY_DOWNLOADS
      }
      val about = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, name)
        put(MediaStore.MediaColumns.MIME_TYPE, mime)
        put(MediaStore.MediaColumns.RELATIVE_PATH, "$folder/igor")
      }
      val to = context.contentResolver.insert(shelf, about) ?: return@AsyncFunction false
      context.contentResolver.openOutputStream(to)!!.use { out -> uri.toUri().toFile().inputStream().use { it.copyTo(out) } }
      true
    }
  }
}

/** The system's camera app. Android opens it only for an app that may use the camera, or doesn't ask to. */
private class TakePhoto : AppContextActivityResultContract<String, Boolean> {
  override fun createIntent(context: Context, input: String) =
    Intent(MediaStore.ACTION_IMAGE_CAPTURE)
      .putExtra(MediaStore.EXTRA_OUTPUT, input.toUri())
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)

  override fun parseResult(input: String, resultCode: Int, intent: Intent?) = resultCode == android.app.Activity.RESULT_OK
}

/** Android's own picker of photos and videos, in the order they are chosen. */
private class PickPhotos : AppContextActivityResultContract<String, List<String>> {
  private val many = ActivityResultContracts.PickMultipleVisualMedia()

  override fun createIntent(context: Context, input: String) =
    many.createIntent(context, PickVisualMediaRequest.Builder().setMediaType(ActivityResultContracts.PickVisualMedia.ImageAndVideo).setOrderedSelection(true).build())

  override fun parseResult(input: String, resultCode: Int, intent: Intent?) = many.parseResult(resultCode, intent).map { it.toString() }
}

/** Makes a copy that stays until igor has it. A picture from a camera is made smaller, and one that only phones can show a JPEG. */
private fun keep(context: Context, from: Uri, called: String? = null): Kept {
  val resolver = context.contentResolver
  val types = MimeTypeMap.getSingleton()
  var name = from.lastPathSegment ?: "file"
  var size = -1L
  if (from.scheme == "file") size = from.toFile().length()
  else resolver.query(from, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use {
    if (it.moveToFirst()) {
      it.getString(0)?.let { said -> name = said }
      if (!it.isNull(1)) size = it.getLong(1)
    }
  }
  name = (called ?: name).replace('/', '_')
  val mime = resolver.getType(from) ?: types.getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"
  if ('.' !in name) types.getExtensionFromMimeType(mime)?.let { name += ".$it" }

  val folder = File(context.filesDir, "kept/${UUID.randomUUID()}").apply { mkdirs() }
  smaller(context, from, mime)?.let { picture ->
    // only a JPEG has no see-through parts
    val (format, ending, type) = if (picture.hasAlpha()) Triple(Bitmap.CompressFormat.PNG, "png", "image/png") else Triple(Bitmap.CompressFormat.JPEG, "jpg", "image/jpeg")
    val file = File(folder, "${name.substringBeforeLast('.')}.$ending")
    file.outputStream().use { picture.compress(format, 88, it) }
    if (from.scheme == "file") from.toFile().delete()
    return Kept(file.toUri().toString(), file.name, type, file.length())
  }
  if (size > MAX_BYTES) return Kept(null, name, mime, size)
  val file = File(folder, name)
  // the app's own (a photo it took, a recording) isn't needed twice
  if (from.scheme != "file" || !from.toFile().renameTo(file)) (resolver.openInputStream(from) ?: error("There's nothing at $from")).use { input -> file.outputStream().use { input.copyTo(it) } }
  return Kept(file.toUri().toString().takeIf { file.length() <= MAX_BYTES }, name, mime, file.length())
}

/** Null when it can go as it is, or can't be read. */
private fun smaller(context: Context, from: Uri, mime: String): Bitmap? {
  if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P || !mime.startsWith("image/") || mime == "image/gif") return null
  return runCatching {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    context.contentResolver.openInputStream(from).use { BitmapFactory.decodeStream(it, null, bounds) }
    val by = MAX_SIDE / maxOf(bounds.outWidth, bounds.outHeight).toFloat()
    if (by >= 1 && !mime.startsWith("image/hei")) return null
    ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.contentResolver, from)) { decoder, info, _ ->
      decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
      if (by < 1) decoder.setTargetSize((info.size.width * by).roundToInt(), (info.size.height * by).roundToInt())
    }
  }.getOrNull()
}
