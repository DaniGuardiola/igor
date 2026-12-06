// The app around igor: its window, the menu bar icon, and what happens when it opens, closes and quits.
// Closing the window leaves igor working; quitting stops igor and its computer.
import AppKit

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, NSMenuDelegate {
    private let home = Home.current
    private lazy var server = Server(home: home, resources: Bundle.main.resourceURL!.appendingPathComponent("igor"))
    private lazy var loginItem = LoginItem(isTest: home.isTest)
    private lazy var main = makeWindow()
    private var hasWindow = false
    private var updates: Updates?
    private var lock: HomeLock?

    private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    private let statusLine = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let loginMenuItem = NSMenuItem(title: "Open at login", action: #selector(toggleLogin), keyEquivalent: "")
    private let updateMenuItem = NSMenuItem(title: "", action: #selector(installUpdate), keyEquivalent: "")
    private let browserMenuItem = NSMenuItem(title: "Open in browser", action: #selector(openInBrowser), keyEquivalent: "")

    private var saidElsewhere = false
    private var openAgain = false
    private var activity: NSObjectProtocol?
    private let defaults = UserDefaults.standard

    // MARK: Opening

    func applicationDidFinishLaunching(_ note: Notification) {
        statusItem.isVisible = false
        switch HomeLock.take(home) {
        case .taken(let pid): return handOver(to: pid)
        case .ours(let lock): self.lock = lock
        }
        NSApp.mainMenu = mainMenu()
        if shouldMove(bundle: Bundle.main.bundlePath, userHome: NSHomeDirectory()), Mover.offer(home: home, lock: lock) { return }

        // macOS would slow down an app without a window, and its server with it. The Mac may still sleep.
        activity = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "igor is working")
        makeStatusItem()
        updates = Updates(isBusy: { [server] in server.refresh($0) }, isWindowOpen: { [unowned self] in hasWindow && main.window.isVisible })
        server.onChange = { [unowned self] _ in serverChanged() }
        server.start()
        Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [unowned self] _ in checkStatus() }.tolerance = 5
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(checkStatus), name: NSWorkspace.didWakeNotification, object: nil)

        // at login, and after an update nobody was watching, igor starts without a window
        let quietly = defaults.bool(forKey: Updates.reopenQuietly) || openedAtLogin()
        defaults.removeObject(forKey: Updates.reopenQuietly)
        if !quietly { openWindow() }
    }

    private func openedAtLogin() -> Bool {
        let event = NSAppleEventManager.shared().currentAppleEvent
        return event?.eventID == kAEOpenApplication && event?.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue == keyAELaunchedAsLogInItem
    }

    /// igor is already open (another copy of the app, perhaps): show that one
    private func handOver(to pid: pid_t) {
        guard let url = NSRunningApplication(processIdentifier: pid)?.bundleURL else { return NSApp.terminate(nil) }
        NSWorkspace.shared.openApplication(at: url, configuration: .init()) { _, _ in DispatchQueue.main.async { NSApp.terminate(nil) } }
    }

    func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool {
        // opened again while it was quitting: it starts again once it has stopped
        if server.state == .stopping { openAgain = true } else { openWindow() }
        return false
    }

    // MARK: The window

    private func makeWindow() -> MainWindow {
        hasWindow = true
        let main = MainWindow(home: home)
        main.window.delegate = self
        main.browser.onClose = { [unowned self] in leaveDock() }
        return main
    }

    @objc func openWindow() {
        NSApp.setActivationPolicy(.regular)
        let isNew = !hasWindow
        main.window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        if isNew { serverChanged() }
    }

    func windowWillClose(_ note: Notification) {
        DispatchQueue.main.async { self.leaveDock() }
        guard server.state != .stopping, !defaults.bool(forKey: "saidItKeepsRunning") else { return }
        defaults.set(true, forKey: "saidItKeepsRunning")
        DispatchQueue.main.async { self.sayItKeepsRunning() }
    }

    /// With the last window closed, what's left of igor is the menu bar icon.
    private func leaveDock() {
        if !main.window.isVisible, !main.browser.hasWindows { NSApp.setActivationPolicy(.accessory) }
    }

    private func sayItKeepsRunning() {
        guard let button = statusItem.button else { return }
        let text = NSTextField(wrappingLabelWithString: "igor keeps working here. Open it again, or quit it, from this icon.")
        text.frame = NSRect(x: 14, y: 12, width: 220, height: 50)
        let content = NSViewController()
        content.view = NSView(frame: NSRect(x: 0, y: 0, width: 248, height: 70))
        content.view.addSubview(text)
        let popover = NSPopover()
        popover.contentViewController = content
        popover.behavior = .transient
        popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) { popover.close() }
    }

    // MARK: What the server is doing

    private func serverChanged() {
        updateMenu()
        guard hasWindow else { return }
        switch server.state {
        case .starting:
            main.coverUp()
            main.cover.wait("Starting igor…")
        case .running:
            main.load()
        case .restarting:
            // the page stays, with whatever was being typed, and connects again by itself
            break
        case .elsewhere:
            main.load()
            sayElsewhere()
        case .elsewhereGone:
            cover("igor stopped", "It was started outside this app, in Terminal or as a service, and doesn't answer any more.", "", [button("Start igor Here", #selector(startServer))])
        case .failed(let title, let detail, let log):
            cover(title, detail, log, [button("Try Again", #selector(startServer)), button("Show Logs", #selector(showLogs))])
        case .stopping:
            main.coverUp()
            main.cover.wait("Stopping igor and its computer…", after: 0)
        }
    }

    private func cover(_ title: String, _ detail: String, _ log: String, _ buttons: [NSButton]) {
        main.cover.show(title: title, detail: detail, log: log, buttons: buttons)
        main.coverUp()
        main.forgetPage()
    }

    private func button(_ title: String, _ action: Selector) -> NSButton { NSButton(title: title, target: self, action: action) }

    @objc private func startServer() { server.start() }

    private func sayElsewhere() {
        guard !saidElsewhere else { return }
        saidElsewhere = true
        tell("igor is already running", "It was started outside this app, in Terminal or as a service, so this window shows that one. To let the app run igor, stop the other one first.", on: main.window)
    }

    @objc private func checkStatus() {
        guard server.state == .running || server.state == .elsewhere else { return }
        server.refresh { [self] status in
            updateMenu()
            if status?.setUp == true { offerLogin() }
        }
    }

    private func statusText() -> String {
        switch server.state {
        case .starting, .restarting: return "igor is starting…"
        case .stopping: return "igor is stopping…"
        case .failed(let title, _, _): return title
        case .elsewhereGone: return "igor isn't running"
        case .running, .elsewhere:
            if server.status?.working == true { return "An assistant is working" }
            return server.state == .elsewhere ? "igor is running, outside this app" : "igor is running"
        }
    }

    // MARK: The menu bar icon

    private func makeStatusItem() {
        statusItem.button?.image = menuBarIcon
        let menu = NSMenu()
        menu.delegate = self
        menu.items = [
            statusLine, updateMenuItem, .separator(),
            NSMenuItem(title: "Open igor", action: #selector(openWindow), keyEquivalent: ""), browserMenuItem, .separator(),
            loginMenuItem,
        ]
        if updates != nil || Updates.isSetUp { menu.addItem(withTitle: "Check for updates…", action: #selector(checkForUpdates), keyEquivalent: "") }
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit igor", action: #selector(NSApplication.terminate), keyEquivalent: "")
        statusLine.isEnabled = false
        statusItem.menu = menu
        statusItem.isVisible = true
        updateMenu()
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        updateMenu()
        checkStatus()
    }

    private func updateMenu() {
        let up = server.state == .running || server.state == .elsewhere
        statusLine.title = statusText()
        statusItem.button?.appearsDisabled = !up
        statusItem.button?.toolTip = statusText()
        browserMenuItem.action = up ? #selector(openInBrowser) : nil
        loginMenuItem.state = loginItem.isOn ? .on : .off
        updateMenuItem.isHidden = updates?.waiting == nil
        updateMenuItem.title = "Update to \(updates?.waiting ?? "") now"
    }

    /// Like `pnpm open`: the address has the key in it, and the browser keeps it in a cookie.
    @objc private func openInBrowser() {
        guard let key = home.key, var url = URLComponents(string: "http://localhost:\(home.port)/") else { return }
        url.queryItems = [URLQueryItem(name: "key", value: key)]
        if let url = url.url { NSWorkspace.shared.open(url) }
    }

    @objc private func toggleLogin() {
        loginItem.set(!loginItem.isOn)
        defaults.set(true, forKey: "askedAboutLogin")
        updateMenu()
    }

    /// Once, when the first assistant is set up: from then on igor is worth having around.
    private func offerLogin() {
        guard server.state == .running, hasWindow, main.window.isVisible, main.window.attachedSheet == nil, !defaults.bool(forKey: "askedAboutLogin"), loginItem.canOffer else { return }
        defaults.set(true, forKey: "askedAboutLogin")
        let alert = NSAlert()
        alert.messageText = "Open igor when you log in?"
        alert.informativeText = "Reminders, and anything your assistants keep an eye on, only work while igor is open. You can change this in igor's menu bar icon."
        alert.addButton(withTitle: "Open at Login")
        alert.addButton(withTitle: "Not Now")
        show(alert, on: main.window) { [self] in
            if $0 == .alertFirstButtonReturn { loginItem.set(true) }
            updateMenu()
        }
    }

    @objc private func checkForUpdates() { updates?.check() }
    @objc private func installUpdate() { updates?.installNow() }

    // MARK: Quitting

    func applicationShouldTerminate(_ app: NSApplication) -> NSApplication.TerminateReply {
        // not the one that runs igor (it only handed over), or there is nothing of its own to stop
        guard lock != nil, activity != nil, server.state != .elsewhere, server.state != .elsewhereGone else { return .terminateNow }
        guard server.state != .stopping else { return .terminateLater }
        // the person asked; an update and a log out come with a reason of their own
        let loggingOut = NSAppleEventManager.shared().currentAppleEvent?.attributeDescriptor(forKeyword: kAEQuitReason) != nil
        if updates?.isInstalling != true, !loggingOut, !confirmQuit() { return .terminateCancel }
        if hasWindow {
            main.window.orderOut(nil)
            main.browser.closeWindows()
        }
        NSApp.setActivationPolicy(.accessory)
        server.stop { [self] in
            guard openAgain, updates?.isInstalling != true else { return app.reply(toApplicationShouldTerminate: true) }
            openAgain = false
            app.reply(toApplicationShouldTerminate: false)
            if hasWindow { main.forgetPage() }
            server.start()
            openWindow()
        }
        return .terminateLater
    }

    private func confirmQuit() -> Bool {
        let working = server.status?.working == true
        if !working, defaults.bool(forKey: "quitWithoutAsking") { return true }
        let alert = NSAlert()
        alert.messageText = working ? "Quit igor while an assistant is working?" : "Quit igor?"
        alert.informativeText = (working ? "Quitting interrupts it. " : "") + "igor and its computer stop, and reminders don't arrive until you open it again. To keep igor working, just close its window."
        alert.addButton(withTitle: "Quit igor")
        alert.addButton(withTitle: "Cancel")
        alert.showsSuppressionButton = !working
        NSApp.activate(ignoringOtherApps: true)
        let quit = alert.runModal() == .alertFirstButtonReturn
        if quit, alert.suppressionButton?.state == .on { defaults.set(true, forKey: "quitWithoutAsking") }
        return quit
    }

    // MARK: The app's menus

    private func mainMenu() -> NSMenu {
        func menu(_ title: String, _ items: [NSMenuItem]) -> NSMenuItem {
            let item = NSMenuItem()
            item.submenu = NSMenu(title: title)
            item.submenu!.items = items
            return item
        }
        func item(_ title: String, _ action: Selector?, _ key: String = "", _ flags: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
            item.keyEquivalentModifierMask = flags
            return item
        }
        var first = [item("About igor", #selector(NSApplication.orderFrontStandardAboutPanel(_:)))]
        if Updates.isSetUp { first.append(item("Check for Updates…", #selector(checkForUpdates))) }
        first += [
            .separator(), item("Settings…", #selector(openSettings), ","), .separator(),
            item("Hide igor", #selector(NSApplication.hide(_:)), "h"), item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            item("Show All", #selector(NSApplication.unhideAllApplications(_:))), .separator(), item("Quit igor", #selector(NSApplication.terminate(_:)), "q"),
        ]
        let window = menu("Window", [
            item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"), item("Zoom", #selector(NSWindow.performZoom(_:)))])
        let help = menu("Help", [item("igor Help", #selector(openHelp)), item("Show Logs in Finder", #selector(showLogs))])
        let bar = NSMenu()
        bar.items = [
            menu("igor", first),
            menu("File", [item("Open in Browser", #selector(openInBrowser)), .separator(), item("Close Window", #selector(NSWindow.performClose(_:)), "w")]),
            menu("Edit", [
                item("Undo", Selector(("undo:")), "z"), item("Redo", Selector(("redo:")), "Z"), .separator(),
                item("Cut", #selector(NSText.cut(_:)), "x"), item("Copy", #selector(NSText.copy(_:)), "c"), item("Paste", #selector(NSText.paste(_:)), "v"),
                item("Paste and Match Style", #selector(NSTextView.pasteAsPlainText(_:)), "V", [.command, .option]), item("Delete", #selector(NSText.delete(_:))),
                item("Select All", #selector(NSText.selectAll(_:)), "a"),
            ]),
            menu("View", [
                item("Reload", #selector(reloadPage), "r"), item("Back", #selector(goBack), "["), item("Forward", #selector(goForward), "]"), .separator(),
                item("Actual Size", #selector(actualSize), "0"), item("Zoom In", #selector(zoomIn), "+"), item("Zoom Out", #selector(zoomOut), "-"), .separator(),
                item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
            ]),
            window, help,
        ]
        NSApp.windowsMenu = window.submenu
        NSApp.helpMenu = help.submenu
        return bar
    }

    @objc private func reloadPage() { if server.state == .running || server.state == .elsewhere { main.reloadPage() } }
    @objc private func goBack() { main.goBack() }
    @objc private func goForward() { main.goForward() }
    @objc private func zoomIn() { main.zoomIn() }
    @objc private func zoomOut() { main.zoomOut() }
    @objc private func actualSize() { main.actualSize() }
    @objc private func openSettings() {
        openWindow()
        if server.state == .running || server.state == .elsewhere { main.load(path: "/settings", force: true) }
    }
    @objc private func openHelp() { NSWorkspace.shared.open(URL(string: "https://github.com/DaniGuardiola/igor#readme")!) }
    @objc private func showLogs() { NSWorkspace.shared.activateFileViewerSelecting([home.serverLog]) }
}
