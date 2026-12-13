package boo.igor.phone

import android.content.Context
import android.webkit.CookieManager
import androidx.core.content.edit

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
