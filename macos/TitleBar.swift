// The window has no title bar of its own: the web app goes to its top edge, with the traffic lights in the app's own
// top bar. This is what the page and the window tell each other for that. The page's side is in src/web/styles.css
// ("In the desktop app") and src/web/lib/desktop.ts; docs/architecture.md has the whole of it ("The window").
import AppKit
import WebKit

/// igor's page. A browser's extras that make no sense in an app are gone from it.
final class PageView: WKWebView {
    /// the last one, for a window drag that starts with it
    private(set) var press: NSEvent?
    /// how much of its top moves the window, in points
    var topBar: CGFloat = 0

    override func mouseDown(with event: NSEvent) {
        press = event
        super.mouseDown(with: event)
    }

    /// The top bar answers at once, like any app's, even when the click also brings the window to the front.
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool {
        if let event, let window, window.frame.height - event.locationInWindow.y < topBar { return true }
        return super.acceptsFirstMouse(for: event)
    }

    /// The menu of a right click: what is about the text, the picture or the web address under it. An app has no
    /// "Reload" there, nor other windows of itself; with nothing left, there's no menu.
    override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
        super.willOpenMenu(menu, with: event)
        let unwanted = ["Reload", "GoBack", "GoForward", "OpenLinkInNewWindow", "OpenImageInNewWindow", "OpenFrameInNewWindow", "OpenMediaInNewWindow", "CopyLinkWithHighlight"]
        menu.items.removeAll { item in unwanted.contains { item.identifier?.rawValue == "WKMenuItemIdentifier\($0)" } }
        // no line at the top, at the bottom or next to another
        menu.items = menu.items.enumerated().filter { i, item in
            !item.isSeparatorItem || (i > 0 && !menu.items[i - 1].isSeparatorItem && menu.items[i...].contains { !$0.isSeparatorItem })
        }.map(\.element)
    }
}

/// In the page, in a world of its own. The empty parts of its top move the window: that is whatever is in the first
/// `--top-bar` pixels and isn't something to press, so every screen has it, under a dialog, too.
let topBarScript = """
  (() => {
    const page = document.documentElement
    const controls = 'a, button, input, textarea, select, label, summary, iframe, [contenteditable], [role=button], [role=tab], [role=menuitem], [role=option], [role=switch], [role=radio]'
    const isFree = (e) => e.isTrusted && e.button === 0 && !e.ctrlKey && e.clientY < parseFloat(page.style.getPropertyValue('--top-bar')) && e.target instanceof Element && !e.target.closest(controls)
    const tell = (what) => webkit.messageHandlers.topBar.postMessage(what)
    let from = null, dragged = false
    addEventListener('mousedown', (e) => {
      from = isFree(e) ? e : null
      // a title bar doesn't take the cursor out of what is being written
      if (from) e.preventDefault()
    }, true)
    addEventListener('mousemove', (e) => {
      if (!from || Math.hypot(e.clientX - from.clientX, e.clientY - from.clientY) < 3) return
      from = null
      dragged = true
      tell('drag')
    }, true)
    // moving the window isn't a click on what was there (it would close a dialog)
    addEventListener('mouseup', () => { from = null; setTimeout(() => { dragged = false }) }, true)
    addEventListener('click', (e) => { if (dragged) { e.stopImmediatePropagation(); e.preventDefault() } }, true)
    addEventListener('dblclick', (e) => { if (isFree(e)) tell('doubleClick') }, true)
    // no menu for the app's own buttons and pages: it would be a browser's ("Open Link")
    addEventListener('contextmenu', (e) => {
      const at = e.target instanceof Element && e.target.closest(e.target.matches('img') ? 'nav, .top-bar' : 'a, button, nav, .top-bar')
      const link = at && at.closest('a')
      if (at && (!link || (link.origin === location.origin && !link.target))) e.preventDefault()
    })
  })()
  """

/// What the window is like, for the page: its attributes and variables in src/web/styles.css.
func describe(topBar: Double, lights: Double, zoom: Double, active: Bool) -> String {
    """
    {
      const page = document.documentElement
      page.dataset.desktop = 'mac'
      page.toggleAttribute('data-inactive', \(!active))
      page.style.setProperty('--top-bar', '\(topBar / zoom)px')
      page.style.setProperty('--lights', '\(lights / zoom)px')
    }
    """
}

/// What double-clicking a title bar does, from System Settings
func doubleClickTitleBar(of window: NSWindow) {
    // "Fill" has no public name; it is the one in the Window menu
    let fill = Selector(("_zoomFill:"))
    switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") {
    case "None": break
    case "Minimize": window.performMiniaturize(nil)
    case "Fill" where window.responds(to: fill): window.perform(fill, with: nil)
    default: window.performZoom(nil)
    }
}
