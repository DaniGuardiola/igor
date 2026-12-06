// What can be decided without a window or a running server, so it can be tested (scripts/app/macos.test.ts).
import Foundation

/// igor's home folder, as the server sees it (src/server/config.ts).
struct Home {
    let url: URL
    /// IGOR_HOME is set, or this is a test build: the app never moves itself to /Applications
    let isTest: Bool
    /// a test build's stand-in for the person's home folder, so nothing of theirs is touched (their login items)
    let testUser: URL?

    static let current = Home(env: ProcessInfo.processInfo.environment, baked: Bundle.main.infoDictionary?["IgorHome"] as? String)

    init(env: [String: String], baked: String?) {
        let other = [env["IGOR_HOME"], baked].compactMap { $0 }.first { !$0.isEmpty }
        isTest = other != nil
        testUser = baked.flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0, isDirectory: true).appendingPathComponent("user", isDirectory: true) }
        url = other.map { URL(fileURLWithPath: $0, isDirectory: true) } ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".igor", isDirectory: true)
    }

    var log: URL { url.appendingPathComponent("logs/igor.log") }
}

/// An igor to show, and what lets this app in.
struct Connection: Equatable {
    var name: String
    /// its web app, for the window
    var address: URL
    /// its API. Not "localhost", which another program could answer on its other address
    var api: URL
    var key: String

    /// The one place that knows where this Mac's igor leaves its address and its key (src/service/local.ts).
    /// Nil when it doesn't run.
    static func onThisMac(home: URL, isAlive: (pid_t) -> Bool = { kill($0, 0) == 0 }) -> Connection? {
        struct Server: Decodable { var pid: pid_t, address: URL, api: URL }
        guard let data = try? Data(contentsOf: home.appendingPathComponent("server.json")),
            let server = try? JSONDecoder().decode(Server.self, from: data),
            // the key is for igor: not for whoever has its port after it
            isAlive(server.pid),
            let key = try? String(contentsOf: home.appendingPathComponent("secrets/local-key"), encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines), !key.isEmpty
        else { return nil }
        return Connection(name: "This Mac", address: server.address, api: server.api, key: key)
    }
}

/// What `igor start --json` and `igor status --json` print
struct LocalState: Decodable, Equatable {
    enum Name: String, Decodable { case running, starting, failing, stopped }
    var state: Name
    var detail: String?
    var log: String?
}

/// The igor command's environment: nothing of the app's own but what it needs.
func commandEnvironment(_ app: [String: String], home: Home) -> [String: String] {
    var env = app.filter { ["HOME", "USER", "LOGNAME", "SHELL", "TMPDIR"].contains($0.key) || $0.key.hasPrefix("IGOR_") }
    env["PATH"] = "/usr/bin:/bin:/usr/sbin:/sbin"
    env["LANG"] = "en_US.UTF-8"
    if home.isTest { env["IGOR_HOME"] = home.url.path }
    if let user = home.testUser { env["HOME"] = user.path }
    return env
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

enum Place { case fine, better, impossible }

/// Can igor stay where the app is? Never on a disk image, nor in macOS's random read-only copy: igor runs
/// when the app is closed, too, and those go away. From Downloads it works, until somebody tidies up.
func place(bundle: String, userHome: String) -> Place {
    if bundle.hasPrefix("/Volumes/") || bundle.contains("/AppTranslocation/") { return .impossible }
    return ["Downloads", "Desktop"].contains { bundle.hasPrefix("\(userHome)/\($0)/") } ? .better : .fine
}

/// May a downloaded update be installed now? It restarts igor, so not under anybody's hands.
func mayInstall(busy: Bool, windowOpen: Bool, idleSeconds: Double) -> Bool {
    !busy && (!windowOpen || idleSeconds > 10 * 60)
}
