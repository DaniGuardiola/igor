// The igor this app shows: whether it answers, and what it says about itself. It runs without the app, so it
// may start, stop, update or crash at any time; this looks, and starts it when the app is opened.
import Foundation

final class Igor {
    private(set) var state = IgorState.starting { didSet { if state != oldValue { onChange() } } }
    var onChange: () -> Void = {}
    var onNews: ([News]) -> Void = { _ in }
    /// what it last said; nil while it doesn't answer
    private(set) var status: ServiceStatus?
    private(set) var connection: Connection?
    let client = Client()

    private let home: Home
    private let service: LocalService
    /// a start or a stop is under way: what the timer sees meanwhile doesn't count
    private var isActing = false
    private var timer: Timer?

    init(home: Home) {
        self.home = home
        service = LocalService(home: home)
    }

    func start(insist: Bool) {
        isActing = true
        state = .starting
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
    func check(asked: Bool = false, _ done: @escaping (ServiceStatus?) -> Void = { _ in }) {
        ask { [self] answer in
            defer { done(answer) }
            guard !isActing else { return }
            if answer != nil {
                state = .running
                return plan()
            }
            // stopped, and nothing has changed about that
            if state == .stopped, connection == nil { return plan() }
            service.state { [self] in if !isActing { take($0, asked: asked) } }
        }
    }

    private func ask(_ done: @escaping (ServiceStatus?) -> Void) {
        connection = Connection.onThisMac(home: home.url)
        guard let connection else { status = nil; return done(nil) }
        client.status(connection) { [self] in
            status = $0
            done($0)
            if $0 != nil { client.news(connection) { [self] in if let news = $0 { onNews(news) } } }
        }
    }

    private func take(_ now: LocalState, asked: Bool) {
        if now.state == .running { return ask { [self] in state = $0 == nil ? .starting : .running; plan() } }
        state = nextState(after: state, now, asked: asked)
        plan()
    }

    private func plan() {
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: state == .running ? 10 : 3, repeats: false) { [unowned self] _ in if !isActing { check() } }
        timer?.tolerance = 1
    }

    func setStartsAtLogin(_ on: Bool, _ done: @escaping (Bool) -> Void) {
        guard let connection else { return done(false) }
        client.setStartsAtLogin(connection, on) { [self] in
            if let now = $0 { status = now }
            done($0 != nil)
        }
    }
}
