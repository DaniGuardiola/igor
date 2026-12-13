package boo.igor.phone

import android.content.Context
import android.webkit.CookieManager
import androidx.core.content.edit
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/**
 * The igor this phone is connected to, and what lets the phone in there: the cookies that the sign-in left in the web view.
 * They are kept nowhere else. JavaScript and the notifications both ask here.
 */
object Igor {
  private fun kept(context: Context) = context.getSharedPreferences("igor", Context.MODE_PRIVATE)

  /** null while Android is updating its web view */
  private val jar get() = runCatching { CookieManager.getInstance() }.getOrNull()

  /** https://igor.example.com, or null: not connected */
  fun address(context: Context): String? = kept(context).getString("address", null)

  /** the number igor knows this phone by */
  fun id(context: Context): String? = kept(context).getString("id", null)

  fun connect(context: Context, address: String, id: String?) {
    kept(context).edit(commit = true) {
      putString("address", address)
      putString("id", id)
    }
    // or an app that's killed right away forgets the sign-in
    jar?.flush()
  }

  fun disconnect(context: Context) {
    kept(context).edit(commit = true) { clear() }
    dropCookies(null)
  }

  /** What goes along with every request to this address, and to no other. */
  fun headers(context: Context, address: String): Map<String, String> = buildMap {
    jar?.getCookie(address)?.let { put("cookie", it) }
    if (address == address(context)) id(context)?.let { put("x-igor-phone", it) }
    // Cloudflare Access answers 401 to it, instead of leading to its page
    put("x-requested-with", "XMLHttpRequest")
  }

  /**
   * Asks igor, or tells it something, without the app. null: it didn't get there. Only igor's own answer counts: in front of it
   * may be a page to sign in on, or something else that says yes to everything.
   */
  fun ask(context: Context, method: String, path: String, body: JSONObject? = null): JSONObject? =
    fetch(context, path, "application/json") {
      requestMethod = method
      if (body != null) {
        doOutput = true
        setRequestProperty("content-type", "application/json")
        outputStream.use { it.write(body.toString().toByteArray()) }
      }
    }?.let { runCatching { JSONObject(String(it)) }.getOrNull() }

  fun picture(context: Context, path: String): ByteArray? = fetch(context, path, "image/")

  private fun fetch(context: Context, path: String, type: String, start: HttpURLConnection.() -> Unit = {}): ByteArray? {
    val address = address(context) ?: return null
    // anything else could lead to another site: igor.example.com@evil.com
    if (!path.startsWith("/")) return null
    val answer = FutureTask {
      val http = URL(address + path).openConnection() as HttpURLConnection
      try {
        http.instanceFollowRedirects = false
        http.connectTimeout = 4_000
        http.readTimeout = 5_000
        headers(context, address).forEach(http::setRequestProperty)
        http.start()
        if (http.responseCode in 200..299 && http.contentType.orEmpty().startsWith(type)) http.inputStream.use { it.readBytes() } else null
      } finally {
        http.disconnect()
      }
    }
    thread { answer.run() }
    // Android gives a notification's button ten seconds, and the timeouts above are for each address the name has
    return runCatching { answer.get(8, TimeUnit.SECONDS) }.getOrNull()
  }

  /** This address's cookies; without one, all there are. Android can only write over them, name by name. */
  fun dropCookies(address: String?) {
    val jar = jar ?: return
    if (address == null) jar.removeAllCookies(null)
    else jar.getCookie(address)?.split("; ")?.forEach { jar.setCookie(address, "${it.substringBefore('=')}=; Max-Age=0; Path=/; Secure") }
    jar.flush()
  }

  /** The first look at the cookies takes a tenth of a second: not while something waits for it. */
  fun warmUp() {
    jar?.getCookie("https://localhost")
  }
}
