// The app as a client of an igor, wherever that runs: it knows an address and what lets it in, and uses the same
// HTTP API as the web app (src/shared/api.ts). Starting and stopping the igor of this Mac is LocalService.swift.
import AppKit
import WebKit

/// Safari's, whose engine this is: some sign-ins (Google's) turn away what they take for an app's own web view.
let userAgent: String = {
    let safari = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.Safari").flatMap(Bundle.init(url:))
    let version = safari?.infoDictionary?["CFBundleShortVersionString"] as? String ?? "26.0"
    return "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/\(version) Safari/605.1.15"
}()

final class Client: NSObject, URLSessionTaskDelegate {
    private let home: Home
    init(home: Home) { self.home = home }

    private lazy var here = session { $0.connectionProxyDictionary = [:] }
    private lazy var elsewhere = session {
        $0.timeoutIntervalForRequest = 10
        $0.timeoutIntervalForResource = 15
        // with the second one Access says that it wants a sign-in, instead of leading to its page
        $0.httpAdditionalHeaders = ["User-Agent": userAgent, "X-Requested-With": "XMLHttpRequest"]
    }
    /// for what igor answers only once something happens
    private lazy var hereLater = session { ($0.connectionProxyDictionary, $0.timeoutIntervalForRequest) = ([:], 40) }
    private lazy var elsewhereLater = session {
        $0.timeoutIntervalForRequest = 40
        $0.httpAdditionalHeaders = ["User-Agent": userAgent, "X-Requested-With": "XMLHttpRequest"]
    }
    private func session(_ set: (URLSessionConfiguration) -> Void) -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 5
        config.httpShouldSetCookies = false
        set(config)
        return URLSession(configuration: config, delegate: self, delegateQueue: .main)
    }

    /// Who is there?
    func look(_ c: Connection, _ done: @escaping (Answer) -> Void) {
        send(c, "GET", "/api/service", nil) { data, response, error in
            guard let response, let data else { return done(Answer(error)) }
            done(Answer(response, data))
        }
    }

    func news(_ c: Connection, _ done: @escaping ([News]?) -> Void) { read(c, "GET", "/api/news", nil, done) }

    func assistants(_ c: Connection, _ done: @escaping ([Assistant]?) -> Void) { read(c, "GET", "/api/agents", nil, done) }

    /// Who calls, as soon as that isn't what `seen` says any more, or half a minute later. Nil: no answer.
    func ring(_ c: Connection, seen: String, _ done: @escaping (Ring??) -> Void) { read(c, "GET", "/api/voice/ring", query: "seen=" + seen, nil, later: true, done) }

    func decline(_ c: Connection, ring: String) { send(c, "POST", "/api/voice/ring/" + ring, ["did": "decline"]) { _, _, _ in } }

    func setStartsAtLogin(_ c: Connection, _ on: Bool, _ done: @escaping (ServiceStatus?) -> Void) {
        read(c, "PATCH", "/api/service", ["startsAtLogin": on], done)
    }

    /// An address that signs a browser in, once. The key itself never goes into an address.
    func signInLink(_ c: Connection, _ done: @escaping (URL?) -> Void) {
        struct Link: Decodable { var url: URL }
        read(c, "POST", "/api/service/sign-in-link", [:]) { (link: Link?) in done(link?.url) }
    }

    private func read<T: Decodable>(_ c: Connection, _ method: String, _ path: String, query: String? = nil, _ body: [String: Any]?, later: Bool = false, _ done: @escaping (T?) -> Void) {
        send(c, method, path, query: query, body, later: later) { data, response, _ in
            guard response?.statusCode == 200, let data else { return done(nil) }
            done(try? JSONDecoder().decode(T.self, from: data))
        }
    }

    private func send(_ c: Connection, _ method: String, _ path: String, query: String? = nil, _ body: [String: Any]?, later: Bool = false, _ done: @escaping (Data?, HTTPURLResponse?, Error?) -> Void) {
        let url = c.api.appendingPathComponent(path)
        var request = URLRequest(url: query.flatMap { URL(string: url.absoluteString + "?" + $0) } ?? url)
        request.httpMethod = method
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "content-type")
            request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        }
        func go(_ session: URLSession, _ headers: [String: String]) {
            for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
            if later { request.timeoutInterval = 40 }
            session.dataTask(with: request) { data, response, error in done(data, response as? HTTPURLResponse, error) }.resume()
        }
        if let key = c.key { return go(later ? hereLater : here, ["x-igor-key": key]) }
        WKWebsiteDataStore.default().httpCookieStore.getAllCookies { [self] in go(later ? elsewhereLater : elsewhere, cookies($0, for: request.url!, without: home.key)) }
    }

    /// What lets this app in is for that address, and where it leads to is the answer.
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
