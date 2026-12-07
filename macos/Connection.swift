// The app as a client of an igor, wherever that runs: it knows an address and a credential, and uses the same
// HTTP API as the web app (src/shared/api.ts). Starting and stopping the igor of this Mac is LocalService.swift.
import Foundation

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

final class Client {
    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 5
        config.connectionProxyDictionary = [:]
        return URLSession(configuration: config, delegate: nil, delegateQueue: .main)
    }()

    func status(_ c: Connection, _ done: @escaping (ServiceStatus?) -> Void) { send(c, "GET", "/api/service", nil, done) }

    func news(_ c: Connection, _ done: @escaping ([News]?) -> Void) { send(c, "GET", "/api/news", nil, done) }

    func setStartsAtLogin(_ c: Connection, _ on: Bool, _ done: @escaping (ServiceStatus?) -> Void) {
        send(c, "PATCH", "/api/service", ["startsAtLogin": on], done)
    }

    /// An address that signs a browser in, once. The key itself never goes into an address.
    func signInLink(_ c: Connection, _ done: @escaping (URL?) -> Void) {
        struct Link: Decodable { var url: URL }
        send(c, "POST", "/api/service/sign-in-link", [:]) { (link: Link?) in done(link?.url) }
    }

    private func send<T: Decodable>(_ c: Connection, _ method: String, _ path: String, _ body: [String: Any]?, _ done: @escaping (T?) -> Void) {
        var request = URLRequest(url: c.api.appendingPathComponent(path))
        request.httpMethod = method
        request.setValue(c.key, forHTTPHeaderField: "x-igor-key")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "content-type")
            request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        }
        session.dataTask(with: request) { data, response, _ in
            guard (response as? HTTPURLResponse)?.statusCode == 200, let data else { return done(nil) }
            done(try? JSONDecoder().decode(T.self, from: data))
        }.resume()
    }
}
