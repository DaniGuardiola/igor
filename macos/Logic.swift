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

/// What igor is doing, as the app shows it
enum IgorState: Equatable {
    case starting, running, stopping, stopped
    case failed(detail: String, log: String)
}

/// What to show after a look at an igor that doesn't answer. `asked`: the person just started or stopped it.
func nextState(after shown: IgorState, _ found: LocalState, asked: Bool) -> IgorState {
    switch found.state {
    case .running, .starting: return .starting
    case .failing: return .failed(detail: found.detail ?? "It stopped right after it started, and is tried again by itself.", log: found.log ?? "")
    case .stopped:
        // why it couldn't start stays there to be read, until somebody does something about it
        if case .failed = shown, !asked { return shown }
        return .stopped
    }
}

/// GET /api/news, the part the app uses
struct News: Decodable, Equatable {
    enum Kind: String, Decodable { case approval, message }
    var id: String, kind: Kind, from: String, text: String, path: String
    var headline: String { kind == .approval ? "\(from) needs your OK" : from }
}

/// What of the news the person doesn't know yet.
struct Unread {
    private var known: Set<String> = []
    private(set) var items: [News] = []
    /// the most pressing: somebody waits for an answer
    var first: News? { items.first { $0.kind == .approval } ?? items.last }

    /// What to tell them now, and which notifications are over: the person came to look, or answered elsewhere.
    mutating func take(_ news: [News], isLooking: Bool) -> (tell: [News], over: [String]) {
        let new = news.filter { !known.contains($0.id) }, before = items
        known = Set(news.map(\.id))
        // an OK is needed until it is given, whoever has seen that
        items = news.filter { item in item.kind == .approval || !isLooking && (new + before).contains { $0.id == item.id } }
        return (isLooking ? [] : new, before.map(\.id).filter { id in isLooking || !items.contains { $0.id == id } })
    }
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

/// Whose page it is, as browsers tell sites apart
struct Origin: Equatable {
    var scheme: String, host: String, port: Int
    /// `port`: 0 or nil for the usual one
    init?(_ scheme: String?, _ host: String?, _ port: Int?) {
        guard let scheme = scheme?.lowercased(), ["http", "https"].contains(scheme), let host = host?.lowercased(), !host.isEmpty else { return nil }
        self.scheme = scheme
        self.host = host
        self.port = port.flatMap { $0 == 0 ? nil : $0 } ?? (scheme == "https" ? 443 : 80)
    }
    init?(_ url: URL?) { self.init(url?.scheme, url?.host, url?.port) }
}

enum Destination { case here, browser, nowhere }
/// igor's own window, a frame in any page, or a window that a page opened
enum Opening { case main, frame, window }

/// where the person lets igor use the microphone: igor's page leads there (src/web/lib/desktop.ts)
let microphoneSettings = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"

/// Where a page's link or frame goes. igor stays in the app; the rest of the web opens in the person's browser.
/// What its computer's screen shows is up to the assistants, so that stays in its frame or a window of its own: it can
/// take the place of igor's page no more than start another app.
func destination(of url: URL, in opening: Opening, from page: URL?, igor: Origin?, screen: Origin?) -> Destination {
    let scheme = url.scheme?.lowercased() ?? "", origin = Origin(url)
    if let origin, origin == igor { return .here }
    if opening == .frame { return origin != nil || ["about", "blob", "data"].contains(scheme) ? .here : .nowhere }
    if let origin, origin == screen { return opening == .window ? .here : .nowhere }
    if url.absoluteString == "about:blank" || scheme == "blob" { return .here }
    if let from = Origin(page), from == screen { return .nowhere }
    if opening == .main, url.absoluteString == microphoneSettings { return .browser }
    return origin != nil || scheme == "mailto" || scheme == "tel" ? .browser : .nowhere
}

enum Place { case fine, better, impossible }

/// Can igor stay where the app is? Never on a disk image, nor in macOS's random read-only copy: igor runs
/// when the app is closed, too, and those go away. From Downloads it works, until somebody tidies up.
func place(bundle: String, userHome: String) -> Place {
    if bundle.hasPrefix("/Volumes/") || bundle.contains("/AppTranslocation/") { return .impossible }
    return ["Downloads", "Desktop"].contains { bundle.hasPrefix("\(userHome)/\($0)/") } ? .better : .fine
}

/// Is this build older than that one? (CFBundleVersion: goes up with every build)
func isOlder(_ build: String?, than other: String?) -> Bool {
    guard let build = build.flatMap(Int.init), let other = other.flatMap(Int.init) else { return false }
    return build < other
}

/// May a downloaded update be installed now? It restarts igor, so not under anybody's hands.
func mayInstall(busy: Bool, windowOpen: Bool, idleSeconds: Double) -> Bool {
    !busy && (!windowOpen || idleSeconds > 10 * 60)
}
