// Where the app lives and when it opens: one app per home, moving itself to Applications, opening at login.
import AppKit
import ServiceManagement

/// Held while the app runs, so two copies of the app never run one igor.
final class HomeLock {
    enum Result { case ours(HomeLock), taken(by: pid_t) }
    private let fd: Int32
    private init(fd: Int32) { self.fd = fd }
    func release() { close(fd) }

    static func take(_ home: Home) -> Result {
        try? FileManager.default.createDirectory(at: home.url, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let fd = open(home.url.appendingPathComponent("app.lock").path, O_RDWR | O_CREAT | O_CLOEXEC, 0o600)
        if flock(fd, LOCK_EX | LOCK_NB) != 0, errno == EWOULDBLOCK {
            var text = [UInt8](repeating: 0, count: 16)
            let n = read(fd, &text, 16)
            close(fd)
            return .taken(by: pid_t(String(decoding: text.prefix(max(n, 0)), as: UTF8.self)) ?? 0)
        }
        // a home that can't be written to is the server's to complain about
        let pid = Array(String(getpid()).utf8)
        ftruncate(fd, 0)
        write(fd, pid, pid.count)
        return .ours(HomeLock(fd: fd))
    }
}

enum Mover {
    /// Run from the disk image or Downloads: offer to move to Applications and go on from there.
    /// True when the moved app takes over.
    static func offer(home: Home, lock: HomeLock?) -> Bool {
        let env = ProcessInfo.processInfo.environment
        // tests have an Applications folder of their own
        let folder = URL(fileURLWithPath: home.isTest ? env["IGOR_APPLICATIONS"] ?? "" : "/Applications", isDirectory: true)
        if home.isTest, env["IGOR_APPLICATIONS"] == nil { return false }
        let here = Bundle.main.bundleURL, there = folder.appendingPathComponent("igor.app")
        let alert = NSAlert()
        alert.messageText = "Move igor to your Applications folder?"
        alert.informativeText = FileManager.default.fileExists(atPath: there.path)
            ? "It replaces the igor that is there. Your assistants and everything they know stay."
            : "igor keeps itself up to date and can open when you log in, but only from there."
        alert.addButton(withTitle: "Move to Applications")
        alert.addButton(withTitle: "Not Now")
        NSApp.activate(ignoringOtherApps: true)
        guard alert.runModal() == .alertFirstButtonReturn else { return false }
        do {
            try move(here, to: there)
        } catch {
            tell("igor couldn't be moved", "\(error.localizedDescription)\n\nYou can drag it to Applications yourself, and open it there.", on: nil)
            return false
        }
        let config = NSWorkspace.OpenConfiguration()
        config.createsNewApplicationInstance = true
        if home.isTest { config.environment = ["IGOR_HOME": home.url.path] }
        // the other one needs the home
        lock?.release()
        NSWorkspace.shared.openApplication(at: there, configuration: config) { _, _ in DispatchQueue.main.async { NSApp.terminate(nil) } }
        return true
    }

    private static func move(_ here: URL, to there: URL) throws {
        let files = FileManager.default
        // copied beside it first, so a copy that fails leaves what was there
        let copy = there.deletingLastPathComponent().appendingPathComponent(".igor-\(UUID().uuidString).app")
        defer { try? files.removeItem(at: copy) }
        try files.copyItem(at: here, to: copy)
        // the person just opened it and macOS checked it: it needn't ask again, or run it from a hidden copy
        let clean = Process()
        clean.executableURL = URL(fileURLWithPath: "/usr/bin/xattr")
        clean.arguments = ["-dr", "com.apple.quarantine", copy.path]
        try clean.run()
        clean.waitUntilExit()
        if files.fileExists(atPath: there.path) { try files.trashItem(at: there, resultingItemURL: nil) }
        try files.moveItem(at: copy, to: there)
        // what was in Downloads isn't needed there any more; a disk image can't be changed
        if files.isDeletableFile(atPath: here.path) { try? files.trashItem(at: here, resultingItemURL: nil) }
    }
}

/// "Open at Login". In a test it only remembers the answer.
final class LoginItem {
    private let isTest: Bool
    private var pretend = false
    init(isTest: Bool) { self.isTest = isTest }

    private var service: SMAppService { .mainApp }
    var isOn: Bool { isTest ? pretend : service.status == .enabled }
    /// not from a disk image or a build folder, where it may be gone at the next login
    var canOffer: Bool { !isOn && (isTest || Bundle.main.bundlePath.contains("/Applications/")) }

    func set(_ on: Bool) {
        if isTest { pretend = on; return }
        do {
            if on { try service.register() } else { try service.unregister() }
        } catch {
            if service.status != .requiresApproval { tell("Login items couldn't be changed", error.localizedDescription, on: nil) }
        }
        // turned off in System Settings before: only the person can turn it on again, there
        if on, service.status == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }
    }
}
