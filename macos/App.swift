// The app: a window onto igor, and an icon in the menu bar. igor itself runs in the background, with or without
// this: closing the window or quitting the app changes nothing for the assistants; "Stop igor" does.
import AppKit

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, NSMenuDelegate {
    private let home = Home.current
    private lazy var igor = Igor(home: home)
    private lazy var main = makeWindow()
    private var hasWindow = false
    /// by somebody, not only to look for an update
    private var isOpen = false
    private var updates: Updates?

    private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    private let statusLine = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let browserMenuItem = NSMenuItem(title: "Open in browser", action: nil, keyEquivalent: "")
    private let copyMenuItem = NSMenuItem(title: "Copy web address", action: nil, keyEquivalent: "")
    private let loginMenuItem = NSMenuItem(title: "Start at login", action: nil, keyEquivalent: "")
    private let stopMenuItem = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let updateMenuItem = NSMenuItem(title: "", action: #selector(installUpdate), keyEquivalent: "")

    private let defaults = UserDefaults.standard

    // MARK: Opening

    func applicationDidFinishLaunching(_ note: Notification) {
        statusItem.isVisible = false
        NSApp.mainMenu = mainMenu()
        if CommandLine.arguments.contains("--look-for-update") { return lookForUpdate() }
        let place = place(bundle: Bundle.main.bundlePath, userHome: NSHomeDirectory())
        // before looking for another one: this may be a newer igor, to replace the one that is open
        if place != .fine, Mover.offer(home: home, place: place) { return }
        if let other = otherInstances().first { return handOver(to: other) }

        begin()
        // after an update nobody was watching, the window stays closed
        if !defaults.bool(forKey: Updates.reopenQuietly) { openWindow() }
        defaults.removeObject(forKey: Updates.reopenQuietly)
    }

    private func begin() {
        isOpen = true
        makeUpdates()
        makeStatusItem()
        igor.onChange = { [unowned self] in igorChanged() }
        igor.start(insist: false)
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(checkStatus), name: NSWorkspace.didWakeNotification, object: nil)
    }

    /// igor runs for weeks without anybody opening the app, so it opens it once a day (src/server/replaced.ts), for
    /// this only: nothing to see, and it ends when there is no update or the update is in place.
    private func lookForUpdate() {
        if otherInstances().isEmpty { makeUpdates() }
        if let updates { updates.look() } else { NSApp.terminate(nil) }
    }

    private func makeUpdates() {
        updates = updates ?? Updates(isBusy: { [igor] in igor.check($0) }, isWindowOpen: { [unowned self] in hasWindow && main.window.isVisible }, isAppOpen: { [unowned self] in isOpen })
    }

    /// igor is already open: show that one
    private func handOver(to other: NSRunningApplication) {
        guard let url = other.bundleURL else { return NSApp.terminate(nil) }
        NSWorkspace.shared.openApplication(at: url, configuration: .init()) { _, _ in DispatchQueue.main.async { NSApp.terminate(nil) } }
    }

    func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if !isOpen { begin() }
        openWindow()
        return false
    }

    // MARK: The window

    private func makeWindow() -> MainWindow {
        hasWindow = true
        let main = MainWindow()
        main.window.delegate = self
        main.browser.onClose = { [unowned self] in leaveDock() }
        main.browser.onFailedLoad = { [unowned self] in pageFailed() }
        return main
    }

    @objc func openWindow() {
        NSApp.setActivationPolicy(.regular)
        let isNew = !hasWindow
        main.window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        if isNew { igorChanged() }
    }

    func windowWillEnterFullScreen(_ note: Notification) { main.isFullScreen = true }
    func windowWillExitFullScreen(_ note: Notification) { main.isFullScreen = false }
    /// the empty toolbar would be a bar of its own there
    func window(_ window: NSWindow, willUseFullScreenPresentationOptions options: NSApplication.PresentationOptions) -> NSApplication.PresentationOptions {
        [.fullScreen, .autoHideMenuBar, .autoHideToolbar]
    }

    func windowWillClose(_ note: Notification) {
        DispatchQueue.main.async { [self] in
            leaveDock()
            if igor.state == .running, isFirstTime("saidItStaysHere") { say("igor is still up here. Your assistants keep working, even when you quit the app.") }
        }
    }

    /// With the last window closed, what's left of igor is the menu bar icon.
    private func leaveDock() {
        if !main.window.isVisible, !main.browser.hasWindows { NSApp.setActivationPolicy(.accessory) }
    }

    private func isFirstTime(_ key: String) -> Bool {
        defer { defaults.set(true, forKey: key) }
        return !defaults.bool(forKey: key)
    }

    /// A quiet word at the menu bar icon
    private func say(_ words: String, seconds: TimeInterval = 8) {
        guard let button = statusItem.button else { return }
        let text = NSTextField(wrappingLabelWithString: words)
        text.frame = NSRect(x: 14, y: 12, width: 230, height: 50)
        let content = NSViewController()
        content.view = NSView(frame: NSRect(x: 0, y: 0, width: 258, height: 70))
        content.view.addSubview(text)
        let popover = NSPopover()
        popover.contentViewController = content
        popover.behavior = .transient
        popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { popover.close() }
    }

    // MARK: What igor is doing

    private func igorChanged() {
        updateMenu()
        guard hasWindow else { return }
        switch igor.state {
        case .starting:
            // one that restarts leaves the page as it is, with whatever was being typed: it connects again by itself
            guard !main.hasPage else { return }
            main.coverUp()
            main.cover.wait("Starting igor…")
        case .running: showPage()
        case .stopping:
            main.forgetPage()
            main.coverUp()
            main.cover.wait("Stopping igor and turning its computer off…", after: 0)
        case .stopped:
            cover("igor is stopped", "Your assistants aren't working, and their computer is off.", "", [button("Start igor", #selector(startIgor))])
        case .failed(let detail, let log):
            cover("igor can't start", detail, log, [button("Try again", #selector(startIgor)), button("Show logs", #selector(showLogs))])
        }
    }

    private func showPage(_ path: String? = nil) {
        guard igor.state == .running, let connection = igor.connection else { return }
        main.show(connection, viewPort: igor.status?.viewUrl?.port, path: path)
    }

    /// It answered a moment ago, so it was just stopped: look what it does now, and try again.
    private func pageFailed() {
        main.forgetPage()
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [self] in igor.check { [self] _ in igorChanged() } }
    }

    private func cover(_ title: String, _ detail: String, _ log: String, _ buttons: [PillButton]) {
        main.cover.show(title: title, detail: detail, log: log, buttons: buttons)
        main.coverUp()
        main.forgetPage()
    }

    private func button(_ title: String, _ action: Selector) -> PillButton { PillButton(title, self, action) }

    @objc private func startIgor() { igor.start(insist: true) }

    @objc private func stopIgor() {
        let working = igor.status?.working == true
        let alert = NSAlert()
        alert.messageText = working ? "Stop igor while an assistant is working?" : "Stop igor?"
        alert.informativeText = (working ? "Stopping interrupts it. " : "") + "Your assistants and their computer stop, and reminders don't arrive, until you start igor again\(igor.status?.startsAtLogin == true ? " or log in the next time" : ""). Just quitting the app leaves them working."
        alert.addButton(withTitle: "Stop igor")
        alert.addButton(withTitle: "Cancel")
        show(alert, on: hasWindow ? main.window : nil) { [self] in
            guard $0 == .alertFirstButtonReturn else { return }
            igor.stop { [self] problem in if let problem { tell("igor didn't stop properly", problem, on: hasWindow ? main.window : nil) } }
        }
    }

    @objc private func checkStatus() { igor.check { [self] _ in updateMenu() } }

    private func statusText() -> String {
        switch igor.state {
        case .starting: return "igor is starting…"
        case .stopping: return "igor is stopping…"
        case .stopped: return "igor is stopped"
        case .failed: return "igor can't start"
        case .running: return igor.status?.working == true ? "An assistant is working" : "igor is running"
        }
    }

    // MARK: The menu bar icon

    private func makeStatusItem() {
        statusItem.button?.image = menuBarIcon
        let menu = NSMenu()
        menu.delegate = self
        menu.items = [
            statusLine, updateMenuItem, .separator(),
            NSMenuItem(title: "Open igor", action: #selector(openWindow), keyEquivalent: ""), browserMenuItem, copyMenuItem, .separator(),
            loginMenuItem, stopMenuItem, .separator(),
        ]
        if updates != nil || Updates.isSetUp { menu.addItem(withTitle: "Check for updates…", action: #selector(checkForUpdates), keyEquivalent: "") }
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
        let up = igor.state == .running
        statusLine.title = statusText()
        statusItem.button?.appearsDisabled = !up
        statusItem.button?.toolTip = statusText()
        // an item without an action is greyed out
        browserMenuItem.action = up ? #selector(openInBrowser) : nil
        copyMenuItem.action = up ? #selector(copyAddress) : nil
        loginMenuItem.action = igor.status?.startsAtLogin == nil ? nil : #selector(toggleLogin)
        loginMenuItem.state = igor.status?.startsAtLogin == true ? .on : .off
        let canStop = up || igor.state == .starting || igor.state == .stopping
        stopMenuItem.title = canStop ? "Stop igor…" : "Start igor"
        stopMenuItem.action = igor.state == .stopping ? nil : canStop ? #selector(stopIgor) : #selector(startIgor)
        updateMenuItem.isHidden = updates?.waiting == nil
        updateMenuItem.title = "Update to \(updates?.waiting ?? "") now"
    }

    @objc private func openInBrowser() {
        guard let connection = igor.connection else { return }
        igor.client.signInLink(connection) { if let url = $0 { NSWorkspace.shared.open(url) } }
    }

    /// the one that works everywhere, when there is one
    @objc private func copyAddress() {
        guard let url = igor.status?.publicUrl ?? igor.status?.address else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(url.absoluteString, forType: .string)
    }

    @objc private func toggleLogin() {
        igor.setStartsAtLogin(igor.status?.startsAtLogin != true) { [self] in
            if !$0 { tell("That couldn't be changed", "igor didn't answer. Try again in a moment.", on: hasWindow ? main.window : nil) }
            updateMenu()
        }
    }

    @objc private func checkForUpdates() { updates?.check() }
    @objc private func installUpdate() { updates?.installNow() }

    // MARK: Quitting

    /// Only the app. The first time it says so, and is gone a few seconds later.
    func applicationShouldTerminate(_ app: NSApplication) -> NSApplication.TerminateReply {
        // an update and a log out come with a reason of their own
        let loggingOut = NSAppleEventManager.shared().currentAppleEvent?.attributeDescriptor(forKeyword: kAEQuitReason) != nil
        guard igor.state == .running, statusItem.isVisible, updates?.isInstalling != true, !loggingOut, isFirstTime("saidItKeepsWorking") else { return .terminateNow }
        if hasWindow {
            main.window.orderOut(nil)
            main.browser.closeWindows()
        }
        NSApp.setActivationPolicy(.accessory)
        say("The app is closed. Your assistants keep working; to stop them, open igor again.", seconds: 6)
        // a timer: while AppKit waits for the answer, the main dispatch queue may not run
        RunLoop.main.add(Timer(timeInterval: 6, repeats: false) { _ in app.reply(toApplicationShouldTerminate: true) }, forMode: .common)
        return .terminateLater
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
            .separator(), item("Settings…", #selector(openSettings), ","), item("Use igor in the Terminal…", #selector(openCommandSettings)), .separator(),
            item("Hide igor", #selector(NSApplication.hide(_:)), "h"), item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            item("Show All", #selector(NSApplication.unhideAllApplications(_:))), .separator(), item("Quit igor", #selector(NSApplication.terminate(_:)), "q"),
        ]
        let window = menu("Window", [
            item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"), item("Zoom", #selector(NSWindow.performZoom(_:)))])
        let help = menu("Help", [item("igor Help", #selector(openHelp)), item("Show Logs in Finder", #selector(showLogs))])
        let bar = NSMenu()
        bar.items = [
            menu("igor", first),
            menu("File", [item("New Assistant", #selector(newAssistant), "n"), .separator(), item("Open in Browser", #selector(openInBrowser)), .separator(), item("Close Window", #selector(NSWindow.performClose(_:)), "w")]),
            menu("Edit", [
                item("Undo", Selector(("undo:")), "z"), item("Redo", Selector(("redo:")), "Z"), .separator(),
                item("Cut", #selector(NSText.cut(_:)), "x"), item("Copy", #selector(NSText.copy(_:)), "c"), item("Paste", #selector(NSText.paste(_:)), "v"),
                item("Paste and Match Style", #selector(NSTextView.pasteAsPlainText(_:)), "V", [.command, .option]), item("Delete", #selector(NSText.delete(_:))),
                item("Select All", #selector(NSText.selectAll(_:)), "a"),
            ]),
            menu("View", [
                item("Toggle Sidebar", #selector(toggleSidebar), "s", [.command, .control]), .separator(), item("Reload", #selector(reloadPage), "r"), .separator(),
                item("Actual Size", #selector(actualSize), "0"), item("Zoom In", #selector(zoomIn), "+"), item("Zoom Out", #selector(zoomOut), "-"), .separator(),
                item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
            ]),
            menu("Go", [
                item("Go To…", #selector(search), "k"), .separator(), item("Back", #selector(goBack), "["), item("Forward", #selector(goForward), "]"), .separator(),
                item("Connectors", #selector(openConnectors)), item("Computer", #selector(openComputer)),
            ]),
            window, help,
        ]
        NSApp.windowsMenu = window.submenu
        NSApp.helpMenu = help.submenu
        return bar
    }

    @objc private func reloadPage() { if igor.state == .running { main.reloadPage() } }
    @objc private func goBack() { main.goBack() }
    @objc private func goForward() { main.goForward() }
    @objc private func zoomIn() { main.zoomIn() }
    @objc private func zoomOut() { main.zoomOut() }
    @objc private func actualSize() { main.actualSize() }
    @objc private func openSettings() { openPage("/settings") }
    /// what it does, and the button for it
    @objc private func openCommandSettings() { openPage("/settings#machine") }
    @objc private func openConnectors() { openPage("/connectors") }
    @objc private func openComputer() { openPage("/computer") }
    @objc private func newAssistant() { openPage("/new") }
    private func openPage(_ path: String) {
        let hadPage = hasWindow && main.hasPage
        openWindow()
        if hadPage { main.tellPage(path) { [self] in showPage(path) } } else { showPage(path) }
    }
    @objc private func toggleSidebar() { main.tellPage("sidebar") }
    @objc private func search() { main.tellPage("search") }
    @objc private func openHelp() { NSWorkspace.shared.open(URL(string: "https://github.com/DaniGuardiola/igor#readme")!) }
    @objc private func showLogs() { NSWorkspace.shared.activateFileViewerSelecting([home.log]) }
}
