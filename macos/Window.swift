// igor's window: the web app in a WKWebView, which gets here what a browser would give it (links to other
// sites, file pickers, downloads, dialogs, the microphone, windows of its own).
import AVFoundation
import AppKit
import WebKit

/// Tells the window which theme the person picked in the web app, so the next start, and the Mac's own menus and
/// dialogs, match it. In a world of its own: pages can't reach it.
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
    private var webView: PageView!
    /// igor's page, and the cover over it. The page for choosing an igor takes the place of both.
    private let stage = NSView()
    private var welcome: Welcome?
    private let world = WKContentWorld.world(name: "igor-app")
    let browser = Browser()
    private var shown: Connection? { didSet { patience?.invalidate() } }
    private var patience: Timer?
    private(set) var isCovered = true

    override init() {
        // what is typed stays as typed, like in a browser: curly quotes and long dashes break commands and arguments
        UserDefaults.standard.register(defaults: ["WebAutomaticQuoteSubstitutionEnabled": false, "WebAutomaticDashSubstitutionEnabled": false])
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 800), styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: true)
        super.init()

        browser.onArrival = { [weak self] in self?.arrived() }
        window.title = "igor"
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        // an empty one, for the place it gives the traffic lights: that of every app with a top bar
        window.toolbar = NSToolbar(identifier: "igor")
        window.toolbarStyle = .unified
        window.backgroundColor = .page
        window.isReleasedWhenClosed = false
        window.tabbingMode = .disallowed
        window.collectionBehavior = .fullScreenPrimary
        window.minSize = NSSize(width: 400, height: 520)
        window.contentView = NSView()
        fill(window.contentView!, with: stage)
        fill(stage, with: cover)
        makePage()
        window.center()
        window.setFrameAutosaveName("igor")
        setTheme(UserDefaults.standard.string(forKey: "theme") ?? "system")
        describeWindow()
        for name in [NSWindow.didBecomeMainNotification, NSWindow.didResignMainNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(describeWindow), name: name, object: window)
        }
    }

    private func fill(_ parent: NSView, with view: NSView, below: NSView? = nil) {
        view.frame = parent.bounds
        view.autoresizingMask = [.width, .height]
        parent.addSubview(view, positioned: below == nil ? .above : .below, relativeTo: below)
    }

    /// A new one for every igor, so nothing of the one before goes on in it or is behind its Back.
    private func makePage() {
        let config = WKWebViewConfiguration()
        config.preferences.isElementFullscreenEnabled = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        // without it the Tab key goes to text fields only
        config.preferences.tabFocusesLinks = true
        // the computer's screen starts by itself
        config.mediaTypesRequiringUserActionForPlayback = []
        listen("theme", config.userContentController) { [weak self] in self?.setTheme($1) }
        listen("topBar", config.userContentController) { [weak self] in self?.topBar($1, in: $0) }
        webView = PageView(frame: .zero, configuration: config)
        browser.dress(webView, isMain: true)
        webView.allowsBackForwardNavigationGestures = true
        webView.pageZoom = UserDefaults.standard.object(forKey: "zoom") as? Double ?? 1
        fill(stage, with: webView, below: cover)
    }

    private func listen(_ name: String, _ scripts: WKUserContentController, _ heard: @escaping (PageView, String) -> Void) {
        scripts.add(Listener(isOurs: { [browser] in browser.isIgor($0) || Welcome.isItsPage($0) }, heard), contentWorld: world, name: name)
    }

    // MARK: Choosing an igor

    var isChoosing: Bool { welcome != nil }

    func choose(_ heard: @escaping (Welcome.Ask, @escaping Welcome.Reply) -> Void) {
        if isChoosing { return }
        let scripts = WKUserContentController()
        listen("topBar", scripts) { [weak self] in self?.topBar($1, in: $0) }
        let welcome = Welcome(scripts, heard)
        browser.paint(welcome.view)
        welcome.view.pageZoom = webView.pageZoom
        // not hidden: it has to paint before anybody sees it
        welcome.view.alphaValue = 0
        fill(window.contentView!, with: welcome.view)
        welcome.onFailedLoad = { [weak self] in
            self?.stopChoosing()
            self?.cover.show(title: "igor can’t start", detail: "Some of its own files are missing. Download igor again.", log: "", buttons: [])
        }
        self.welcome = welcome
        describeWindow()
        welcome.load()
    }

    /// The page has asked for its state, so it is about to paint: show it then, and the first time not before the splash is over.
    /// It has the same mark in the same place, which moves when it gets the `answer`.
    func showChooser(first: Bool, _ answer: @escaping () -> Void) {
        guard let welcome else { return }
        if !first { answer() }
        DispatchQueue.main.asyncAfter(deadline: .now() + max(0.2, first ? cover.splashLeft : 0)) { [self] in
            guard self.welcome === welcome else { return }
            window.makeFirstResponder(welcome.view)
            NSAnimationContext.runAnimationGroup({ $0.duration = first ? 0 : 0.2; welcome.view.animator().alphaValue = 1 }) { [self] in
                // what is under it can't be seen, so it isn't there for the keyboard either
                if self.welcome === welcome { stage.isHidden = true }
                if first { answer() }
            }
        }
    }

    func stopChoosing() {
        guard let welcome else { return }
        self.welcome = nil
        makeRoom()
        stage.isHidden = false
        window.makeFirstResponder(webView)
        NSAnimationContext.runAnimationGroup({ $0.duration = 0.2; welcome.view.animator().alphaValue = 0 }) {
            welcome.view.configuration.userContentController.removeAllScriptMessageHandlers()
            welcome.view.removeFromSuperview()
        }
    }

    // MARK: The top bar (TitleBar.swift)

    /// from when it begins, which is when the traffic lights go away, to when they come back
    var isFullScreen = false { didSet { describeWindow() } }
    /// the height of the top bar, and where the traffic lights end, from the left
    private var bar: CGFloat = 0, lights: CGFloat = 0

    /// Now, and before anything is painted in the pages to come
    @objc private func describeWindow() {
        guard let first = window.standardWindowButton(.closeButton), let last = window.standardWindowButton(.zoomButton) else { return }
        // in full screen they are in a window of their own, and the bar stays as high as it was
        if !window.styleMask.contains(.fullScreen) {
            bar = (window.frame.height - first.convert(first.bounds, to: nil).midY) * 2
            lights = last.convert(last.bounds, to: nil).maxX
        }
        cover.zoom = webView.pageZoom
        describe(to: webView, at: browser.igor?.name, [topBarScript, themeScript])
        if let view = welcome?.view { describe(to: view, at: "welcome", [topBarScript]) }
        makeRoom()
    }

    /// `host`: of the pages this is for. A sign-in's get nothing from the app.
    private func describe(to view: PageView, at host: String?, _ more: [String]) {
        view.topBar = bar
        let window = igor.describe(topBar: bar, lights: isFullScreen ? 0 : lights, zoom: view.pageZoom, active: window.isMainWindow)
        let scripts = view.configuration.userContentController
        scripts.removeAllUserScripts()
        guard let host else { return }
        func only(_ script: String) -> String { "if (location.host === '\(host)') {\n\(script)\n}" }
        for source in [window] + more { scripts.addUserScript(WKUserScript(source: only(source), injectionTime: .atDocumentStart, forMainFrameOnly: true, in: world)) }
        view.evaluateJavaScript(only(window), in: nil, in: world)
    }

    /// A sign-in's page knows nothing of a window without a title bar. So it is below one, which says whose page it is.
    private func makeRoom() {
        let host = browser.signIn.isOpen ? webView.url?.host : nil, isSeen = host != nil && !isChoosing && !isCovered
        window.title = isSeen ? host! : "igor"
        window.titleVisibility = isSeen ? .visible : .hidden
        // when the computer's screen fills the display, the web view is in a window of WebKit's
        guard webView.superview === stage else { return }
        webView.frame = stage.bounds
        if host != nil, !isFullScreen { webView.frame.size.height -= bar }
    }

    private func arrived() {
        makeRoom()
        // a page of somebody else may never be done loading
        if browser.signIn.isOpen { DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [self] in if browser.signIn.isOpen { uncover() } } }
    }

    private func topBar(_ what: String, in page: PageView) {
        if isFullScreen { return }
        switch what {
        case "drag":
            guard let press = page.press, NSEvent.pressedMouseButtons & 1 == 1 else { return }
            window.performDrag(with: press)
            // the window keeps the button's release for itself, and the page would think it is still down
            if let release = NSEvent.mouseEvent(with: .leftMouseUp, location: press.locationInWindow, modifierFlags: [], timestamp: press.timestamp, windowNumber: press.windowNumber, context: nil, eventNumber: press.eventNumber, clickCount: 1, pressure: 0) { page.mouseUp(with: release) }
        case "doubleClick": doubleClickTitleBar(of: window)
        default: break
        }
    }

    /// Something from the menus that the page does itself (src/web/lib/desktop.ts), so nothing on it is lost.
    func tellPage(_ command: String, otherwise: @escaping () -> Void = {}) {
        webView.callAsyncJavaScript("return !dispatchEvent(new CustomEvent('igor:command', { detail: command, cancelable: true }))", arguments: ["command": command], in: nil, in: .page) {
            if case .success(let taken) = $0, taken as? Bool == true { return }
            otherwise()
        }
    }

    /// The window goes, and with it any sign that a call is on.
    func hangUp() {
        guard webView.microphoneCaptureState != .none else { return }
        tellPage("hang-up") { [webView] in webView.setMicrophoneCaptureState(.none) }
    }

    /// igor's web app. This Mac's is signed in: the key goes into the page's cookies, never into an address. Nothing happens
    /// when it is there already (`path`: go to that page in any case).
    func show(_ c: Connection, screen: URL?, path: String? = nil) {
        if browser.igor != Origin(c.address) {
            browser.igor = Origin(c.address)
            describeWindow()
        }
        browser.signIn.isPossible = !c.isHere
        browser.screen = Origin(screen)
        guard path != nil || shown != c else { return }
        guard let host = c.address.host, let url = URL(string: path ?? "/", relativeTo: c.address) else { return }
        shown = c
        watchLoad()
        // a dead address doesn't keep anybody waiting
        let load = { [webView] in _ = webView!.load(URLRequest(url: url, timeoutInterval: 20)) }
        let cookies = webView.configuration.websiteDataStore.httpCookieStore
        guard let key = c.key else {
            // another igor that has an address on this machine must not get the key of this Mac's
            let mine = Home.current.key
            return cookies.getAllCookies { all in
                let keys = all.filter { isKey($0, mine) }, group = DispatchGroup()
                for cookie in keys { group.enter(); cookies.delete(cookie) { group.leave() } }
                group.notify(queue: .main, execute: load)
            }
        }
        guard let cookie = HTTPCookie(properties: [
            .name: "igor_key", .value: key, .domain: host, .path: "/", .init("HttpOnly"): "TRUE",
            .sameSitePolicy: HTTPCookieStringPolicy.sameSiteStrict, .maximumAge: "31536000",
        ]) else { return }
        cookies.setCookie(cookie, completionHandler: load)
    }

    /// The rest of a page that has begun may never come, and nobody says so.
    private func watchLoad(_ before: Double = -1) {
        patience = Timer.scheduledTimer(withTimeInterval: 15, repeats: false) { [unowned self] _ in
            guard isCovered, webView.isLoading else { return }
            let now = webView.estimatedProgress
            if now != before { return watchLoad(now) }
            webView.stopLoading()
            browser.onFailedLoad()
        }
    }

    /// it may still be on its way, under the cover
    var hasPage: Bool { shown != nil }
    var showsPage: Bool { hasPage && !isCovered }
    func forgetPage() { shown = nil }

    /// Another igor is next
    func leavePage() {
        shown = nil
        browser.closeWindows()
        browser.leave()
        webView.stopLoading()
        webView.configuration.userContentController.removeAllScriptMessageHandlers()
        webView.removeFromSuperview()
        makePage()
        describeWindow()
    }

    /// The sign-in is over: igor's page leads to the next one, or only says who this is again and comes back. What was
    /// being written to an assistant is still there then. One that is under way isn't disturbed.
    func signInAgain() { if !browser.signIn.isOpen { webView.reload() } }

    func coverUp() {
        isCovered = true
        cover.alphaValue = 1
        cover.isHidden = false
        makeRoom()
    }

    func uncover() {
        guard isCovered, hasPage else { return }
        isCovered = false
        makeRoom()
        NSAnimationContext.runAnimationGroup({ $0.duration = 0.18; cover.animator().alphaValue = 0 }) { [self] in
            if !isCovered { cover.isHidden = true }
        }
    }

    private func setTheme(_ theme: String) {
        UserDefaults.standard.set(theme, forKey: "theme")
        window.appearance = ["light": NSAppearance(named: .aqua), "dark": NSAppearance(named: .darkAqua)][theme] ?? nil
    }

    // MARK: The View menu, for the window in front

    private var front: WKWebView { browser.front ?? welcome?.view ?? webView }
    @objc func reloadPage() { front.reload() }
    @objc func goBack() { front.goBack() }
    @objc func goForward() { front.goForward() }
    @objc func zoomIn() { zoom(front.pageZoom * 1.1) }
    @objc func zoomOut() { zoom(front.pageZoom / 1.1) }
    @objc func actualSize() { zoom(1) }
    private func zoom(_ value: Double) {
        front.pageZoom = min(max(value, 0.5), 3)
        guard browser.front == nil else { return }
        for view in [webView, welcome?.view] { view?.pageZoom = front.pageZoom }
        UserDefaults.standard.set(webView.pageZoom, forKey: "zoom")
        describeWindow()
    }
}

private final class Listener: NSObject, WKScriptMessageHandler {
    let isOurs: (URL?) -> Bool
    let heard: (PageView, String) -> Void
    init(isOurs: @escaping (URL?) -> Bool, _ heard: @escaping (PageView, String) -> Void) { (self.isOurs, self.heard) = (isOurs, heard) }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        if let page = message.webView as? PageView, isOurs(page.url), let text = message.body as? String { heard(page, text) }
    }
}

/// The browser's part, for igor's window and the ones it opens (the computer's screen, a PDF).
final class Browser: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, NSWindowDelegate {
    var igor: Origin?
    /// its computer's
    var screen: Origin?
    var signIn = SignIn()
    /// another page is in the window, and then it is complete
    var onArrival: () -> Void = {}
    var onLoad: () -> Void = {}
    var onFailedLoad: () -> Void = {}
    var onClose: () -> Void = {}
    /// the person wants to choose another igor
    var onChoose: () -> Void = {}
    private weak var main: WKWebView?
    private var others: [WKWebView: NSWindow] = [:]

    func dress(_ view: WKWebView, isMain: Bool = false) {
        if isMain { main = view }
        view.navigationDelegate = self
        view.uiDelegate = self
        view.customUserAgent = userAgent
        paint(view)
    }

    func paint(_ view: WKWebView) {
        // no white before the page paints
        view.setValue(false, forKey: "drawsBackground")
        view.underPageBackgroundColor = .page
        #if DEBUG
        if #available(macOS 13.3, *) { view.isInspectable = true }
        #endif
    }

    /// what is in the window isn't igor's any more
    func leave() { (igor, screen, signIn) = (nil, nil, SignIn()) }

    private func goal(_ action: WKNavigationAction, in view: WKWebView) -> Destination {
        guard let url = action.request.url else { return .nowhere }
        let opening: Opening = action.targetFrame?.isMainFrame == false ? .frame : view === main && action.targetFrame != nil ? .main : .window
        let goal = destination(of: url, in: opening, from: view.url, igor: igor, screen: screen, signingIn: signIn.includes(isClick: action.navigationType == .linkActivated))
        // back to a sign-in that is over
        if goal == .browser, action.navigationType == .backForward { return .nowhere }
        return goal == .chooser && !action.sourceFrame.isMainFrame ? .nowhere : goal
    }

    private func isIgor(_ origin: WKSecurityOrigin) -> Bool { igor != nil && Origin(origin.protocol, origin.host, origin.port) == igor }
    func isIgor(_ url: URL?) -> Bool { igor != nil && Origin(url) == igor }

    // MARK: Where links go

    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        switch goal(action, in: view) {
        case .here: decisionHandler(action.shouldPerformDownload ? .download : .allow)
        case .browser:
            if let url = action.request.url { NSWorkspace.shared.open(url) }
            decisionHandler(.cancel)
        case .chooser:
            decisionHandler(.cancel)
            onChoose()
        case .nowhere: decisionHandler(.cancel)
        }
    }

    func webView(_ view: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        // the way to an igor elsewhere is there, and igor isn't: that is somebody else's page about it
        if view === main, response.isForMainFrame, signIn.isPossible, isIgor(response.response.url), let code = (response.response as? HTTPURLResponse)?.statusCode, code >= 500 {
            decisionHandler(.cancel)
            return onFailedLoad()
        }
        let header = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        decisionHandler(response.canShowMIMEType && !header.lowercased().hasPrefix("attachment") ? .allow : .download)
    }

    /// target=_blank and window.open
    func webView(_ view: WKWebView, createWebViewWith config: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        switch goal(action, in: view) {
        case .browser: if let url = action.request.url { NSWorkspace.shared.open(url) }
        case .nowhere, .chooser: break
        case .here: return openWindow(config, beside: view.window, isScreen: screen != nil && Origin(action.request.url) == screen)
        }
        return nil
    }

    private func openWindow(_ config: WKWebViewConfiguration, beside parent: NSWindow?, isScreen: Bool) -> WKWebView {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 780), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        // not igor's page: none of what the two say to each other
        config.userContentController = WKUserContentController()
        let view = WKWebView(frame: .zero, configuration: config)
        dress(view)
        window.title = isScreen ? "Computer" : "igor"
        window.contentView = view
        // the computer's screen fills it: the title bar is the frame around that
        window.titlebarAppearsTransparent = true
        window.backgroundColor = isScreen ? .screenFrame : .page
        window.appearance = isScreen ? NSAppearance(named: .darkAqua) : parent?.appearance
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
    /// the one the person is in, when that isn't igor's own window
    var front: WKWebView? { others.first { $0.value.isKeyWindow }?.key }
    func closeWindows() { others.values.forEach { $0.close() } }

    // MARK: Loading

    func webView(_ view: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) { if view === main { signIn.started(isIgor: isIgor(view.url)) } }
    func webView(_ view: WKWebView, didCommit navigation: WKNavigation!) {
        guard view === main else { return }
        signIn.arrived(isIgor: isIgor(view.url))
        onArrival()
    }
    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) { if view === main { onLoad() } }
    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(view, error) }
    /// it broke off half way
    func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(view, error) }
    private func failed(_ view: WKWebView, _ error: Error) {
        guard view === main else { return }
        signIn.failed()
        // from a sign-in's page to another of its own: the one before is still there, and igor has no part in it
        if signIn.isOpen, !isIgor((error as NSError).userInfo[NSURLErrorFailingURLErrorKey] as? URL) { return }
        // cancelled: another page, the person's browser or a download took its place
        let code = (error as NSError).code
        if code != NSURLErrorCancelled, code != 102 { onFailedLoad() }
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
        tell("The file couldn’t be saved", error.localizedDescription, on: main?.window)
    }

    // MARK: What pages ask for

    func webView(_ view: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        show(panel, on: view.window) { completionHandler($0 == .OK ? panel.urls : nil) }
    }

    func webView(_ view: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        // voice notes and calls; macOS asks the person itself the first time. Never for what the computer shows.
        // When the person said no, the page gets to know and says what to do about it.
        let blocked = [.denied, .restricted].contains(AVCaptureDevice.authorizationStatus(for: .audio))
        decisionHandler(type == .microphone && isIgor(origin) && frame.isMainFrame && !blocked ? .grant : .deny)
    }

    private func dialog(_ message: String, _ frame: WKFrameInfo, cancel: Bool = true) -> NSAlert {
        let alert = NSAlert()
        let origin = frame.securityOrigin
        alert.messageText = isIgor(origin) ? "igor" : signIn.isOpen ? "\(origin.host) says" : "A page on the computer says"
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
        alert.informativeText = "What you changed here isn’t saved."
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
