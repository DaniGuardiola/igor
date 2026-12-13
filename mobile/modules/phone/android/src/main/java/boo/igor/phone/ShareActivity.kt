package boo.igor.phone

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.core.content.IntentCompat
import androidx.core.net.toUri

/** Where other apps share to. It shows nothing: what they share waits here for the app, which opens at /share. */
class ShareActivity : Activity() {
  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    shared = intent
    val app = Intent(Intent.ACTION_VIEW, "igor:///share?at=${System.currentTimeMillis()}".toUri())
      .setComponent(packageManager.getLaunchIntentForPackage(packageName)!!.component)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    // the files may only be read by whom they were handed to, so they are handed on
    val files = filesOf(intent)
    if (files.isNotEmpty()) {
      app.clipData = ClipData.newRawUri(null, files[0]).apply { files.drop(1).forEach { addItem(ClipData.Item(it)) } }
      app.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    try {
      startActivity(app)
    } catch (_: SecurityException) {
      // whoever shared them didn't say they may be read
      startActivity(app.apply { clipData = null })
    }
    finish()
  }

  companion object {
    var shared: Intent? = null

    fun filesOf(intent: Intent): List<Uri> {
      val all =
        if (intent.action == Intent.ACTION_SEND_MULTIPLE) IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
        else listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
      return all.filter { it.scheme == "content" }
    }
  }
}
