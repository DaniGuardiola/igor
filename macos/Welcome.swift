// The page for choosing which igor the window shows (src/web/welcome): the first thing anybody sees, and later behind
// "Connect to Another igor…". It is one of the web app's, but no server may run yet, so it comes from the web app's files in this
// app, under an address of its own. It is in a view of its own, too: no other page can be where it is heard.
import AppKit
import WebKit

final class Welcome: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate {
    /// src/web/welcome/shell.ts
    enum Ask { case state, here, elsewhere(String), back }
    typealias Reply = (Result<Any, Complaint>) -> Void

    let view: PageView
    var onFailedLoad: () -> Void = {}
    private let heard: (Ask, @escaping Reply) -> Void

    init(_ scripts: WKUserContentController, _ heard: @escaping (Ask, @escaping Reply) -> Void) {
        let config = WKWebViewConfiguration()
        config.userContentController = scripts
        config.preferences.tabFocusesLinks = true
        config.setURLSchemeHandler(WebFiles(), forURLScheme: "igor-app")
        view = PageView(frame: .zero, configuration: config)
        self.heard = heard
        super.init()
        scripts.addScriptMessageHandler(self, contentWorld: .page, name: "igor")
        view.navigationDelegate = self
        view.uiDelegate = self
    }

    static func isItsPage(_ url: URL?) -> Bool { url?.scheme == "igor-app" && url?.host == "welcome" }

    func load() { view.load(URLRequest(url: URL(string: "igor-app://welcome/")!)) }

    func userContentController(_ scripts: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        let from = message.frameInfo.securityOrigin, body = message.body as? [String: Any]
        guard message.frameInfo.isMainFrame, from.protocol == "igor-app", from.host == "welcome", let ask = { () -> Ask? in
            switch body?["ask"] as? String {
            case "state": return .state
            case "here": return .here
            case "elsewhere": return (body?["address"] as? String).map { .elsewhere($0) }
            case "back": return .back
            default: return nil
            }
        }() else { return replyHandler(nil, "That isn’t possible here.") }
        heard(ask) {
            switch $0 {
            case .success(let value): replyHandler(value, nil)
            case .failure(let complaint): replyHandler(nil, complaint.text)
            }
        }
    }

    /// It stays where it is. Links are help, which is for the browser.
    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if Self.isItsPage(action.request.url) { return decisionHandler(.allow) }
        openInBrowser(action)
        decisionHandler(.cancel)
    }
    func webView(_ view: WKWebView, createWebViewWith config: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        openInBrowser(action)
        return nil
    }
    private func openInBrowser(_ action: WKNavigationAction) {
        if let url = action.request.url, url.scheme == "https" { NSWorkspace.shared.open(url) }
    }

    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { onFailedLoad() }
    func webViewWebContentProcessDidTerminate(_ view: WKWebView) { view.reload() }
}

/// The web app's files in this app
private final class WebFiles: NSObject, WKURLSchemeHandler {
    private let folder = Bundle.main.resourceURL!.appendingPathComponent("igor/dist/web", isDirectory: true)

    func webView(_ view: WKWebView, start task: WKURLSchemeTask) {
        guard task.request.httpMethod == "GET", let url = task.request.url, let (file, type) = welcomeFile(url, in: folder), let data = try? Data(contentsOf: file),
            let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: [
                "Content-Type": "\(type); charset=utf-8", "Content-Length": "\(data.count)", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
                "Content-Security-Policy": "default-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
            ])
        else { return task.didFailWithError(URLError(.fileDoesNotExist)) }
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }
    func webView(_ view: WKWebView, stop task: WKURLSchemeTask) {}
}
