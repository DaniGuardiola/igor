// The igor this app shows: whether it answers, and what it says about itself. It runs without the app, so it
// may start, stop, update or crash at any time; this looks, and starts the one of this Mac when the app is opened.
import Foundation

final class Igor {
    let choice: Choice
    var isHere: Bool { choice == .here }
    private(set) var state = IgorState.starting { didSet { if state != oldValue { onChange() } } }
    var onChange: () -> Void = {}
    var onNews: ([News]) -> Void = { _ in }
    /// an assistant calls, or doesn't any more: before, and now
    var onRing: (Ring?, Ring?) -> Void = { _, _ in }
    /// what it last said; nil while it doesn't answer
    private(set) var status: ServiceStatus?
    private(set) var connection: Connection?

    private let client: Client
    private let home: Home
    private let service: LocalService
    /// a start or a stop is under way: what the timer sees meanwhile doesn't count
    private var isActing = false
    private var asked = 0
    private var timer: Timer?
    private var eagerUntil = Date.distantPast
    /// the window shows another one
    private var isOver = false

    init(_ choice: Choice, home: Home, client: Client) {
        (self.choice, self.home, self.client) = (choice, home, client)
        service = LocalService(home: home)
        connection = find()
    }

    private func find() -> Connection? {
        if case .elsewhere(let address) = choice { return .elsewhere(address) }
        return .onThisMac(home: home)
    }

    /// Nothing that is still under way is heard of again.
    func leave() {
        isOver = true
        timer?.invalidate()
        (onChange, onNews, onRing) = ({}, { _ in }, { _, _ in })
    }

    func start(insist: Bool) {
        state = .starting
        guard isHere else { return check() }
        isActing = true
        service.start(insist: insist) { [self] in
            isActing = false
            take($0, asked: true)
        }
    }

    func stop(_ done: @escaping (String?) -> Void) {
        isActing = true
        state = .stopping
        service.stop { [self] problem in
            isActing = false
            check(asked: true)
            done(problem)
        }
    }

    /// Ask now; the timer asks again, sooner while something is going on.
    func check(asked: Bool = false, _ done: @escaping () -> Void = {}) {
        ask { [self] answer in
            defer { done() }
            guard let answer, !isActing else { return }
            if !isHere || status != nil {
                state = answer.state
                return plan()
            }
            // stopped, and nothing has changed about that
            if state == .stopped, connection == nil { return plan() }
            service.state { [self] in if !isActing { take($0, asked: asked) } }
        }
    }

    func macWoke() {
        eagerUntil = Date() + 60
        check()
    }

    /// Its page couldn't be loaded: an igor elsewhere is as good as away then, whatever else answers there,
    /// or is just about to.
    func pageFailed() {
        asked += 1
        state = .unreachable
        plan()
    }

    /// Nil: somebody asked again since, and that answer counts. A slow one from before a sign-in would end it.
    private func ask(_ done: @escaping (Answer?) -> Void) {
        connection = find()
        asked += 1
        let mine = asked
        guard let connection else { status = nil; return done(.nobody) }
        client.look(connection) { [self] answer in
            guard mine == asked else { return done(nil) }
            if case .igor(let now) = answer { status = now } else { status = nil }
            done(answer)
            if status != nil { client.news(connection) { [self] in if let news = $0 { onNews(news) } } }
        }
    }

    private func take(_ now: LocalState, asked: Bool) {
        if now.state == .running { return ask { [self] in if $0 != nil { state = status == nil ? .starting : .running; plan() } } }
        state = nextState(after: state, now, asked: asked)
        plan()
    }

    private func plan() {
        if isOver { return }
        listenForRing()
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: pause(state, isHere: isHere, isEager: Date() < eagerUntil), repeats: false) { [unowned self] _ in if !isActing { check() } }
        timer?.tolerance = 1
    }

    private var ring: Ring? { didSet { if ring != oldValue { onRing(oldValue, ring) } } }
    private var isListening = false
    /// igor answers when somebody calls, and is asked again at once. When it doesn't answer, the timer's next look tries again.
    private func listenForRing() {
        guard !isListening, !isOver, state == .running, let connection else { return }
        isListening = true
        let began = Date()
        client.ring(connection, seen: ring?.key ?? "-") { [weak self] answer in
            guard let self else { return }
            isListening = false
            if isOver { return }
            let before = ring
            ring = answer ?? nil
            // one that answers right away with what is known would be asked without end
            if answer != nil, ring != before || Date().timeIntervalSince(began) > 1 { listenForRing() }
        }
    }

    func decline(_ id: String) {
        if let connection { client.decline(connection, ring: id) }
    }

    func setStartsAtLogin(_ on: Bool, _ done: @escaping (Bool) -> Void) {
        guard let connection else { return done(false) }
        client.setStartsAtLogin(connection, on) { [self] in
            if let now = $0 { status = now }
            done($0 != nil)
        }
    }
}
