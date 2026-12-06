// Runs igor's server (Resources/igor) as a child process: starts it, says when it answers, starts it
// again when it dies, and stops it. Never a second server on one home: when one already answers (run
// from source, in Terminal or as a service), that one is used.
import Foundation

final class Server {
    enum State: Equatable {
        case starting
        case running
        /// it died and is being started again; the page waits for it
        case restarting
        /// started outside the app
        case elsewhere
        case elsewhereGone
        case failed(title: String, detail: String, log: String)
        case stopping
    }

    /// GET /api/app
    struct Status: Decodable {
        var app: Bool
        var working: Bool
        var busy: String?
        var setUp: Bool
    }

    private(set) var state = State.starting { didSet { if state != oldValue { onChange(state) } } }
    var onChange: (State) -> Void = { _ in }
    /// what was last heard from it; nil = nothing
    private(set) var status: Status?

    private let home: Home
    private let resources: URL
    private var process: Process?
    private var startedAt = Date.distantPast
    private var logStart: UInt64 = 0
    private var failures = 0
    /// goes up with every start and stop, so what belongs to an earlier one is dropped
    private var generation = 0
    private var onStopped: (() -> Void)?

    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 3
        config.connectionProxyDictionary = [:]
        config.waitsForConnectivity = false
        return URLSession(configuration: config, delegate: nil, delegateQueue: .main)
    }()

    init(home: Home, resources: URL) {
        self.home = home
        self.resources = resources
    }

    // MARK: Starting

    func start() {
        failures = 0
        state = .starting
        attempt()
    }

    private func attempt() {
        generation += 1
        let mine = generation
        answers { [self] yes in
            guard mine == generation else { return }
            if !yes { return waitForPort(mine, until: Date() + 10) }
            refresh { [self] status in
                guard mine == generation else { return }
                // an app that crashed leaves its server, which stops by itself: wait for that
                if status?.app == true { return after(0.5) { if mine == self.generation { self.attempt() } } }
                state = .elsewhere
                watchElsewhere(mine)
            }
        }
    }

    /// An igor that is just stopping (an update, a quick quit and open) still has the port for a moment.
    private func waitForPort(_ mine: Int, until: Date) {
        guard mine == generation else { return }
        if Self.portIsFree(home.port) { return launch(mine) }
        if Date() < until { return after(0.5) { self.waitForPort(mine, until: until) } }
        if !home.portIsChosen, home.moveToFreePorts(isFree: Self.portIsFree) { return launch(mine) }
        state = .failed(
            title: "Another program is using igor's port",
            detail: "Something on this Mac already uses port \(home.port). Quit it, or set another \"port\" in \(abbreviated(home.url))/settings.json. igor keeps trying.",
            log: "")
        after(15) { if mine == self.generation { self.attempt() } }
    }

    private func launch(_ mine: Int) {
        let p = Process()
        p.executableURL = resources.appendingPathComponent("bin/node")
        p.arguments = [resources.appendingPathComponent("server/main.mjs").path]
        // not the app's folder: it may be a disk image that goes away
        p.currentDirectoryURL = home.url
        p.environment = serverEnvironment(ProcessInfo.processInfo.environment, resources: resources, home: home)
        p.standardInput = FileHandle.nullDevice
        do {
            let log = try openLog()
            p.standardOutput = log
            p.standardError = log
            p.terminationHandler = { _ in
                RunLoop.main.perform(inModes: [.common]) { self.exited(mine) }
                CFRunLoopWakeUp(CFRunLoopGetMain())
            }
            startedAt = Date()
            try p.run()
        } catch {
            return died("igor's server can't be started: \(error.localizedDescription)", mine)
        }
        process = p
        waitForAnswer(mine)
    }

    private func waitForAnswer(_ mine: Int) {
        answers { [self] yes in
            guard mine == generation, process != nil, state != .stopping else { return }
            if yes { state = .running; return refresh() }
            let waited = Date().timeIntervalSince(startedAt)
            if waited > 60, state == .starting || state == .restarting {
                state = .failed(title: "igor isn't answering", detail: "It was started a minute ago and doesn't answer yet. This page goes away when it does.", log: logSinceStart())
            }
            after(waited < 15 ? 0.15 : 1) { self.waitForAnswer(mine) }
        }
    }

    private func exited(_ mine: Int) {
        process = nil
        status = nil
        if let done = onStopped { onStopped = nil; return done() }
        guard mine == generation else { return }
        // a good while of working is not the start of a series of crashes
        if Date().timeIntervalSince(startedAt) > 60 { failures = 0 }
        died("It stopped right after it started.", mine)
    }

    private func died(_ why: String, _ mine: Int) {
        failures += 1
        if failures >= 3 {
            state = .failed(title: "igor couldn't start", detail: "\(why) It is tried again by itself. The end of its log:", log: logSinceStart())
        } else if state == .running {
            state = .restarting
        }
        after(restartDelay(afterFailures: failures)) { if mine == self.generation, self.state != .stopping { self.attempt() } }
    }

    private func watchElsewhere(_ mine: Int) {
        refresh()
        after(5) { [self] in
            guard mine == generation else { return }
            answers { [self] yes in
                guard mine == generation else { return }
                state = yes ? .elsewhere : .elsewhereGone
                watchElsewhere(mine)
            }
        }
    }

    // MARK: Stopping

    /// Stop igor and its computer, then call `done`. An igor started outside the app is left alone.
    func stop(_ done: @escaping () -> Void) {
        generation += 1
        state = .stopping
        guard let p = process else { return done() }
        onStopped = done
        p.terminate()
        // the server gives itself 90 s, most of it for the computer
        after(95) { if self.process === p, p.isRunning { kill(p.processIdentifier, SIGKILL) } }
    }

    // MARK: Asking it things

    /// Does igor answer, with this home's key? It answers nobody else.
    private func answers(_ done: @escaping (Bool) -> Void) {
        get("/api/profile") { _, code in done(code == 200) }
    }

    /// Ask what it is doing (the menu, an update that waits)
    func refresh(_ done: @escaping (Status?) -> Void = { _ in }) {
        get("/api/app") { [self] data, _ in
            status = data.flatMap { try? JSONDecoder().decode(Status.self, from: $0) }
            done(status)
        }
    }

    private func get(_ path: String, _ done: @escaping (Data?, Int) -> Void) {
        guard let key = home.key, let url = URL(string: "http://127.0.0.1:\(home.port)\(path)") else { return DispatchQueue.main.async { done(nil, 0) } }
        var request = URLRequest(url: url)
        request.setValue(key, forHTTPHeaderField: "x-igor-key")
        session.dataTask(with: request) { data, response, _ in done(data, (response as? HTTPURLResponse)?.statusCode ?? 0) }.resume()
    }

    /// Nothing listens on it. Both addresses of "localhost": the window would reach either.
    static func portIsFree(_ port: Int) -> Bool {
        var hints = addrinfo(ai_flags: AI_NUMERICHOST, ai_family: AF_UNSPEC, ai_socktype: SOCK_STREAM, ai_protocol: 0, ai_addrlen: 0, ai_canonname: nil, ai_addr: nil, ai_next: nil)
        for address in ["127.0.0.1", "::1"] {
            var info: UnsafeMutablePointer<addrinfo>?
            guard getaddrinfo(address, String(port), &hints, &info) == 0, let a = info else { continue }
            defer { freeaddrinfo(info) }
            let fd = socket(a.pointee.ai_family, SOCK_STREAM, 0)
            defer { close(fd) }
            if connect(fd, a.pointee.ai_addr, a.pointee.ai_addrlen) == 0 { return false }
        }
        return true
    }

    // MARK: Its log

    /// The raw output: igor keeps its own log (igor.log), this one has the crashes before and after that.
    private func openLog() throws -> FileHandle {
        let files = FileManager.default, file = home.serverLog
        try files.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        if let size = try? files.attributesOfItem(atPath: file.path)[.size] as? Int, size > 20_000_000 {
            let old = file.appendingPathExtension("1")
            try? files.removeItem(at: old)
            try? files.moveItem(at: file, to: old)
        }
        let fd = open(file.path, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        logStart = try handle.seekToEnd()
        return handle
    }

    private func logSinceStart() -> String {
        guard let handle = try? FileHandle(forReadingFrom: home.serverLog) else { return "" }
        try? handle.seek(toOffset: logStart)
        return logTail((try? handle.readToEnd()) ?? Data())
    }

    /// On the run loop, like the end of the process above: while AppKit waits for the app to finish quitting,
    /// the main dispatch queue may be the one waiting.
    private func after(_ seconds: TimeInterval, _ work: @escaping () -> Void) {
        RunLoop.main.add(Timer(timeInterval: seconds, repeats: false) { _ in work() }, forMode: .common)
    }
}

func abbreviated(_ url: URL) -> String { (url.path as NSString).abbreviatingWithTildeInPath }
