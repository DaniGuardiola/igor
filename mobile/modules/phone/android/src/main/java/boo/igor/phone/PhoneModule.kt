package boo.igor.phone

import android.app.UiModeManager
import android.os.Build
import android.webkit.WebStorage
import android.webkit.WebView
import androidx.core.app.NotificationManagerCompat
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import kotlin.concurrent.thread

class Connection : Record {
  @Field val address: String = ""
  @Field val id: String? = null
}

class PhoneModule : Module() {
  private val context get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  /** Also for what Android draws before the app is there. */
  private fun setTheme(name: String) {
    if (Build.VERSION.SDK_INT < 31) return
    val mode = mapOf("light" to UiModeManager.MODE_NIGHT_NO, "dark" to UiModeManager.MODE_NIGHT_YES)[name] ?: UiModeManager.MODE_NIGHT_AUTO
    context.getSystemService(UiModeManager::class.java).setApplicationNightMode(mode)
  }

  override fun definition() = ModuleDefinition {
    Name("Phone")
    Events("unsent")
    OnCreate {
      thread { Igor.warmUp() }
      Notifications.onUnsent = { sendEvent("unsent") }
    }
    OnDestroy {
      Notifications.onUnsent = null
      Notifications.looking = null
    }
    OnActivityEntersForeground {
      Notifications.isInFront = true
      Notifications.seen(context)
    }
    OnActivityEntersBackground { Notifications.isInFront = false }

    Function("igor") { Igor.address(context)?.let { mapOf("address" to it, "id" to Igor.id(context)) } }
    Function("connect") { to: Connection -> Igor.connect(context, to.address, to.id) }
    Function("headers") { address: String -> Igor.headers(context, address) }
    Function("dropCookies") { address: String? -> Igor.dropCookies(address) }
    AsyncFunction("disconnect") {
      Push.unregister(context)
      Notifications.forget(context)
      Faces.dropShortcuts(context)
      Igor.disconnect(context)
      setTheme("system")
      // what igor's own pages kept, and the pictures, files and answers that came along
      WebStorage.getInstance().deleteAllData()
      WebView(context).run {
        clearCache(true)
        destroy()
      }
      context.cacheDir.listFiles { file -> file.name != "WebView" }?.forEach { it.deleteRecursively() }
    }.runOnQueue(Queues.MAIN)

    Function("mayNotify") { NotificationManagerCompat.from(context).areNotificationsEnabled() }
    Function("hidesText") { Notifications.hides(context) }
    AsyncFunction("hideText") { on: Boolean -> Notifications.setHides(context, on) }
    AsyncFunction("register") { key: String -> Push.register(context, key) }
    Function("looking") { chat: String? ->
      Notifications.looking = chat
      Notifications.seen(context)
    }
    AsyncFunction("shortcuts") { all: List<Contact> -> Faces.setShortcuts(context, all) }
    Function("unsent") { chats: List<String> -> Notifications.takeUnsent(context, chats).map { mapOf("id" to it.id, "chat" to it.chat, "text" to it.text) } }

    Function("theme", ::setTheme)

    AsyncFunction("scan") { promise: Promise ->
      val activity = appContext.currentActivity ?: throw Exceptions.MissingActivity()
      val onlyQr = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).enableAutoZoom().build()
      GmsBarcodeScanning.getClient(activity, onlyQr).startScan()
        .addOnSuccessListener { promise.resolve(it.rawValue) }
        .addOnCanceledListener { promise.resolve(null) }
        .addOnFailureListener { promise.reject("ERR_SCAN", it.message, it) }
    }.runOnQueue(Queues.MAIN)
  }
}
