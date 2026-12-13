package boo.igor.phone

import android.webkit.WebStorage
import android.webkit.WebView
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

  override fun definition() = ModuleDefinition {
    Name("Phone")
    OnCreate { thread { Igor.warmUp() } }

    Function("igor") { Igor.address(context)?.let { mapOf("address" to it, "id" to Igor.id(context)) } }
    Function("connect") { to: Connection -> Igor.connect(context, to.address, to.id) }
    Function("headers") { address: String -> Igor.headers(context, address) }
    Function("dropCookies") { address: String? -> Igor.dropCookies(address) }
    AsyncFunction("disconnect") {
      Igor.disconnect(context)
      // what igor's own pages kept, and the pictures, files and answers that came along
      WebStorage.getInstance().deleteAllData()
      WebView(context).run {
        clearCache(true)
        destroy()
      }
      context.cacheDir.listFiles { file -> file.name != "WebView" }?.forEach { it.deleteRecursively() }
    }.runOnQueue(Queues.MAIN)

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
