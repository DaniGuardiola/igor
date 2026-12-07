// Where the app lives: one at a time, and in the Applications folder.
import AppKit

/// This app, open already: another copy of it perhaps, an older one.
func otherInstances() -> [NSRunningApplication] {
    NSRunningApplication.runningApplications(withBundleIdentifier: Bundle.main.bundleIdentifier ?? "").filter { $0.processIdentifier != getpid() }
}

enum Mover {
    /// Run from the disk image or Downloads: offer to move to Applications and go on from there.
    /// True when this app has nothing more to do.
    static func offer(home: Home, place: Place) -> Bool {
        let env = ProcessInfo.processInfo.environment
        // tests have an Applications folder of their own
        if home.isTest, env["IGOR_APPLICATIONS"] == nil { return false }
        let files = FileManager.default
        var folder = URL(fileURLWithPath: home.isTest ? env["IGOR_APPLICATIONS"]! : "/Applications", isDirectory: true)
        if !files.isWritableFile(atPath: folder.path), !home.isTest {
            // not an administrator: everybody can have an Applications folder of their own
            folder = files.homeDirectoryForCurrentUser.appendingPathComponent("Applications", isDirectory: true)
            try? files.createDirectory(at: folder, withIntermediateDirectories: true)
        }
        let here = Bundle.main.bundleURL, there = folder.appendingPathComponent("igor.app")
        let installed = Bundle(url: there)?.infoDictionary?["CFBundleVersion"] as? String
        if isOlder(Bundle.main.infoDictionary?["CFBundleVersion"] as? String, than: installed) { return openNewer(there) }
        let alert = NSAlert()
        alert.messageText = "Move igor to your Applications folder?"
        alert.informativeText = files.fileExists(atPath: there.path)
            ? "It replaces the igor that is there. Your assistants and everything they know stay."
            : place == .impossible ? "igor has to be on your Mac to run." : "There it stays out of the way, and keeps itself up to date."
        alert.addButton(withTitle: "Move to Applications")
        alert.addButton(withTitle: place == .impossible ? "Quit" : "Not Now")
        NSApp.activate(ignoringOtherApps: true)
        guard alert.runModal() == .alertFirstButtonReturn else {
            if place == .impossible { NSApp.terminate(nil) }
            return place == .impossible
        }
        do {
            let others = otherInstances(), deadline = Date() + 10
            others.forEach { $0.terminate() }
            // the one opened next would only bring one that is still there to the front
            while others.contains(where: { !$0.isTerminated }), Date() < deadline { RunLoop.current.run(mode: .default, before: Date() + 0.1) }
            try move(here, to: there)
        } catch {
            tell("igor couldn't be moved", "\(error.localizedDescription)\n\nYou can drag it to Applications yourself, and open it there.", on: nil)
            if place == .impossible { NSApp.terminate(nil) }
            return place == .impossible
        }
        open(there)
        return true
    }

    /// An old download: it never takes the place of a newer igor, whose data it might not understand.
    private static func openNewer(_ there: URL) -> Bool {
        let alert = NSAlert()
        alert.messageText = "You have a newer igor already"
        alert.informativeText = "It is in your Applications folder. You can throw this older one away."
        alert.addButton(withTitle: "Open the Newer One")
        alert.addButton(withTitle: "Quit")
        NSApp.activate(ignoringOtherApps: true)
        if alert.runModal() == .alertFirstButtonReturn { open(there) } else { NSApp.terminate(nil) }
        return true
    }

    private static func open(_ app: URL) {
        let config = NSWorkspace.OpenConfiguration()
        // or macOS would show this one, which has the same name
        config.createsNewApplicationInstance = true
        config.environment = ProcessInfo.processInfo.environment.filter { $0.key.hasPrefix("IGOR_") }
        NSWorkspace.shared.openApplication(at: app, configuration: config) { _, _ in DispatchQueue.main.async { NSApp.terminate(nil) } }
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
