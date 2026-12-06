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
let settings = temp.appendingPathComponent("settings.json")
func write(_ text: String, to file: URL) { try! text.write(to: file, atomically: true, encoding: .utf8) }

// the home
same(Home(env: [:], baked: nil).url.lastPathComponent, ".igor")
same(Home(env: [:], baked: nil).isTest, false)
same(Home(env: ["IGOR_HOME": ""], baked: nil).isTest, false, "an empty IGOR_HOME")
same(Home(env: ["IGOR_HOME": "/a"], baked: "/b").url.path, "/a")
same(Home(env: [:], baked: "/b").isTest, true)

let home = Home(env: ["IGOR_HOME": temp.path], baked: nil)
same(home.key, nil)
write("abc\n", to: temp.appendingPathComponent("secrets/local-key"))
same(home.key, "abc")

// its ports, and others when they are taken
same([home.port, home.viewPort], [7420, 7430])
same(home.portIsChosen, false)
write("not json", to: settings)
same(home.moveToFreePorts { _ in true }, false, "settings that can't be read are kept")
same(try String(contentsOf: settings, encoding: .utf8), "not json")
write(#"{"computer":{"container":"x"},"other":[1]}"#, to: settings)
same(home.moveToFreePorts { $0 > 7441 }, true)
same([home.port, home.viewPort], [7442, 7430 + 13], "7430 was taken too")
same(home.portIsChosen, true)
same(try String(contentsOf: settings, encoding: .utf8).contains(#""container" : "x""#), true, "the rest is kept")
write(#"{"computer":{"viewPort":8000}}"#, to: settings)
same(home.moveToFreePorts { $0 != 8000 }, true)
same([home.port, home.viewPort], [7440, 8000], "a view port somebody chose stays")

// the server's environment
let env = serverEnvironment(["HOME": "/h", "PATH": "/odd", "NODE_OPTIONS": "--x", "DYLD_INSERT_LIBRARIES": "y"], resources: URL(fileURLWithPath: "/r"), home: home)
same(env["NODE_OPTIONS"] ?? env["DYLD_INSERT_LIBRARIES"], nil)
same([env["HOME"], env["PATH"], env["IGOR_APP"], env["IGOR_RESOURCES"], env["IGOR_HOME"]], ["/h", "/usr/bin:/bin:/usr/sbin:/sbin", "1", "/r", temp.path])
same(serverEnvironment([:], resources: temp, home: Home(env: [:], baked: nil))["IGOR_HOME"], nil)
same([0, 1, 2, 6, 99].map(restartDelay), [1, 1, 2, 60, 60])

// links and frames
func goes(_ url: String, frame: Bool = false) -> Destination { destination(of: URL(string: url)!, mainFrame: !frame, ownPorts: [7420, 7430]) }
for url in ["http://localhost:7420/a/b", "http://localhost:7430/computer/", "about:blank", "blob:http://localhost:7420/1"] { same(goes(url), .here, url) }
for url in ["https://claude.ai/x", "http://localhost:7421/", "http://localhost/", "http://127.0.0.1:7420/", "https://localhost:7420/", "mailto:a@b.c", "tel:1"] { same(goes(url), .browser, url) }
for url in ["file:///etc/passwd", "javascript:1", "data:text/html,x", "some-app://x", "x-apple.systempreferences:x"] { same(goes(url), .nowhere, url) }
for url in ["https://example.com/", "about:srcdoc", "data:text/html,x"] { same(goes(url, frame: true), .here, url) }
for url in ["mailto:a@b.c", "some-app://x", "file:///x"] { same(goes(url, frame: true), .nowhere, url) }

// where the app may stay
for path in ["/Volumes/igor/igor.app", "/Users/a/Downloads/igor.app", "/Users/a/Desktop/x/igor.app", "/private/var/folders/x/AppTranslocation/Y/d/igor.app"] { same(shouldMove(bundle: path, userHome: "/Users/a"), true, path) }
for path in ["/Applications/igor.app", "/Users/a/Applications/igor.app", "/Users/a/projects/igor/build/igor.app"] { same(shouldMove(bundle: path, userHome: "/Users/a"), false, path) }

// the end of a log
same(logTail(Data("1\n2\n\n3\n".utf8), lines: 2), "2\n3")

// installing an update
same(mayInstall(busy: true, windowOpen: false, idleSeconds: 9999), false)
same(mayInstall(busy: false, windowOpen: false, idleSeconds: 0), true)
same(mayInstall(busy: false, windowOpen: true, idleSeconds: 30), false)
same(mayInstall(busy: false, windowOpen: true, idleSeconds: 601), true)

try? FileManager.default.removeItem(at: temp)
exit(failed ? 1 : 0)
