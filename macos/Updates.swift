// Updates, with Sparkle: found and downloaded by themselves, installed when no assistant is working and
// nobody is looking. Only in builds that name a feed and its key (scripts/app/build-app.sh).
import AppKit
import Sparkle

final class Updates: NSObject, SPUUpdaterDelegate {
    /// how the window was when an update closed the app: "closed", "behind" other apps, or nothing (in front)
    static let window = "windowBeforeUpdate"
    static var isSetUp: Bool {
        ["SUFeedURL", "SUPublicEDKey"].allSatisfy { !(Bundle.main.object(forInfoDictionaryKey: $0) as? String ?? "").isEmpty }
    }

    private let status: (@escaping (ServiceStatus?) -> Void) -> Void
    private let isWindowOpen: () -> Bool
    private let isAppOpen: () -> Bool
    private var controller: SPUStandardUpdaterController!
    private var install: (() -> Void)?
    private var again: Timer?
    /// the version that is downloaded and waits for a quiet moment
    private(set) var waiting: String?
    /// igor quits for an update now: no questions
    private(set) var isInstalling = false

    init?(isBusy status: @escaping (@escaping (ServiceStatus?) -> Void) -> Void, isWindowOpen: @escaping () -> Bool, isAppOpen: @escaping () -> Bool) {
        guard Self.isSetUp else { return nil }
        self.status = status
        self.isWindowOpen = isWindowOpen
        self.isAppOpen = isAppOpen
        super.init()
        controller = SPUStandardUpdaterController(startingUpdater: true, updaterDelegate: self, userDriverDelegate: nil)
    }

    func check() { controller.checkForUpdates(nil) }

    /// With nobody there to answer, so only for who lets updates install themselves.
    func look() {
        if controller.updater.automaticallyDownloadsUpdates { controller.updater.checkForUpdatesInBackground() } else { NSApp.terminate(nil) }
    }

    func updater(_ updater: SPUUpdater, didFinishUpdateCycleFor check: SPUUpdateCheck, error: Error?) {
        if waiting == nil, !isAppOpen() { NSApp.terminate(nil) }
    }

    /// Downloaded in the background: wait for the moment, then install and open again.
    func updater(_ updater: SPUUpdater, willInstallUpdateOnQuit item: SUAppcastItem, immediateInstallationBlock install: @escaping () -> Void) -> Bool {
        hold(item, install)
        installWhenQuiet()
        return true
    }

    /// The person pressed Install: only an assistant at work holds it.
    func updater(_ updater: SPUUpdater, shouldPostponeRelaunchForUpdate item: SUAppcastItem, untilInvokingBlock install: @escaping () -> Void) -> Bool {
        hold(item, install)
        installNow()
        return true
    }

    private func hold(_ item: SUAppcastItem, _ install: @escaping () -> Void) {
        waiting = item.displayVersionString
        self.install = install
    }

    private func installWhenQuiet() {
        status { [self] status in
            guard install != nil else { return }
            let idle = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: CGEventType(rawValue: ~0)!)
            if mayInstall(busy: status?.busy != nil, windowOpen: isWindowOpen(), idleSeconds: idle) { return go() }
            again?.invalidate()
            again = Timer.scheduledTimer(withTimeInterval: 30, repeats: false) { [self] _ in installWhenQuiet() }
        }
    }

    func installNow() {
        status { [self] status in
            guard install != nil else { return }
            guard let busy = status?.busy else { return go() }
            let alert = NSAlert()
            alert.messageText = "igor will update when it has a moment"
            alert.informativeText = "Right now \(busy). The update is ready and installs by itself afterwards."
            alert.addButton(withTitle: "OK")
            alert.addButton(withTitle: "Update Now Anyway")
            NSApp.activate(ignoringOtherApps: true)
            if alert.runModal() == .alertSecondButtonReturn { go() } else { installWhenQuiet() }
        }
    }

    private func go() {
        guard let install else { return }
        self.install = nil
        isInstalling = true
        // nobody has the app open: it needn't come back, and Sparkle installs the update as it ends
        if !isAppOpen() { return NSApp.terminate(nil) }
        UserDefaults.standard.set(!isWindowOpen() ? "closed" : NSApp.isActive ? nil : "behind", forKey: Self.window)
        install()
    }
}
