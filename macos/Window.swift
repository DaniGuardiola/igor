// igor's window: the web app in a WKWebView, which gets here what a browser would give it (links to other
// sites, file pickers, downloads, dialogs, the microphone, windows of its own).
import AVFoundation
import AppKit
import WebKit

/// Tells the window which theme the person picked in the web app, so the title bar, and the next
/// start, match it. In a world of its own: pages can't reach it.
private let themeScript = """
  const send = () => {
    let theme = 'system'
    try { theme = localStorage.getItem('igor.theme') || theme } catch {}
    webkit.messageHandlers.theme.postMessage(theme)
  }
  send()
  new MutationObserver(send).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  addEventListener('click', () => setTimeout(send))
  """

final class MainWindow: NSObject {
    let window: NSWindow
    let cover = CoverView()
    private let home: Home
    private let webView: WKWebView
    let browser: Browser
    private var loaded = false

    init(home: Home) {
        self.home = home
        let config = WKWebViewConfiguration()
        config.preferences.isElementFullscreenEnabled = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        // the computer's screen starts by itself
        config.mediaTypesRequiringUserActionForPlayback = []
        webView = WKWebView(frame: .zero, configuration: config)
        browser = Browser(home: home)
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 800), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: true)
        super.init()

        browser.dress(webView)
        browser.onLoad = { [weak self] in self?.uncover() }
        browser.onFailedLoad = { [weak self] in self?.reloadSoon() }
        webView.allowsBackForwardNavigationGestures = true
        webView.pageZoom = UserDefaults.standard.object(forKey: "zoom") as? Double ?? 1
        let world = WKContentWorld.world(name: "igor-app")
        config.userContentController.addUserScript(WKUserScript(source: themeScript, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: world))
        config.userContentController.add(Theme(port: { home.port }) { [weak self] in self?.setTheme($0) }, contentWorld: world, name: "theme")

        window.title = "igor"
        window.titlebarAppearsTransparent = true
        window.backgroundColor = .page
        window.isReleasedWhenClosed = false
        window.tabbingMode = .disallowed
        window.collectionBehavior = .fullScreenPrimary
        window.minSize = NSSize(width: 380, height: 480)
        let content = NSView()
        window.contentView = content
        for view in [webView, cover] {
            view.frame = content.bounds
            view.autoresizingMask = [.width, .height]
            content.addSubview(view)
        }
        window.center()
        window.setFrameAutosaveName("igor")
        setTheme(UserDefaults.standard.string(forKey: "theme") ?? "system")
    }

    /// The web app, signed in. The key goes into the page's cookies, never into an address.
    func load(path: String = "/", force: Bool = false) {
        guard force || !loaded else { return }
        guard let key = home.key, let url = URL(string: "http://localhost:\(home.port)\(path)"),
            let cookie = HTTPCookie(properties: [
                .name: "igor_key", .value: key, .domain: "localhost", .path: "/", .init("HttpOnly"): "TRUE",
                .sameSitePolicy: HTTPCookieStringPolicy.sameSiteStrict, .maximumAge: "31536000",
            ])
        else { return }
        loaded = true
        webView.configuration.websiteDataStore.httpCookieStore.setCookie(cookie) { [webView] in webView.load(URLRequest(url: url)) }
    }

    func forgetPage() { loaded = false }

    func coverUp() {
        cover.alphaValue = 1
        cover.isHidden = false
    }

    private func uncover() {
        guard !cover.isHidden, loaded else { return }
        NSAnimationContext.runAnimationGroup({ $0.duration = 0.18; cover.animator().alphaValue = 0 }) { [self] in
            if cover.alphaValue == 0 { cover.isHidden = true }
        }
    }

    /// It answered a moment ago, so it was just stopped: try again. The server's state says the rest.
    private func reloadSoon() {
        loaded = false
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.load() }
    }

    private func setTheme(_ theme: String) {
        UserDefaults.standard.set(theme, forKey: "theme")
        window.appearance = ["light": NSAppearance(named: .aqua), "dark": NSAppearance(named: .darkAqua)][theme] ?? nil
    }

    // MARK: The View menu

    @objc func reloadPage() { if webView.url == nil { load(force: true) } else { webView.reload() } }
    @objc func goBack() { webView.goBack() }
    @objc func goForward() { webView.goForward() }
    @objc func zoomIn() { zoom(webView.pageZoom * 1.1) }
    @objc func zoomOut() { zoom(webView.pageZoom / 1.1) }
    @objc func actualSize() { zoom(1) }
    private func zoom(_ value: Double) {
        webView.pageZoom = min(max(value, 0.5), 3)
        UserDefaults.standard.set(webView.pageZoom, forKey: "zoom")
    }
}

private final class Theme: NSObject, WKScriptMessageHandler {
    let port: () -> Int
    let changed: (String) -> Void
    init(port: @escaping () -> Int, _ changed: @escaping (String) -> Void) { (self.port, self.changed) = (port, changed) }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        // not from a window the page opened: the computer's screen has settings of its own
        if message.webView?.url?.port == port(), let theme = message.body as? String { changed(theme) }
    }
}

/// The browser's part, for igor's window and the ones it opens (the computer's screen, a PDF).
final class Browser: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, NSWindowDelegate {
    private let home: Home
    var onLoad: () -> Void = {}
    var onFailedLoad: () -> Void = {}
    var onClose: () -> Void = {}
    private weak var main: WKWebView?
    private var others: [WKWebView: NSWindow] = [:]

    init(home: Home) { self.home = home }

    func dress(_ view: WKWebView) {
        main = main ?? view
        view.navigationDelegate = self
        view.uiDelegate = self
        // no white before the page paints
        view.setValue(false, forKey: "drawsBackground")
        view.underPageBackgroundColor = .page
        #if DEBUG
        if #available(macOS 13.3, *) { view.isInspectable = true }
        #endif
    }

    private func goal(_ action: WKNavigationAction) -> Destination {
        guard let url = action.request.url else { return .nowhere }
        return destination(of: url, mainFrame: action.targetFrame?.isMainFrame ?? true, ownPorts: [home.port, home.viewPort])
    }

    private func isIgor(_ origin: WKSecurityOrigin) -> Bool {
        origin.protocol == "http" && origin.host == "localhost" && origin.port == home.port
    }

    // MARK: Where links go

    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        switch goal(action) {
        case .here: decisionHandler(action.shouldPerformDownload ? .download : .allow)
        case .browser:
            if let url = action.request.url { NSWorkspace.shared.open(url) }
            decisionHandler(.cancel)
        case .nowhere: decisionHandler(.cancel)
        }
    }

    func webView(_ view: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let header = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        decisionHandler(response.canShowMIMEType && !header.lowercased().hasPrefix("attachment") ? .allow : .download)
    }

    /// target=_blank and window.open
    func webView(_ view: WKWebView, createWebViewWith config: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        switch goal(action) {
        case .browser: if let url = action.request.url { NSWorkspace.shared.open(url) }
        case .nowhere: break
        case .here: return openWindow(config, beside: view.window)
        }
        return nil
    }

    private func openWindow(_ config: WKWebViewConfiguration, beside parent: NSWindow?) -> WKWebView {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 780), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        let view = WKWebView(frame: .zero, configuration: config)
        dress(view)
        window.title = "igor"
        window.contentView = view
        window.backgroundColor = .page
        window.appearance = parent?.appearance
        window.isReleasedWhenClosed = false
        window.tabbingMode = .disallowed
        window.collectionBehavior = .fullScreenPrimary
        window.delegate = self
        if let parent { window.setFrameTopLeftPoint(NSPoint(x: parent.frame.minX + 40, y: parent.frame.maxY - 40)) }
        others[view] = window
        window.makeKeyAndOrderFront(nil)
        return view
    }

    func webViewDidClose(_ view: WKWebView) { others[view]?.close() }

    func windowWillClose(_ note: Notification) {
        guard let view = others.first(where: { $0.value === note.object as? NSWindow })?.key else { return }
        others[view] = nil
        // the page may still be asking something of it
        DispatchQueue.main.async { view.stopLoading(); view.loadHTMLString("", baseURL: nil) }
        onClose()
    }

    var hasWindows: Bool { !others.isEmpty }
    func closeWindows() { others.values.forEach { $0.close() } }

    // MARK: Loading

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) { if view === main { onLoad() } }
    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        // cancelled: another page, the person's browser or a download took its place
        let code = (error as NSError).code
        if view === main, code != NSURLErrorCancelled, code != 102 { onFailedLoad() }
    }
    func webViewWebContentProcessDidTerminate(_ view: WKWebView) { view.reload() }

    // MARK: Downloads

    func webView(_ view: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ view: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
        // a window opened only for this has nothing to show
        if view.backForwardList.currentItem == nil { others[view]?.close() }
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        show(panel, on: main?.window) { result in
            guard result == .OK, let url = panel.url else { return completionHandler(nil) }
            // the panel already asked about replacing it; WebKit doesn't replace files
            try? FileManager.default.removeItem(at: url)
            completionHandler(url)
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if (error as NSError).code == NSURLErrorCancelled { return }
        tell("The file couldn't be saved", error.localizedDescription, on: main?.window)
    }

    // MARK: What pages ask for

    func webView(_ view: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        show(panel, on: view.window) { completionHandler($0 == .OK ? panel.urls : nil) }
    }

    func webView(_ view: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        // voice notes; macOS asks the person itself the first time. Never for what the computer shows.
        guard type == .microphone, isIgor(origin), frame.isMainFrame else { return decisionHandler(.deny) }
        if [.denied, .restricted].contains(AVCaptureDevice.authorizationStatus(for: .audio)) {
            decisionHandler(.deny)
            let alert = NSAlert()
            alert.messageText = "igor can't use the microphone"
            alert.informativeText = "Allow it in System Settings, under Privacy & Security, Microphone. Then record again."
            alert.addButton(withTitle: "Open System Settings")
            alert.addButton(withTitle: "Cancel")
            return show(alert, on: view.window) {
                if $0 == .alertFirstButtonReturn { NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone")!) }
            }
        }
        decisionHandler(.grant)
    }

    private func dialog(_ message: String, _ frame: WKFrameInfo, cancel: Bool = true) -> NSAlert {
        let alert = NSAlert()
        alert.messageText = isIgor(frame.securityOrigin) ? "igor" : "A page in igor's computer says"
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        if cancel { alert.addButton(withTitle: "Cancel") }
        return alert
    }

    func webView(_ view: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        show(dialog(message, frame, cancel: false), on: view.window) { _ in completionHandler() }
    }

    func webView(_ view: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        show(dialog(message, frame), on: view.window) { completionHandler($0 == .alertFirstButtonReturn) }
    }

    func webView(_ view: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let alert = dialog(prompt, frame)
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 260, height: 24))
        field.stringValue = defaultText ?? ""
        alert.accessoryView = field
        show(alert, on: view.window) { completionHandler($0 == .alertFirstButtonReturn ? field.stringValue : nil) }
    }

    /// Leaving a page with unsaved changes. WebKit asks only an app that has this method (it's what Safari's
    /// own question uses; there is no public one), and drops the changes without a word otherwise.
    @objc(_webView:runBeforeUnloadConfirmPanelWithMessage:initiatedByFrame:completionHandler:)
    func webView(_ view: WKWebView, runBeforeUnloadConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = "Leave this page?"
        alert.informativeText = "What you changed here isn't saved."
        alert.addButton(withTitle: "Stay")
        alert.addButton(withTitle: "Leave")
        show(alert, on: view.window) { completionHandler($0 == .alertSecondButtonReturn) }
    }
}

// MARK: Dialogs: on the window when it's there to see, else on their own

func show(_ alert: NSAlert, on window: NSWindow?, _ done: @escaping (NSApplication.ModalResponse) -> Void) {
    if let window, window.isVisible, window.attachedSheet == nil { return alert.beginSheetModal(for: window, completionHandler: done) }
    NSApp.activate(ignoringOtherApps: true)
    done(alert.runModal())
}

func show(_ panel: NSSavePanel, on window: NSWindow?, _ done: @escaping (NSApplication.ModalResponse) -> Void) {
    if let window, window.isVisible, window.attachedSheet == nil { return panel.beginSheetModal(for: window, completionHandler: done) }
    panel.begin(completionHandler: done)
}

func tell(_ title: String, _ text: String, on window: NSWindow?) {
    let alert = NSAlert()
    alert.messageText = title
    alert.informativeText = text
    show(alert, on: window) { _ in }
}
