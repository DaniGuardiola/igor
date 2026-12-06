// What can be decided without a window or a running server, so it can be tested (scripts/app/macos.test.ts).
import Foundation

/// igor's home folder, as the server sees it (src/server/config.ts).
struct Home {
    let url: URL
    /// IGOR_HOME is set, or this is a test build: nothing outside the home may change (login items, /Applications)
    let isTest: Bool

    static let current = Home(env: ProcessInfo.processInfo.environment, baked: Bundle.main.infoDictionary?["IgorHome"] as? String)

    init(env: [String: String], baked: String?) {
        let other = [env["IGOR_HOME"], baked].compactMap { $0 }.first { !$0.isEmpty }
        isTest = other != nil
        url = other.map { URL(fileURLWithPath: $0, isDirectory: true) } ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".igor", isDirectory: true)
    }

    /// What lets the app in. Read each time: the server makes it on its first start.
    var key: String? {
        let text = try? String(contentsOf: url.appendingPathComponent("secrets/local-key"), encoding: .utf8)
        let key = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return key.isEmpty ? nil : key
    }

    var serverLog: URL { url.appendingPathComponent("logs/server.log") }

    private var settingsFile: URL { url.appendingPathComponent("settings.json") }
    private var settings: [String: Any] {
        guard let data = try? Data(contentsOf: settingsFile) else { return [:] }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    }

    var port: Int { settings["port"] as? Int ?? 7420 }
    /// the computer's screen, on an origin of its own
    var viewPort: Int { (settings["computer"] as? [String: Any])?["viewPort"] as? Int ?? 7430 }
    /// somebody chose this port (a tunnel may point at it), so it isn't igor's to change
    var portIsChosen: Bool { settings["port"] != nil }

    /// Another program has igor's port: save another one, and one for the screen if that's taken too.
    /// Only while the server isn't running: it writes this file as well.
    func moveToFreePorts(isFree: (Int) -> Bool) -> Bool {
        var all = settings
        // settings we can't read are never replaced
        if all.isEmpty, FileManager.default.fileExists(atPath: settingsFile.path) { return false }
        var candidates = (7440...7499).filter(isFree).makeIterator()
        guard let port = candidates.next() else { return false }
        all["port"] = port
        var computer = all["computer"] as? [String: Any] ?? [:]
        if computer["viewPort"] == nil, !isFree(viewPort), let view = candidates.next() { computer["viewPort"] = view }
        if !computer.isEmpty { all["computer"] = computer }
        guard let data = try? JSONSerialization.data(withJSONObject: all, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]) else { return false }
        return (try? data.write(to: settingsFile, options: .atomic)) != nil
    }
}

/// The server's environment: nothing of the app's own but what it needs.
func serverEnvironment(_ app: [String: String], resources: URL, home: Home) -> [String: String] {
    var env = app.filter { ["HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "IGOR_DEBUG"].contains($0.key) }
    env["PATH"] = "/usr/bin:/bin:/usr/sbin:/sbin"
    env["LANG"] = "en_US.UTF-8"
    env["NODE_ENV"] = "production"
    env["IGOR_APP"] = "1"
    env["IGOR_RESOURCES"] = resources.path
    if home.isTest { env["IGOR_HOME"] = home.url.path }
    return env
}

/// Seconds to wait before starting a server that died, by how often it just did.
func restartDelay(afterFailures n: Int) -> TimeInterval {
    let delays: [TimeInterval] = [1, 2, 5, 15, 30, 60]
    return delays[min(max(n, 1), delays.count) - 1]
}

enum Destination { case here, browser, nowhere }

/// Where a page's link or frame goes. igor and its computer's screen stay in the app; the rest of the
/// web opens in the person's browser. What the computer shows is up to the assistants, so a frame can
/// never start another app.
func destination(of url: URL, mainFrame: Bool, ownPorts: [Int]) -> Destination {
    let scheme = url.scheme?.lowercased() ?? ""
    let web = scheme == "http" || scheme == "https"
    if scheme == "http", url.host == "localhost", let port = url.port, ownPorts.contains(port) { return .here }
    if !mainFrame { return web || ["about", "blob", "data"].contains(scheme) ? .here : .nowhere }
    if url.absoluteString == "about:blank" || scheme == "blob" { return .here }
    return web || scheme == "mailto" || scheme == "tel" ? .browser : .nowhere
}

/// Is the app somewhere it can't stay: the disk image, Downloads, or macOS's random read-only copy of either?
func shouldMove(bundle: String, userHome: String) -> Bool {
    if bundle.hasPrefix("/Volumes/") || bundle.contains("/AppTranslocation/") { return true }
    return ["Downloads", "Desktop"].contains { bundle.hasPrefix("\(userHome)/\($0)/") }
}

/// The last lines of a log, for the page that says igor couldn't start.
func logTail(_ data: Data, lines: Int = 60) -> String {
    let all = String(decoding: data, as: UTF8.self).split(separator: "\n", omittingEmptySubsequences: true)
    return all.suffix(lines).joined(separator: "\n")
}

/// May a downloaded update be installed now? It restarts igor, so not under anybody's hands.
func mayInstall(busy: Bool, windowOpen: Bool, idleSeconds: Double) -> Bool {
    !busy && (!windowOpen || idleSeconds > 10 * 60)
}
