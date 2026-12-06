// Managing the igor of this Mac: start, stop, what state it is in. All of that is the `igor` command inside the
// app (src/cli), so the app, the terminal and Homebrew can't disagree; this only runs it.
import Foundation

struct LocalService {
    let home: Home
    private let command = Bundle.main.resourceURL!.appendingPathComponent("igor/bin/igor")

    init(home: Home) { self.home = home }

    /// `insist`: the person said so. Otherwise an igor that is already running, however, is as good.
    func start(insist: Bool, _ done: @escaping (LocalState) -> Void) { read(["start", "--json"] + (insist ? [] : ["--if-needed"]), done) }

    func state(_ done: @escaping (LocalState) -> Void) { read(["status", "--json"], done) }

    /// igor and its computer. With what went wrong, or nil.
    func stop(_ done: @escaping (String?) -> Void) {
        run(["stop"]) { done($0 == 0 ? nil : String(decoding: $2, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)) }
    }

    private func read(_ arguments: [String], _ done: @escaping (LocalState) -> Void) {
        run(arguments) { _, out, error in
            done((try? JSONDecoder().decode(LocalState.self, from: out)) ?? LocalState(state: .failing, detail: "igor's own files can't be run. Download igor again.", log: String(decoding: error, as: UTF8.self)))
        }
    }

    private func run(_ arguments: [String], _ done: @escaping (Int32, Data, Data) -> Void) {
        let p = Process(), out = Pipe(), error = Pipe()
        p.executableURL = command
        p.arguments = arguments
        p.environment = commandEnvironment(ProcessInfo.processInfo.environment, home: home)
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = out
        p.standardError = error
        DispatchQueue.global(qos: .userInitiated).async {
            do { try p.run() } catch {
                return DispatchQueue.main.async { done(-1, Data(), Data(error.localizedDescription.utf8)) }
            }
            let text = out.fileHandleForReading.readDataToEndOfFile()
            let problem = error.fileHandleForReading.readDataToEndOfFile()
            p.waitUntilExit()
            DispatchQueue.main.async { done(p.terminationStatus, text, problem) }
        }
    }
}
