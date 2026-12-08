// Tests for macos/Logic.swift, compiled and run by scripts/app/macos.test.ts.
import Foundation

var failed = false
func same<T: Equatable>(_ got: T, _ want: T, _ what: String = "", line: Int = #line) {
    if got == want { return }
    failed = true
    print("line \(line) \(what): got \(got), wanted \(want)")
}

let temp = FileManager.default.temporaryDirectory.appendingPathComponent("igor-\(UUID().uuidString)")
try FileManager.default.createDirectory(at: temp.appendingPathComponent("secrets"), withIntermediateDirectories: true)
func write(_ text: String, to file: URL) { try! text.write(to: file, atomically: true, encoding: .utf8) }

// the home
same(Home(env: [:], baked: nil).url.lastPathComponent, ".igor")
same(Home(env: [:], baked: nil).isTest, false)
same(Home(env: ["IGOR_HOME": ""], baked: nil).isTest, false, "an empty IGOR_HOME")
same(Home(env: ["IGOR_HOME": "/a"], baked: "/b").url.path, "/a")
same(Home(env: [:], baked: "/b").isTest, true)

let home = Home(env: ["IGOR_HOME": temp.path], baked: nil)

// the connection to this Mac's igor
func found() -> Connection? { Connection.onThisMac(home: home) { $0 == 7 } }
same(found(), nil, "nothing there")
let server = temp.appendingPathComponent("server.json")
write(#"{"pid":7,"address":"http://localhost:7440","api":"http://127.0.0.1:7440","problem":null}"#, to: server)
same(found(), nil, "no key yet")
write("abc\n", to: temp.appendingPathComponent("secrets/local-key"))
same(found()?.key, "abc")
same(found()?.address.port, 7440)
write(#"{"pid":8,"address":"http://localhost:7440","api":"http://127.0.0.1:7440","problem":null}"#, to: server)
same(found(), nil, "that igor is gone: the key isn't for whoever has its port now")

same(found()?.isHere, nil)
write(#"{"pid":7,"address":"http://localhost:7440","api":"http://127.0.0.1:7440","problem":null}"#, to: server)
for url in ["http://localhost:7440", "http://127.0.0.1:7440"] { same(found()?.isAt(URL(string: url)!), true, url) }
for url in ["http://localhost:7441", "https://localhost:7440", "http://igor.example.org"] { same(found()?.isAt(URL(string: url)!), false, url) }

// which igor
try? FileManager.default.removeItem(at: server)
same(home.hasIgor, false, "only a key")
write("", to: temp.appendingPathComponent("igor.db"))
same(home.hasIgor, true, "one that was set up, running or not")
same(Choice.made(saved: nil, hasIgor: false), nil, "the welcome")
same(Choice.made(saved: nil, hasIgor: true), .here, "from before there was a choice")
same(Choice.made(saved: "here", hasIgor: true), .here)
same(Choice.made(saved: "here", hasIgor: false), nil, "somebody threw it away")
same(Choice.made(saved: "https://igor.example.com", hasIgor: false), .elsewhere(URL(string: "https://igor.example.com")!))
same(Choice.made(saved: "https://igor.example.com", hasIgor: true), .elsewhere(URL(string: "https://igor.example.com")!))
same(Choice.made(saved: "file:///x", hasIgor: false), nil)
for choice in [Choice.here, .elsewhere(URL(string: "http://localhost:7421")!)] { same(Choice(saved: choice.saved), choice) }

// its address, as typed
func typed(_ text: String) -> String {
    do {
        let a = try Address(typed: text)
        return a.url.absoluteString + (a.code.map { " code \($0)" } ?? "")
    } catch { return (error as! Complaint).text }
}
for (text, want) in [
    ("igor.example.com", "https://igor.example.com"), ("  IGOR.Example.com/settings?x=1#y \n", "https://igor.example.com"), ("https://igor.example.com:443/", "https://igor.example.com"),
    ("igor.example.com:8443", "https://igor.example.com:8443"), ("http://igor.example.com", "https://igor.example.com"), ("http://igor.example.com:80/a", "https://igor.example.com"),
    ("localhost:7421", "http://localhost:7421"), ("127.0.0.1:7421", "http://127.0.0.1:7421"), ("http://[::1]:7421", "http://[::1]:7421"), ("HTTP://LOCALHOST:7420/?code=aB_-9", "http://localhost:7420 code aB_-9"),
    ("http://localhost:7420/?code=a%2Fb", "http://localhost:7420"), ("http://192.168.1.4:7420", "http://192.168.1.4:7420"), ("http://studio.local", "http://studio.local"), ("studio.local", "https://studio.local"),
    ("bücher.example", "https://xn--bcher-kva.example"),
] { same(typed(text), want, text) }
for text in ["", " ", "my igor", "https://", "ftp://igor.example.com", "file:///etc/passwd", "javascript:alert(1)", "igor-app://choose", "igor..com", ".com", "http://1.2.3", "http://0x7f000001", "http://2130706433", "igor.example.com:99999", "http://[::g]", "a'b.com"] {
    same(typed(text), "That isn’t a web address. igor’s address looks like igor.example.com.", text)
}
same(typed("https://me:secret@igor.example.com"), "Leave the name and password out of the address. igor’s address looks like igor.example.com.")
same(typed("http://igor.example.com:8080"), "Outside your own network, igor’s address has to start with https://.")
same(typed("http://8.8.8.8:8080"), "Outside your own network, igor’s address has to start with https://.")
for host in ["localhost", "127.1.2.3", "::1", "[::1]", "10.0.0.1", "172.31.0.1", "192.168.0.1", "169.254.1.1", "100.100.1.1", "fe80::1", "fd00::1", "nas", "nas.local"] { same(isPrivate(host), true, host) }
for host in ["example.com", "a.localhost", "172.32.0.1", "100.128.0.1", "1.1.1.1", "2606:4700::1", "localhost.example.com", "local.example"] { same(isPrivate(host), false, host) }

// what an address says
let asked = URL(string: "https://igor.example.com/api/service")!, nothing = Data()
let service = Data(#"{"version":"1","background":true,"startsAtLogin":true,"address":"http://localhost:7420","publicUrl":null,"viewUrl":null,"working":false,"busy":null}"#.utf8)
func says(_ code: Int, _ location: String? = nil, _ body: Data = nothing, from url: URL = asked) -> Answer { Answer(code, location: location, body, from: url) }
if case .igor(let status) = says(200, nil, service) { same(status.background, true) } else { same("no igor", "igor") }
same(says(200, nil, Data("<html>".utf8)), .other)
same(says(200, nil, Data(#"{"ok":true}"#.utf8)), .other)
same(says(404), .other)
same(says(302, "https://team.cloudflareaccess.com/cdn-cgi/access/login/igor.example.com?kid=1&redirect_url=%2Fapi%2Fservice"), .signIn)
same(says(403, nil, Data("<html>".utf8)), .signIn)
same(says(401, nil, Data(#"{"error":"This browser doesn't have igor's key."}"#.utf8)), .noKey)
same(says(302, "/login"), .other, "igor has no page like that")
same(says(302, "http://login.example.com/"), .other, "no sign-in that everybody can read")
same(says(302, nil), .other)
same(says(301, "https://www.igor.example.com/api/service"), .moved(URL(string: "https://www.igor.example.com")!))
same(says(301, "https://studio.local/api/service", from: URL(string: "http://studio.local/api/service")!), .moved(URL(string: "https://studio.local")!))
same(says(301, "https://studio.local/", from: URL(string: "http://studio.local/api/service")!), .moved(URL(string: "https://studio.local")!))
same(says(301, "http://igor.example.com/api/service"), .other, "not back to http")
for code in [502, 530] { same(says(code), .nobody, "the way is there, igor isn't") }
same(Answer(URLError(.timedOut)), .nobody)
same(Answer(URLError(.serverCertificateUntrusted)), .unsafe)
same(Answer(URLError(.notConnectedToInternet)), .offline)
same([says(200, nil, service), .signIn, .noKey, .nobody, .other, .offline].map(\.state), [.running, .signedOut, .refusing, .unreachable, .unreachable, .unreachable])
let far = try! Address(typed: "igor.example.com"), overSsh = try! Address(typed: "localhost:7420"), link = try! Address(typed: "http://localhost:7420/?code=abc")
same(Answer.signIn.complaint(at: far), nil)
same(Answer.noKey.complaint(at: link), nil, "the link signs the window in")
same(Answer.noKey.complaint(at: overSsh)?.text.contains("igor open"), true)
same(Answer.nobody.complaint(at: overSsh)?.text.contains("SSH connection forwards port 7420"), true)
same(sshHelp(far.url), nil)
same(Answer.noKey.complaint(at: far)?.text.contains("Web access"), true, "no link works there")
for answer in [Answer.noKey, .other, .nobody, .unsafe] { same(answer.complaint(at: far)?.text.contains("igor.example.com"), true) }

// what lets the app in there
func cookie(_ name: String, _ domain: String, _ value: String = "v", path: String = "/", secure: Bool = false, for seconds: Double = 60) -> HTTPCookie {
    HTTPCookie(properties: [.name: name, .value: value, .domain: domain, .path: path, .expires: Date() + seconds].merging(secure ? [.secure: "TRUE"] : [:]) { a, _ in a })!
}
func sent(_ all: [HTTPCookie], to url: String) -> String? { cookies(all, for: URL(string: url)!, without: "mine")["Cookie"] }
same(sent([cookie("a", "igor.example.com", secure: true), cookie("b", ".example.com"), cookie("c", "other.example.com"), cookie("d", "example.com"), cookie("e", "igor.example.com", for: -1), cookie("f", "igor.example.com", path: "/computer")], to: asked.absoluteString)?.components(separatedBy: "; ").sorted(), ["a=v", "b=v"])
same(sent([cookie("a", ".example.com")], to: "https://badexample.com/api/service"), nil)
same(sent([cookie("igor_key", "localhost", "mine"), cookie("x", "localhost", secure: true)], to: "http://localhost:7421/api/service"), nil, "this Mac's key stays here")
same(sent([cookie("igor_key", "localhost", "theirs")], to: "http://localhost:7421/api/service"), "igor_key=theirs")

same(pause(.running, isHere: true, isEager: false), 10)
same(pause(.running, isHere: false, isEager: true), 30)
same(pause(.unreachable, isHere: false, isEager: true) < pause(.unreachable, isHere: false, isEager: false), true)

// what the igor command says
let json = #"{"state":"failing","detail":"Another program uses port 7420.","service":null,"log":"a\nb"}"#
same(try JSONDecoder().decode(LocalState.self, from: Data(json.utf8)), LocalState(state: .failing, detail: "Another program uses port 7420.", log: "a\nb"))

func looked(_ shown: IgorState, _ found: LocalState.Name, asked: Bool = false) -> IgorState { nextState(after: shown, LocalState(state: found, detail: "why", log: "l"), asked: asked) }
let broken = IgorState.failed(detail: "why", log: "l")
same(looked(.starting, .failing), broken)
same(looked(broken, .stopped), broken, "the reason stays when the system has given up")
same(looked(broken, .stopped, asked: true), .stopped)
same(looked(broken, .starting), .starting)
same(looked(.running, .stopped), .stopped)

// the news
func news(_ id: String, _ kind: News.Kind = .message) -> News { News(id: id, kind: kind, from: "Juniper", text: "t", path: "/a/juniper") }
var unread = Unread()
var step = unread.take([news("1")], isLooking: true)
same(step.tell + unread.items, [], "seen as it came")
step = unread.take([news("1"), news("2"), news("3", .approval)], isLooking: false)
same(step.tell.map(\.id), ["2", "3"])
same(unread.first?.headline, "Juniper needs your OK")
step = unread.take([news("1"), news("2"), news("3", .approval)], isLooking: false)
same(step.tell.map(\.id) + step.over, [], "told once")
step = unread.take([news("1"), news("2")], isLooking: false)
same(step.over, ["3"], "answered somewhere else")
same(unread.first?.headline, "Juniper")
step = unread.take([news("1"), news("2"), news("4", .approval)], isLooking: true)
same(step.over, ["2"])
same(step.tell.map(\.id), [])
same(unread.items.map(\.id), ["4"], "still needs an OK")
step = unread.take([news("4", .approval)], isLooking: false)
same(step.tell.map(\.id), [], "they know")

// the igor command's environment
let env = commandEnvironment(["HOME": "/h", "PATH": "/odd", "NODE_OPTIONS": "--x", "DYLD_INSERT_LIBRARIES": "y", "IGOR_DEBUG": "1"], home: home)
same(env["NODE_OPTIONS"] ?? env["DYLD_INSERT_LIBRARIES"], nil)
same([env["HOME"], env["PATH"], env["IGOR_DEBUG"], env["IGOR_HOME"]], ["/h", "/usr/bin:/bin:/usr/sbin:/sbin", "1", temp.path])
same(commandEnvironment([:], home: Home(env: [:], baked: nil))["IGOR_HOME"], nil)
same(commandEnvironment(["HOME": "/h"], home: Home(env: [:], baked: "/b"))["HOME"], "/b/user", "a test build keeps away from the person's own")

// links and frames
let here = URL(string: "http://localhost:7420/a/b")!, screen = URL(string: "http://localhost:7430/computer/")!
func goes(_ url: String, _ opening: Opening = .main, from page: URL = here) -> Destination { destination(of: URL(string: url)!, in: opening, from: page, igor: Origin(here), screen: Origin(screen)) }
for url in [here.absoluteString, "about:blank", "blob:http://localhost:7420/1"] { same(goes(url), .here, url) }
for url in ["https://claude.ai/x", "http://localhost:7421/", "http://localhost/", "http://127.0.0.1:7420/", "https://localhost:7420/", "mailto:a@b.c", "tel:1"] { same(goes(url), .browser, url) }
for url in ["file:///etc/passwd", "javascript:1", "data:text/html,x", "some-app://x", "x-apple.systempreferences:x"] { same(goes(url), .nowhere, url) }
for url in [screen.absoluteString, "https://example.com/", "about:srcdoc", "data:text/html,x"] { same(goes(url, .frame), .here, url) }
for url in ["mailto:a@b.c", "some-app://x", "file:///x"] { same(goes(url, .frame), .nowhere, url) }
same(goes(microphoneSettings), .browser)
same(goes(microphoneSettings, .frame), .nowhere)
same(goes(microphoneSettings, .window, from: screen), .nowhere)
same(goes(screen.absoluteString), .nowhere, "the screen never takes the place of igor's page")
same(goes(screen.absoluteString, .window), .here)
same(goes("https://example.com/", .window), .browser)
for url in ["https://example.com/", "mailto:a@b.c"] { same(goes(url, .window, from: screen), .nowhere, "\(url) from the screen") }
same(Origin(URL(string: "https://igor.example.org/a")), Origin("https", "IGOR.example.org", 0), "the usual port")
same(Origin(URL(string: "file:///a")), nil)

// choosing another igor
same(goes(chooserAddress), .chooser)
same(goes(chooserAddress, .frame), .nowhere)
same(goes(chooserAddress, .window), .nowhere)
same(goes(chooserAddress, from: URL(string: "https://example.com")!), .nowhere)
same(goes("igor-app://welcome/"), .nowhere)
same(destination(of: URL(string: chooserAddress)!, in: .main, from: nil, igor: nil, screen: nil), .nowhere)

// signing in
let away = URL(string: "https://igor.example.com/")!, access = URL(string: "https://team.cloudflareaccess.com/x")!
func leads(_ url: String, _ signIn: SignIn, isClick: Bool = false, in opening: Opening = .main, from page: URL) -> Destination {
    destination(of: URL(string: url)!, in: opening, from: page, igor: Origin(away), screen: Origin(URL(string: "https://screen.example.com")!), signingIn: signIn.includes(isClick: isClick))
}
var signIn = SignIn()
signIn.started(isIgor: true)
same(leads(access.absoluteString, signIn, from: away), .browser, "nobody is in front of this Mac's")
signIn.isPossible = true
signIn.started(isIgor: true)
same(leads(access.absoluteString, signIn, from: away), .here, "igor's address leads there")
same(leads("https://example.com/", signIn, isClick: true, from: away), .browser, "a link on the page that is still there")
same(leads("https://screen.example.com/", signIn, from: away), .nowhere)
signIn.arrived(isIgor: false)
same(signIn.isOpen, true)
for url in ["https://accounts.example.org/", away.absoluteString] { same(leads(url, signIn, isClick: true, from: access), .here, url) }
for url in ["http://example.org/", "some-app://x", "file:///x", chooserAddress, microphoneSettings] { same(leads(url, signIn, from: access), .nowhere, url) }
same(leads("https://example.org/help", signIn, isClick: true, in: .window, from: access), .browser)
signIn.started(isIgor: true)
signIn.arrived(isIgor: true)
same(signIn.isOpen, false)
same(leads("https://example.com/", signIn, from: away), .browser, "it's over")
signIn.started(isIgor: true)
signIn.failed()
same(leads("https://example.com/", signIn, from: away), .browser)

// the welcome page's files
let web = temp.appendingPathComponent("web")
try FileManager.default.createDirectory(at: web.appendingPathComponent("assets"), withIntermediateDirectories: true)
for file in ["welcome.html", "assets/a b.js", "assets/x.key"] { write("", to: web.appendingPathComponent(file)) }
write("", to: temp.appendingPathComponent("secret.js"))
try FileManager.default.createSymbolicLink(at: web.appendingPathComponent("link.js"), withDestinationURL: temp.appendingPathComponent("secret.js"))
func served(_ url: String) -> String? { welcomeFile(URL(string: url)!, in: web).map { "\($0.file.lastPathComponent) \($0.type)" } }
same(served("igor-app://welcome/"), "welcome.html text/html")
same(served("igor-app://welcome/assets/a%20b.js?v=1"), "a b.js text/javascript")
for url in ["igor-app://welcome/../secret.js", "igor-app://welcome/%2e%2e/secret.js", "igor-app://welcome/assets/..%2f..%2fsecret.js", "igor-app://welcome/link.js", "igor-app://welcome/assets", "igor-app://welcome/assets/x.key", "igor-app://welcome/none.js", "igor-app://choose/", "https://welcome/"] { same(served(url), nil, url) }

same(destination(of: screen, in: .main, from: nil, igor: nil, screen: nil), .browser, "nothing is igor's before it answers")

// where the app may stay
for path in ["/Volumes/igor/igor.app", "/Users/a/Downloads/igor.app", "/Users/a/Desktop/x/igor.app", "/private/var/folders/x/AppTranslocation/Y/d/igor.app"] { same(place(bundle: path, userHome: "/Users/a") == .fine, false, path) }
same(place(bundle: "/Volumes/igor/igor.app", userHome: "/Users/a"), .impossible)
same(place(bundle: "/Users/a/Downloads/igor.app", userHome: "/Users/a"), .better)
for path in ["/Applications/igor.app", "/Users/a/Applications/igor.app", "/Users/a/projects/igor/build/igor.app"] { same(place(bundle: path, userHome: "/Users/a"), .fine, path) }

same(isOlder("9", than: "10"), true)
same(isOlder("10", than: "10"), false)
same(isOlder("10", than: nil), false, "what is there is no igor, or a broken one")

// installing an update
same(mayInstall(busy: true, windowOpen: false, idleSeconds: 9999), false)
same(mayInstall(busy: false, windowOpen: false, idleSeconds: 0), true)
same(mayInstall(busy: false, windowOpen: true, idleSeconds: 30), false)
same(mayInstall(busy: false, windowOpen: true, idleSeconds: 601), true)

try? FileManager.default.removeItem(at: temp)
exit(failed ? 1 : 0)
