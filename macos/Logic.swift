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
    /// what lets its own clients in (src/server/http/auth.ts)
    var key: String? {
        let key = try? String(contentsOf: url.appendingPathComponent("secrets/local-key"), encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        return key?.isEmpty == false ? key : nil
    }
    /// Is there an igor on this Mac, whoever set it up?
    var hasIgor: Bool { FileManager.default.fileExists(atPath: url.appendingPathComponent("igor.db").path) || Connection.onThisMac(home: self) != nil }
}

/// What went wrong, in words for the person
struct Complaint: Error, Equatable { var text: String }

// MARK: Which igor

/// The igor the window shows, as the app's defaults remember it.
enum Choice: Equatable {
    case here
    /// its origin
    case elsewhere(URL)

    init?(saved: String?) {
        if saved == "here" { self = .here } else if let address = try? Address(typed: saved ?? "") { self = .elsewhere(address.url) } else { return nil }
    }
    var saved: String { if case .elsewhere(let url) = self { return url.absoluteString } else { return "here" } }

    /// An igor that is on this Mac already (from before there was a choice, or from the command) is one, too.
    /// And one that isn't there any more is none: setting up another is for somebody to decide.
    static func made(saved: String?, hasIgor: Bool) -> Choice? {
        let choice = Choice(saved: saved) ?? .here
        return choice == .here && !hasIgor ? nil : choice
    }
}

/// igor's address as somebody typed it. What is taken and what is said is the same in igor's other apps (src/client/address.ts):
/// both are tried on src/shared/address.json. Only an address without https is for this one alone: SSH leads to it.
struct Address: Equatable {
    /// only the origin: igor is always at its top
    var url: URL
    /// of the link that `igor open` prints: works once, and is for the window only. Nobody keeps it.
    var code: String?
    /// with the port, when it says one
    var name: String { igorName(url) }

    init(typed: String) throws {
        let text = typed.trimmingCharacters(in: .whitespacesAndNewlines), bad = Complaint(text: "That isn’t an address. It looks like igor.example.com.")
        // browsers take it for a slash
        guard !text.contains("\\"), let parts = URLComponents(string: text.contains("://") ? text : "https://" + text), let host = parts.encodedHost?.lowercased(), isHostName(host) else { throw bad }
        guard parts.user == nil, parts.password == nil else { throw Complaint(text: "Leave the name and password out.") }
        var scheme = text.contains("://") ? parts.scheme?.lowercased() : isThisMachine(host) ? "http" : "https"
        guard scheme == "http" || scheme == "https", (1...65535).contains(parts.port ?? 443) else { throw bad }
        if scheme == "http", !isPrivate(host) {
            guard [nil, 80].contains(parts.port) else { throw Complaint(text: "igor’s address has to start with https://.") }
            scheme = "https"
        }
        guard let origin = Origin(scheme, host, scheme == "https" && parts.port == 80 ? nil : parts.port), let url = origin.url else { throw bad }
        self.url = url
        code = parts.queryItems?.first { $0.name == "code" }?.value.flatMap { $0.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) == nil ? nil : $0 }
    }
}

/// Can a link from `igor open` let the window in there? Only under the name of igor's own machine, which is where SSH leads to.
func takesLinks(_ url: URL) -> Bool { Origin(url).map { isThisMachine($0.host) } ?? false }

/// What else may be wrong when nobody answers there
func sshHelp(_ url: URL) -> String? {
    takesLinks(url) ? "That address leads to igor only while an SSH connection forwards port \(Origin(url)!.port) to it." : nil
}

func igorName(_ url: URL) -> String { Origin(url)?.name ?? "" }

private func isHostName(_ host: String) -> Bool {
    if host.hasPrefix("[") { return bytes(host, AF_INET6, 16) != nil }
    guard host.count < 254, host.range(of: "^[a-z0-9_-]+(\\.[a-z0-9_-]+)*\\.?$", options: .regularExpression) != nil else { return false }
    // numbers are an address as everybody writes it (1.2.3.4), not one of the other ways a computer understands
    let last = host.split(separator: ".").last ?? ""
    return last.first?.isNumber == true ? bytes(host, AF_INET, 4) != nil : true
}

private func bytes(_ host: String, _ family: Int32, _ count: Int) -> [UInt8]? {
    var bytes = [UInt8](repeating: 0, count: count)
    return inet_pton(family, host.trimmingCharacters(in: CharacterSet(charactersIn: "[]")), &bytes) == 1 ? bytes : nil
}

func isThisMachine(_ host: String) -> Bool {
    host == "localhost" || bytes(host, AF_INET, 4)?.first == 127 || bytes(host, AF_INET6, 16) == [UInt8](repeating: 0, count: 15) + [1]
}

/// This machine, or a network that others aren't on: the only places where igor may be without https. macOS lets the app go
/// there, too (NSAllowsLocalNetworking in Info.plist), and nowhere else.
func isPrivate(_ host: String) -> Bool {
    if isThisMachine(host) || host.hasSuffix(".local") { return true }
    if let b = bytes(host, AF_INET, 4) {
        return b[0] == 10 || b[0] == 172 && (16...31).contains(b[1]) || b[0] == 192 && b[1] == 168 || b[0] == 169 && b[1] == 254 || b[0] == 100 && (64...127).contains(b[1])
    }
    if let b = bytes(host, AF_INET6, 16) { return b[0] & 0xfe == 0xfc || b[0] == 0xfe && b[1] & 0xc0 == 0x80 }
    return !host.contains(".")
}

/// An igor to show, and what lets this app in.
struct Connection: Equatable {
    /// its web app, for the window
    var address: URL
    /// its API. Not "localhost", which another program could answer on its other address
    var api: URL
    /// Only this Mac's igor gets a key. Nil for one elsewhere: its sign-in left cookies in the window, and those let the app in, too.
    var key: String?
    var isHere: Bool { key != nil }
    var name: String { igorName(address) }

    static func elsewhere(_ address: URL) -> Connection { Connection(address: address, api: address, key: nil) }

    /// The one place that knows where this Mac's igor leaves its address and its key (src/service/local.ts).
    /// Nil when it doesn't run.
    static func onThisMac(home: Home, isAlive: (pid_t) -> Bool = { kill($0, 0) == 0 }) -> Connection? {
        struct Server: Decodable { var pid: pid_t, address: URL, api: URL }
        guard let data = try? Data(contentsOf: home.url.appendingPathComponent("server.json")),
            let server = try? JSONDecoder().decode(Server.self, from: data),
            // the key is for igor: not for whoever has its port after it
            isAlive(server.pid), let key = home.key
        else { return nil }
        return Connection(address: server.address, api: server.api, key: key)
    }

    func isAt(_ url: URL) -> Bool { [Origin(address), Origin(api)].contains(Origin(url)) }
}

/// GET /api/service, the part the app uses
struct ServiceStatus: Decodable, Equatable {
    var background: Bool
    /// nil: nothing starts it at login (it runs in a terminal)
    var startsAtLogin: Bool?
    var address: URL
    var publicUrl: URL?
    var viewUrl: URL?
    var working: Bool
    /// why it shouldn't be restarted right now
    var busy: String?
}

/// What an address says to GET /api/service
enum Answer: Equatable {
    case igor(ServiceStatus)
    /// Cloudflare Access is in front of it and asks who this is
    case signIn
    /// igor itself, and it doesn't let this window in
    case closed
    /// it has another address: https instead of http, or another name
    case moved(URL)
    /// something else than igor
    case other
    case nobody, offline
    /// there is such an address, and no answer at all, not even from the tunnel in front of igor
    case silent
    /// its certificate isn't right
    case unsafe

    init(_ response: HTTPURLResponse, _ body: Data) {
        struct Refusal: Decodable { var code: String }
        let code = response.statusCode, asked = response.url!
        if code == 200 { self = (try? JSONDecoder().decode(ServiceStatus.self, from: body)).map { .igor($0) } ?? .other; return }
        let to = (300..<400).contains(code) ? response.value(forHTTPHeaderField: "Location").flatMap { URL(string: $0, relativeTo: asked)?.absoluteURL } : nil
        // its scheme, or, with Managed OAuth, in an address
        if response.value(forHTTPHeaderField: "WWW-Authenticate")?.lowercased().contains("cloudflare-access") == true || to?.path.hasPrefix("/cdn-cgi/access/") == true { self = .signIn; return }
        if code == 401, let refusal = try? JSONDecoder().decode(Refusal.self, from: body), ["sign-in", "removed"].contains(refusal.code) { self = .closed; return }
        if let there = Origin(to), let here = Origin(asked), there.scheme == "https", there != here, there.host == here.host || to!.path == asked.path, let url = there.url { self = .moved(url); return }
        // whoever leads to igor says that it doesn't answer
        self = code >= 500 ? .nobody : .other
    }

    init(_ error: Error?) {
        switch (error as? URLError)?.code {
        case .notConnectedToInternet?: self = .offline
        case .timedOut?: self = .silent
        case .secureConnectionFailed?, .serverCertificateHasBadDate?, .serverCertificateUntrusted?, .serverCertificateHasUnknownRoot?, .serverCertificateNotYetValid?: self = .unsafe
        default: self = .nobody
        }
    }

    /// Why the window can't show the igor at this address; nil when it can.
    func complaint(at address: Address) -> Complaint? {
        let name = address.name
        switch self {
        case .igor, .signIn: return nil
        case .closed where !takesLinks(address.url): return Complaint(text: "igor is at \(name), but lets nobody in yet. Finish Web access in its Settings.")
        case .closed: return address.code != nil ? nil : Complaint(text: "igor is at \(name), but doesn’t know this window yet. Run “igor open” over SSH on the Mac igor runs on, then enter the link it prints.")
        case .other, .moved: return Complaint(text: "Something answers at \(name), but it isn’t igor.")
        case .nobody: return Complaint(text: "Nobody answers at \(name). \(sshHelp(address.url) ?? "Is the address right, and is the Mac igor runs on awake?")")
        case .silent: return Complaint(text: "This network doesn’t get through to \(name). Try another one, or a VPN.")
        case .offline: return Complaint(text: "You’re offline.")
        case .unsafe: return Complaint(text: "There’s no safe connection to \(name): its certificate isn’t right.")
        }
    }

    /// what an igor elsewhere is doing, when it says this
    var state: IgorState {
        switch self {
        case .igor: return .running
        case .signIn: return .signedOut
        case .closed: return .refusing
        default: return .unreachable
        }
    }
}

/// What the window's cookies tell an igor elsewhere. Cookies don't know ports: one that has an address on this machine (SSH
/// leads to it) must not get the `key` of this Mac's.
func cookies(_ all: [HTTPCookie], for url: URL, without key: String?, now: Date = Date()) -> [String: String] {
    guard let host = url.host?.lowercased() else { return [:] }
    return HTTPCookie.requestHeaderFields(with: all.filter { cookie in
        let domain = cookie.domain.lowercased(), path = cookie.path
        return (domain.hasPrefix(".") ? host == domain.dropFirst() || host.hasSuffix(domain) : host == domain)
            && (path.hasSuffix("/") ? url.path.hasPrefix(path) : url.path == path || url.path.hasPrefix(path + "/"))
            && (!cookie.isSecure || url.scheme == "https") && cookie.expiresDate.map { $0 > now } != false && !isKey(cookie, key)
    })
}
func isKey(_ cookie: HTTPCookie, _ key: String?) -> Bool { cookie.name == "igor_key" && cookie.value == key }

/// Seconds until the app looks again. `isEager`: the Mac just woke up, and its network is on the way.
func pause(_ state: IgorState, isHere: Bool, isEager: Bool) -> TimeInterval {
    switch state {
    case .running: return isHere ? 10 : 30
    case .signedOut, .refusing: return 30
    case .unreachable: return isEager ? 3 : 15
    default: return 3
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
    /// of one elsewhere: a sign-in is in front of it; it is there, and doesn't let this window in; or nobody can say
    case signedOut, refusing, unreachable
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

/// GET /api/voice/ring: an assistant calls. isLoud: no phone rings, so this Mac does.
struct Ring: Decodable, Equatable {
    var id: String, from: String, topic: String, path: String, isLoud: Bool
    /// what tells igor that this one is known, and how it rings (src/shared/ring.ts, ringKey)
    var key: String { isLoud ? id + "!" : id }
    /// the page that picks it up
    var answer: String { path + "?answer=" + id }
}

enum RingAct: Equatable { case tell(Ring), withdraw(String), comeForward }

/// While a phone may ring there's a silent notification. When none does, igor's window comes to the front: its page rings.
func ringActs(before: Ring?, now: Ring?, isLooking: Bool) -> [RingAct] {
    let isNew = before?.id != now?.id
    var acts: [RingAct] = []
    if let before, isNew || now?.isLoud == true && !before.isLoud { acts.append(.withdraw(before.id)) }
    guard let now else { return acts }
    if now.isLoud { if isNew || before?.isLoud == false { acts.append(.comeForward) } } else if isNew, !isLooking { acts.append(.tell(now)) }
    return acts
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
        guard let scheme = scheme?.lowercased(), ["http", "https"].contains(scheme), let host = host?.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]")), !host.isEmpty else { return nil }
        self.scheme = scheme
        self.host = host
        self.port = port.flatMap { $0 == 0 ? nil : $0 } ?? (scheme == "https" ? 443 : 80)
    }
    init?(_ url: URL?) { self.init(url?.scheme, url?.host, url?.port) }

    /// as people write it, and as a page knows it (location.host)
    var name: String {
        let host = host.contains(":") ? "[\(host)]" : host
        return port == (scheme == "https" ? 443 : 80) ? host : "\(host):\(port)"
    }
    var url: URL? { URL(string: "\(scheme)://\(name)") }
    var isSafe: Bool { scheme == "https" || isPrivate(host) }
}

/// The sign-in in front of an igor elsewhere. Its address leads to other sites (Cloudflare Access, and whoever says there who
/// somebody is), and those stay in the window, until igor's page is there.
struct SignIn {
    /// Nobody is in front of this Mac's
    var isPossible = false
    /// igor's page is on its way, and may lead somewhere else
    private var isLeading = false
    /// the page that is there isn't igor's
    private(set) var isOpen = false

    mutating func started(isIgor: Bool) { isLeading = isPossible && isIgor }
    mutating func arrived(isIgor: Bool) { (isLeading, isOpen) = (false, isPossible && !isIgor) }
    mutating func failed() { isLeading = false }
    /// `isClick`: on a link of the page that is still there
    func includes(isClick: Bool) -> Bool { isOpen || isLeading && !isClick }
}

enum Destination { case here, browser, nowhere, chooser }
/// igor's own window, a frame in any page, or a window that a page opened
enum Opening { case main, frame, window }

/// where the person lets igor use the microphone: igor's page leads there (src/web/lib/desktop.ts)
let microphoneSettings = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"

/// where igor's page leads to choose which igor the window shows (src/web/lib/desktop.ts)
let chooserAddress = "igor-app://choose"

/// Where a page's link or frame goes. igor stays in the app; the rest of the web opens in the person's browser.
/// What its computer's screen shows is up to the assistants, so that stays in its frame or a window of its own: it can
/// take the place of igor's page no more than start another app.
func destination(of url: URL, in opening: Opening, from page: URL?, igor: Origin?, screen: Origin?, signingIn: Bool = false) -> Destination {
    let scheme = url.scheme?.lowercased() ?? "", origin = Origin(url)
    if let origin, origin == igor { return .here }
    if opening == .frame { return origin != nil || ["about", "blob", "data"].contains(scheme) ? .here : .nowhere }
    if let origin, origin == screen { return opening == .window ? .here : .nowhere }
    if url.absoluteString == "about:blank" || scheme == "blob" { return .here }
    if let from = Origin(page), from == screen { return .nowhere }
    if opening == .main, signingIn, let origin { return origin.isSafe ? .here : .nowhere }
    if opening == .main, let igor, Origin(page) == igor {
        if url.absoluteString == microphoneSettings { return .browser }
        if url.absoluteString == chooserAddress { return .chooser }
    }
    return origin != nil || scheme == "mailto" || scheme == "tel" ? .browser : .nowhere
}

/// The file behind an address of the welcome page (igor-app://welcome/…): one of the web app's, and nothing beside them.
func welcomeFile(_ url: URL, in folder: URL) -> (file: URL, type: String)? {
    guard url.scheme == "igor-app", url.host == "welcome" else { return nil }
    let root = folder.resolvingSymlinksInPath().path + "/"
    let file = folder.appendingPathComponent(["", "/"].contains(url.path) ? "welcome.html" : url.path).resolvingSymlinksInPath()
    var isFolder: ObjCBool = false
    let types = ["html": "text/html", "js": "text/javascript", "css": "text/css", "svg": "image/svg+xml", "png": "image/png", "woff2": "font/woff2"]
    guard file.path.hasPrefix(root), let type = types[file.pathExtension], FileManager.default.fileExists(atPath: file.path, isDirectory: &isFolder), !isFolder.boolValue else { return nil }
    return (file, type)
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
