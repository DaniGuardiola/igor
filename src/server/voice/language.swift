import Foundation
import NaturalLanguage

// No text leaves the process. Zero means keep the current language.
@_cdecl("igor_language")
public func language(_ bytes: UnsafePointer<CChar>) -> Int32 {
    autoreleasepool {
        let text = String(cString: bytes)
        let words = text.split(whereSeparator: { !$0.isLetter })
        guard words.count >= 3, !words.allSatisfy({ $0.first!.isUppercase }) else { return 0 }
        let detector = NLLanguageRecognizer()
        detector.processString(text)
        let scores = detector.languageHypotheses(withMaximum: 50)
        let en = scores[.english] ?? 0, es = scores[.spanish] ?? 0
        guard max(en, es) > 0.1, max(en, es) >= 0.8 * (en + es) else { return 0 }
        return es > en ? 2 : 1
    }
}

@_cdecl("igor_spanish_number")
public func spanishNumber(_ value: Double, _ output: UnsafeMutablePointer<CChar>, _ capacity: Int32) -> Int32 {
    autoreleasepool {
        let formatter = NumberFormatter()
        formatter.locale = Locale(identifier: "es_ES")
        formatter.numberStyle = .spellOut
        guard let text = formatter.string(from: NSNumber(value: value)) else { return 0 }
        let bytes = text.utf8CString
        guard bytes.count <= capacity else { return 0 }
        bytes.withUnsafeBufferPointer { output.update(from: $0.baseAddress!, count: bytes.count) }
        return Int32(bytes.count - 1)
    }
}
