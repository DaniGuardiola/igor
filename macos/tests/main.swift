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
func found() -> Connection? { Connection.onThisMac(home: temp) { $0 == 7 } }
same(found(), nil, "nothing there")
let server = temp.appendingPathComponent("server.json")
write(#"{"pid":7,"address":"http://localhost:7440","api":"http://127.0.0.1:7440","problem":null}"#, to: server)
same(found(), nil, "no key yet")
write("abc\n", to: temp.appendingPathComponent("secrets/local-key"))
same(found()?.key, "abc")
same(found()?.address.port, 7440)
write(#"{"pid":8,"address":"http://localhost:7440","api":"http://127.0.0.1:7440","problem":null}"#, to: server)
same(found(), nil, "that igor is gone: the key isn't for whoever has its port now")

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
