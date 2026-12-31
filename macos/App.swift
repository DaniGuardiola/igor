// The app: a window onto igor, and an icon in the menu bar. igor itself runs in the background, with or without
// this: closing the window or quitting the app changes nothing for the assistants; "Stop igor" does.
import AppKit

struct Assistant: Decodable, Equatable { var name: String, slug: String }

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, NSMenuDelegate, NSMenuItemValidation {
    private let home = Home.current
    private lazy var client = Client(home: home)
    /// the one that was chosen; nil until somebody does
    private var igor: Igor?
    private lazy var main = makeWindow()
    private var hasWindow = false
    /// by somebody, not only to look for an update
    private var isOpen = false
    private var updates: Updates?
    private lazy var notices = Notices(onOpen: { [unowned self] in openPage($0) }, onDecline: { [unowned self] in igor?.decline($0) })
    private var unread = Unread()
    /// a page to show as soon as igor runs
    private var wanted: String?

    /// what is asked of an address somebody typed counts until they do something else
    private var attempt = 0

    private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    private let statusLine = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let browserMenuItem = NSMenuItem(title: "Open in Browser", action: nil, keyEquivalent: "")
    private let copyMenuItem = NSMenuItem(title: "Copy Web Address", action: nil, keyEquivalent: "")
    private let loginMenuItem = NSMenuItem(title: "Start at Login", action: nil, keyEquivalent: "")
    /// in the menu bar icon's menu and in the app's
    private let stopMenuItems = [NSMenuItem(title: "Stop igor…", action: nil, keyEquivalent: ""), NSMenuItem(title: "Stop igor…", action: nil, keyEquivalent: "")]
    private let commandMenuItem = NSMenuItem(title: "Use igor in the Terminal…", action: #selector(openCommandSettings), keyEquivalent: "")
    private let logsMenuItem = NSMenuItem(title: "Show Logs in Finder", action: #selector(showLogs), keyEquivalent: "")
    /// each before one of the stop items
    private let stopSeparators = [NSMenuItem.separator(), NSMenuItem.separator()]
    private let updateMenuItem = NSMenuItem(title: "", action: #selector(installUpdate), keyEquivalent: "")
    /// the assistants are at its end, after a line
    private let goMenu = NSMenu(title: "Go")
    private let goSeparator = NSMenuItem.separator()
    private var assistants: [Assistant] = []

    private let defaults = UserDefaults.standard
    private static let chosen = "igor"
    /// the page that lets the window in, with the code of a sign-in link
    private static let link = "/?code="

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
        // after an update nobody was watching, everything is as it was
        switch defaults.string(forKey: Updates.window) {
        case "closed" where igor != nil: break
        case "behind", "closed": openWindowBehind()
        default: openWindow()
        }
        defaults.removeObject(forKey: Updates.window)
    }

    private func begin() {
        isOpen = true
        makeUpdates()
        // now: macOS may have opened the app because somebody clicked a notification
        _ = notices
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(macWoke), name: NSWorkspace.didWakeNotification, object: nil)
        if let choice = Choice.made(saved: defaults.string(forKey: Self.chosen), hasIgor: home.hasIgor) { follow(choice) }
    }

    /// From now on the app is about this igor. Without one, there's only the window with the question.
    private func follow(_ choice: Choice) {
        igor?.leave()
        let igor = Igor(choice, home: home, client: client)
        self.igor = igor
        igor.onChange = { [unowned self] in igorChanged() }
        igor.onNews = { [unowned self] in take($0) }
        igor.onRing = { [unowned self] in ringChanged($0, $1) }
        if !statusItem.isVisible { makeStatusItem() }
        igor.start(insist: false)
        updateMenu()
    }

    /// igor runs for weeks without anybody opening the app, so it opens it once a day (src/server/replaced.ts), for
    /// this only: nothing to see, and it ends when there is no update or the update is in place.
    private func lookForUpdate() {
        if otherInstances().isEmpty { makeUpdates() }
        if let updates { updates.look() } else { NSApp.terminate(nil) }
    }

    private func makeUpdates() {
        updates = updates ?? Updates(isBusy: { [unowned self] in askThisMacs($0) }, isWindowOpen: { [unowned self] in hasWindow && main.window.isVisible }, isAppOpen: { [unowned self] in isOpen })
    }

    /// An update is this Mac's igor, too, whichever one the window shows.
    private func askThisMacs(_ done: @escaping (ServiceStatus?) -> Void) {
        guard let connection = Connection.onThisMac(home: home) else { return done(nil) }
        client.look(connection) { if case .igor(let status) = $0 { done(status) } else { done(nil) } }
    }

    /// igor is already open: show that one
    private func handOver(to other: NSRunningApplication) {
        guard let url = other.bundleURL else { return NSApp.terminate(nil) }
        NSWorkspace.shared.openApplication(at: url, configuration: .init()) { _, _ in DispatchQueue.main.async { NSApp.terminate(nil) } }
    }

    func applicationDidBecomeActive(_ note: Notification) { if isOpen { checkStatus() } }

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
        main.browser.onLoad = { [unowned self] in pageLoaded() }
        main.browser.onChoose = { [unowned self] in choose() }
        return main
    }

    @objc func openWindow() {
        staying()
        NSApp.setActivationPolicy(.regular)
        let isNew = !hasWindow
        main.window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        if isNew { windowOpened() }
    }

    private func openWindowBehind() {
        NSApp.setActivationPolicy(.regular)
        main.window.orderBack(nil)
        windowOpened()
    }

    private func windowOpened() {
        // only the question waits for it to be over
        main.cover.splash(draws: igor == nil)
        // on the screen before a web view gets going, which takes a moment
        CATransaction.flush()
        DispatchQueue.main.async { [self] in if igor == nil { choose() } else { igorChanged() } }
    }

    /// for a question: the window, if the person is there. From the menu bar icon they may be in another app, and
    /// the window behind it or on another desktop.
    private var windowInUse: NSWindow? { hasWindow && NSApp.isActive && main.window.isVisible && main.window.isOnActiveSpace ? main.window : nil }

    func windowWillEnterFullScreen(_ note: Notification) { main.isFullScreen = true }
    func windowWillExitFullScreen(_ note: Notification) { main.isFullScreen = false }
    /// the empty toolbar would be a bar of its own there
    func window(_ window: NSWindow, willUseFullScreenPresentationOptions options: NSApplication.PresentationOptions) -> NSApplication.PresentationOptions {
        [.fullScreen, .autoHideMenuBar, .autoHideToolbar]
    }

    func windowWillClose(_ note: Notification) {
        main.hangUp()
        DispatchQueue.main.async { [self] in
            // nothing is set up, and there would be no sign of the app left
            guard let igor else { return NSApp.terminate(nil) }
            stopChoosing()
            leaveDock()
            if igor.state == .running, isFirstTime("saidItStaysHere") {
                say("igor is still up here. " + (igor.isHere ? "Your assistants keep working, even when you quit the app." : "It tells you when an assistant needs you."))
            }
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
    private var said: NSPopover?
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
        said = popover
        popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { popover.close() }
    }

    // MARK: Choosing an igor

    @objc private func chooseAnother() {
        openWindow()
        choose()
    }

    private func choose() { main.choose { [unowned self] in heard($0, $1) } }

    private func stopChoosing() {
        attempt += 1
        if hasWindow { main.stopChoosing() }
    }

    /// What the page for it asks (src/web/welcome/shell.ts)
    private func heard(_ ask: Welcome.Ask, _ reply: @escaping Welcome.Reply) {
        // it has its answer, and is fading away
        guard main.isChoosing else { return reply(.success(true)) }
        attempt += 1
        switch ask {
        case .state:
            var current: Any = NSNull()
            if let igor { current = igor.isHere ? ["kind": "here"] : ["kind": "elsewhere", "address": igor.choice.saved] }
            let state: [String: Any] = ["current": current, "hereExists": home.hasIgor]
            main.showChooser(first: igor == nil) { reply(.success(state)) }
        case .here:
            reply(.success(true))
            // a new one would say welcome, too
            take(.here, path: home.hasIgor ? nil : "/new")
        case .elsewhere(let typed):
            do { try connect(Address(typed: typed), reply) } catch { reply(.failure(error as? Complaint ?? Complaint(text: error.localizedDescription))) }
        case .back:
            reply(.success(true))
            if igor != nil { stopChoosing() }
        }
    }

    /// `hops`: how often it may say that igor is at another address
    private func connect(_ address: Address, hops: Int = 3, _ reply: @escaping Welcome.Reply) {
        // an address of this Mac's own. With a link, somebody means another one, and SSH couldn't lead there
        if Connection.onThisMac(home: home)?.isAt(address.url) == true {
            if address.code != nil { return reply(.failure(Complaint(text: "This Mac’s own igor is at \(address.name), so SSH can’t lead to another one there. Stop this one first, or let SSH use another port."))) }
            reply(.success(true))
            return take(.here)
        }
        let mine = attempt
        client.look(.elsewhere(address.url)) { [self] answer in
            guard mine == attempt else { return reply(.failure(Complaint(text: ""))) }
            if case .moved(let url) = answer, hops > 0 {
                var there = address
                there.url = url
                // a link is for the place it names
                if url.host != address.url.host { there.code = nil }
                return connect(there, hops: hops - 1, reply)
            }
            if let complaint = answer.complaint(at: address) { return reply(.failure(complaint)) }
            reply(.success(true))
            take(.elsewhere(address.url), path: address.code.map { Self.link + $0 })
        }
    }

    /// Somebody chose. This Mac's igor, if it isn't that one, goes on as it was.
    private func take(_ choice: Choice, path: String? = nil) {
        defaults.set(choice.saved, forKey: Self.chosen)
        unread = Unread()
        notices.withdrawAll()
        list([])
        wanted = path
        main.leavePage()
        follow(choice)
        igorChanged()
        stopChoosing()
    }

    // MARK: What igor is doing

    private func igorChanged() {
        updateMenu()
        guard hasWindow, let igor else { return }
        switch igor.state {
        case .starting:
            // one that restarts leaves the page as it is, with whatever was being typed: it connects again by itself
            if !main.showsPage { coverAndWait() }
        case .running: showWanted()
        case .signedOut: if main.hasPage, wanted == nil { main.signInAgain() } else { showWanted() }
        case .refusing:
            // the link's turn, under the cover until it is clear whether it still works (pageLoaded)
            if wanted?.hasPrefix(Self.link) == true { return showWanted() }
            if let address = igor.connection?.address, !takesLinks(address) {
                // igor says so as well while it can't reach Cloudflare to check who this is
                if main.showsPage { return }
                return cover("igor at \(name) lets nobody in yet", "Finish Web access in its Settings.", "", [button("Try again", #selector(startIgor)), button("Connect to another igor…", #selector(chooseAnother))])
            }
            cover("igor at \(name) doesn’t know this window", "Run “igor open” over SSH on the Mac igor runs on, then enter the link it prints. It works once, within a minute.", "", [button("Enter the link…", #selector(chooseAnother))])
        case .unreachable:
            if main.showsPage { return }
            cover("Can’t reach igor at \(name)", igor.connection.flatMap { sshHelp($0.address) } ?? "The Mac it runs on may be asleep or offline.", "", [button("Try again", #selector(startIgor)), button("Connect to another igor…", #selector(chooseAnother))])
        case .stopping:
            main.forgetPage()
            main.coverUp()
            main.cover.wait("Stopping igor and turning the assistants’ computer off…", after: 0)
        case .stopped:
            cover("igor is stopped", "Your assistants aren’t working, and their computer is off.", "", [button("Start igor", #selector(startIgor))])
        case .failed(let detail, let log):
            cover("igor can’t start", detail, log, [button("Try again", #selector(startIgor)), button("Show logs", #selector(showLogs))])
        }
    }

    /// where an igor elsewhere is
    private var name: String { igor?.connection?.name ?? "" }
    /// it can show its page, or one that leads there
    private var isThere: Bool { igor.map { [.running, .signedOut, .refusing].contains($0.state) } ?? false }

    private func showWanted() {
        showPage(wanted)
        wanted = nil
    }

    private func showPage(_ path: String? = nil) {
        guard isThere, let igor, let connection = igor.connection else { return }
        // what the cover says is over
        if main.isCovered, !main.cover.isWaiting { coverAndWait() }
        main.show(connection, screen: igor.status?.viewUrl, path: path)
    }

    private func pageLoaded() {
        if igor?.state != .refusing { main.uncover() }
        guard let igor, igor.state == .refusing || igor.state == .signedOut && !main.browser.signIn.isOpen else { return }
        // after a link or a sign-in: it is igor's page, or only igor saying no
        igor.check { [self] in
            guard igor.state == .refusing else { return main.uncover() }
            main.forgetPage()
            igorChanged()
        }
    }

    /// It answered a moment ago. This Mac's was just stopped: look what it does now, and try again.
    private func pageFailed() {
        main.forgetPage()
        guard let igor else { return }
        if igor.isHere { return DispatchQueue.main.asyncAfter(deadline: .now() + 1) { igor.check { [self] in igorChanged() } } }
        if igor.state == .unreachable { igorChanged() } else { igor.pageFailed() }
    }

    private func coverAndWait() {
        main.coverUp()
        main.cover.wait(igor?.isHere == true ? "Starting igor…" : "Connecting to igor at \(name)…")
    }

    private func cover(_ title: String, _ detail: String, _ log: String, _ buttons: [PillButton]) {
        main.cover.show(title: title, detail: detail, log: log, buttons: buttons)
        main.coverUp()
        main.forgetPage()
    }

    private func button(_ title: String, _ action: Selector) -> PillButton { PillButton(title, self, action) }

    @objc private func startIgor() {
        // one that is on its way isn't what somebody waits for who tries again
        if hasWindow, !main.showsPage { main.forgetPage() }
        igor?.start(insist: true)
    }

    @objc private func stopIgor() {
        guard let igor else { return }
        let working = igor.status?.working == true
        let alert = NSAlert()
        alert.messageText = working ? "Stop igor while an assistant is working?" : "Stop igor?"
        alert.informativeText = (working ? "Stopping interrupts it. " : "") + "Your assistants and their computer stop, and reminders don’t arrive, until you start igor again\(igor.status?.startsAtLogin == true ? " or log in the next time" : ""). Just quitting the app leaves them working."
        alert.addButton(withTitle: "Stop igor")
        alert.addButton(withTitle: "Cancel")
        show(alert, on: windowInUse) { [self] in
            guard $0 == .alertFirstButtonReturn else { return }
            igor.stop { [self] problem in if let problem { tell("igor didn’t stop properly", problem, on: windowInUse) } }
        }
    }

    @objc private func checkStatus() { igor?.check { [self] in updateMenu() } }
    @objc private func macWoke() { igor?.macWoke() }

    private func statusText() -> String {
        guard let igor else { return "" }
        switch igor.state {
        case .starting: return igor.isHere ? "igor is starting…" : "Connecting to igor…"
        case .signedOut: return "Signed out"
        case .refusing: return "igor doesn’t let this app in"
        case .unreachable: return "Can’t reach igor at \(name)"
        case .stopping: return "igor is stopping…"
        case .stopped: return "igor is stopped"
        case .failed: return "igor can’t start"
        case .running:
            if let news = unread.first { return news.kind == .approval ? news.headline : "\(news.from) wrote to you" }
            return igor.status?.working == true ? "An assistant is working" : "igor is running"
        }
    }

    private func take(_ news: [News]) {
        let (tell, over) = unread.take(news, isLooking: windowInUse != nil)
        notices.show(tell)
        notices.withdraw(over)
        updateMenu()
        if let igor, let connection = igor.connection { client.assistants(connection) { [self] in if let now = $0, igor === self.igor { list(now) } } }
    }

    private func ringChanged(_ before: Ring?, _ now: Ring?) {
        for act in ringActs(before: before, now: now, isLooking: windowInUse != nil) {
            switch act {
            case .tell(let ring): notices.show(ring)
            case .withdraw(let id): notices.withdraw([id])
            // whatever page it shows, the call is over that
            case .comeForward:
                stopChoosing()
                openWindow()
            }
        }
    }

    /// In the Go menu, in their order: ⌘1 is the first one.
    private func list(_ now: [Assistant]) {
        if now == assistants { return }
        for item in goMenu.items where item.action == #selector(openAssistant) { goMenu.removeItem(item) }
        for (i, assistant) in now.enumerated() {
            let item = NSMenuItem(title: assistant.name, action: #selector(openAssistant), keyEquivalent: i < 9 ? "\(i + 1)" : "")
            item.representedObject = "/a/" + assistant.slug
            goMenu.addItem(item)
        }
        assistants = now
        goSeparator.isHidden = now.isEmpty
    }

    @objc private func openAssistant(_ item: NSMenuItem) { if let path = item.representedObject as? String { openPage(path) } }

    @objc private func openNews() { if let news = unread.first { openPage(news.path) } }

    // MARK: The menu bar icon

    private func makeStatusItem() {
        let menu = NSMenu()
        menu.delegate = self
        menu.items = [
            statusLine, updateMenuItem, .separator(),
            NSMenuItem(title: "Open igor", action: #selector(openWindow), keyEquivalent: ""), browserMenuItem, copyMenuItem, stopSeparators[0],
            loginMenuItem, stopMenuItems[0], .separator(),
        ]
        if updates != nil || Updates.isSetUp { menu.addItem(withTitle: "Check for Updates…", action: #selector(checkForUpdates), keyEquivalent: "") }
        menu.addItem(withTitle: "Quit igor", action: #selector(NSApplication.terminate), keyEquivalent: "")
        statusItem.menu = menu
        statusItem.isVisible = true
        updateMenu()
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        updateMenu()
        checkStatus()
    }

    private func updateMenu() {
        guard let igor else { return }
        let up = igor.state == .running
        let news = up && unread.first != nil
        statusLine.title = statusText()
        statusLine.action = news ? #selector(openNews) : nil
        statusItem.button?.image = menuBarIcon(news: news)
        statusItem.button?.appearsDisabled = !up
        statusItem.button?.toolTip = statusText()
        // an item without an action is greyed out
        browserMenuItem.action = up || !igor.isHere ? #selector(openInBrowser) : nil
        copyMenuItem.action = up || !igor.isHere ? #selector(copyAddress) : nil
        // what manages an igor is for this Mac's
        for item in [loginMenuItem, commandMenuItem, logsMenuItem] + stopMenuItems + stopSeparators { item.isHidden = !igor.isHere }
        loginMenuItem.action = igor.status?.startsAtLogin == nil ? nil : #selector(toggleLogin)
        loginMenuItem.state = igor.status?.startsAtLogin == true ? .on : .off
        let canStop = up || igor.state == .starting || igor.state == .stopping
        for item in stopMenuItems {
            item.title = canStop ? "Stop igor…" : "Start igor"
            item.action = igor.state == .stopping ? nil : canStop ? #selector(stopIgor) : #selector(startIgor)
        }
        updateMenuItem.isHidden = updates?.waiting == nil
        updateMenuItem.title = "Update to \(updates?.waiting ?? "") now"
    }

    @objc private func openInBrowser() {
        guard let connection = igor?.connection else { return }
        let there = connection.address
        if !connection.isHere, !takesLinks(there) { NSWorkspace.shared.open(there); return }
        client.signInLink(connection) { [self] in
            if connection.isHere {
                if let url = $0 { NSWorkspace.shared.open(url) } else { tell("Couldn’t open igor in the browser", "igor didn’t answer. Try again in a moment.", on: windowInUse) }
                return
            }
            // SSH may lead to it from another port than the one it knows
            let code = $0.flatMap { try? Address(typed: $0.absoluteString).code }
            NSWorkspace.shared.open(code.flatMap { URL(string: Self.link + $0, relativeTo: there)?.absoluteURL } ?? there)
        }
    }

    /// the one that works everywhere, when there is one
    @objc private func copyAddress() {
        guard let igor, let url = igor.isHere ? igor.status?.publicUrl ?? igor.status?.address : igor.connection?.address else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(url.absoluteString, forType: .string)
    }

    @objc private func toggleLogin() {
        igor?.setStartsAtLogin(igor?.status?.startsAtLogin != true) { [self] in
            if !$0 { tell("That couldn’t be changed", "igor didn’t answer. Try again in a moment.", on: windowInUse) }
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
        guard let igor, igor.isHere, igor.state == .running, statusItem.isVisible, updates?.isInstalling != true, !loggingOut, isFirstTime("saidItKeepsWorking") else { return .terminateNow }
        if hasWindow {
            main.hangUp()
            main.window.orderOut(nil)
            main.browser.closeWindows()
        }
        NSApp.setActivationPolicy(.accessory)
        say("The app is closed. Your assistants keep working; to stop them, open igor again.", seconds: 6)
        // not .terminateLater: whoever opens igor again meanwhile finds an app that still does everything
        quitting = Timer.scheduledTimer(withTimeInterval: 6, repeats: false) { _ in app.terminate(nil) }
        return .terminateCancel
    }

    private var quitting: Timer?
    private func staying() {
        guard quitting?.isValid == true else { return }
        quitting?.invalidate()
        said?.close()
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
            .separator(), item("Settings…", #selector(openSettings), ","), commandMenuItem, item("Connect to Another igor…", #selector(chooseAnother)), stopSeparators[1], stopMenuItems[1], .separator(),
            item("Hide igor", #selector(NSApplication.hide(_:)), "h"), item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            item("Show All", #selector(NSApplication.unhideAllApplications(_:))), .separator(), item("Quit igor", #selector(NSApplication.terminate(_:)), "q"),
        ]
        let window = menu("Window", [
            item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"), item("Zoom", #selector(NSWindow.performZoom(_:)))])
        let help = menu("Help", [item("igor Help", #selector(openHelp)), logsMenuItem])
        goMenu.items = [
            item("Go To…", #selector(search), "k"), .separator(), item("Back", #selector(goBack), "["), item("Forward", #selector(goForward), "]"), .separator(),
            item("Plugins", #selector(openPlugins)), item("Computer", #selector(openComputer)), goSeparator,
        ]
        goSeparator.isHidden = assistants.isEmpty
        let go = NSMenuItem()
        go.submenu = goMenu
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
            go, window, help,
        ]
        NSApp.windowsMenu = window.submenu
        NSApp.helpMenu = help.submenu
        return bar
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        switch item.action {
        case #selector(openSettings), #selector(openCommandSettings), #selector(newAssistant), #selector(openPlugins), #selector(openComputer), #selector(openAssistant), #selector(openInBrowser), #selector(chooseAnother),
            #selector(showLogs), #selector(stopIgor), #selector(startIgor): return igor != nil
        case #selector(reloadPage), #selector(goBack), #selector(goForward): return hasWindow && isThere && !main.isChoosing
        case #selector(toggleSidebar), #selector(search): return hasWindow && isThere && !main.isChoosing && !main.browser.signIn.isOpen
        default: return true
        }
    }

    @objc private func reloadPage() { main.reloadPage() }
    @objc private func goBack() { main.goBack() }
    @objc private func goForward() { main.goForward() }
    @objc private func zoomIn() { main.zoomIn() }
    @objc private func zoomOut() { main.zoomOut() }
    @objc private func actualSize() { main.actualSize() }
    @objc private func openSettings() { openPage("/settings") }
    /// what it does, and the button for it
    @objc private func openCommandSettings() { openPage("/settings/machine") }
    @objc private func openPlugins() { openPage("/plugins") }
    @objc private func openComputer() { openPage("/computer") }
    @objc private func newAssistant() { openPage("/new") }
    private func openPage(_ path: String) {
        guard let igor else { return openWindow() }
        let canTell = hasWindow && main.hasPage && igor.state == .running
        if !canTell { wanted = path }
        stopChoosing()
        openWindow()
        if canTell { main.tellPage(path) { [self] in showPage(path) } } else { igorChanged() }
    }
    @objc private func toggleSidebar() { main.tellPage("sidebar") }
    @objc private func search() { main.tellPage("search") }
    @objc private func openHelp() { NSWorkspace.shared.open(URL(string: "https://github.com/DaniGuardiola/igor/blob/main/docs/using-igor.md")!) }
    @objc private func showLogs() { NSWorkspace.shared.activateFileViewerSelecting([home.log]) }
}
