// The few things the app draws itself, in the web app's colors (src/web/styles.css), so the window looks
// the same before igor answers and after.
import AppKit

extension NSColor {
    static func themed(_ light: Int, _ dark: Int) -> NSColor {
        func rgb(_ hex: Int) -> NSColor {
            NSColor(srgbRed: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1)
        }
        return NSColor(name: nil) { $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? rgb(dark) : rgb(light) }
    }
    static let page = themed(0xfafaf9, 0x131311)
    static let screenFrame = themed(0x0e0e0e, 0x0e0e0e)
    static let ink = themed(0x1c1a18, 0xe9e8e5)
    static let quietInk = themed(0x6c6863, 0x9b9893)
    static let brand = themed(0xc56a3e, 0xe08d5d)
    static let card = themed(0xffffff, 0x1b1a18)
    static let line = themed(0xd3d0cc, 0x3a3936)
    static let mark = themed(0x201f1d, 0xe9e8e5)
}

/// igor's mark: a ring with a dot (src/web/components/shell/logo.tsx), drawn on a 64-point grid.
private func drawRing(in rect: NSRect, radius: CGFloat, width: CGFloat, dot: CGFloat, ring: NSColor, center: NSColor) {
    let scale = rect.width / 64, middle = NSPoint(x: rect.midX, y: rect.midY)
    let path = NSBezierPath()
    path.appendArc(withCenter: middle, radius: radius * scale, startAngle: 0, endAngle: 360)
    path.lineWidth = width * scale
    ring.setStroke()
    path.stroke()
    center.setFill()
    NSBezierPath(ovalIn: NSRect(x: middle.x, y: middle.y, width: 0, height: 0).insetBy(dx: -dot * scale, dy: -dot * scale)).fill()
}

final class LogoView: NSView {
    override var intrinsicContentSize: NSSize { NSSize(width: 40, height: 40) }
    override func draw(_ dirtyRect: NSRect) {
        let corner = 18 * bounds.width / 64
        NSColor.mark.setFill()
        NSBezierPath(roundedRect: bounds, xRadius: corner, yRadius: corner).fill()
        drawRing(in: bounds, radius: 13, width: 5, dot: 4.5, ring: .brand, center: .page)
    }
}

/// `news`: with a dot in the corner
func menuBarIcon(news: Bool) -> NSImage {
    let image = NSImage(size: NSSize(width: 18, height: 18), flipped: false) { rect in
        drawRing(in: rect, radius: 22, width: 6.5, dot: 7, ring: .black, center: .black)
        guard news, let context = NSGraphicsContext.current?.cgContext else { return true }
        let dot = NSRect(x: 11.5, y: 11.5, width: 6, height: 6)
        context.setBlendMode(.clear)
        context.fillEllipse(in: dot.insetBy(dx: -1.5, dy: -1.5))
        context.setBlendMode(.normal)
        context.fillEllipse(in: dot)
        return true
    }
    image.isTemplate = true
    image.accessibilityDescription = news ? "igor, with news" : "igor"
    return image
}

/// The web app's button (src/web/components/ui/button.tsx): the first one filled, the others outlined.
final class PillButton: NSButton {
    var isFirst = false {
        didSet {
            keyEquivalent = isFirst ? "\r" : ""
            attributedTitle = NSAttributedString(string: title, attributes: [.font: NSFont.systemFont(ofSize: 14, weight: .medium), .foregroundColor: isFirst ? NSColor.page : .ink])
        }
    }
    convenience init(_ title: String, _ target: AnyObject, _ action: Selector) {
        self.init(title: title, target: target, action: action)
        isBordered = false
        wantsLayer = true
    }
    override var intrinsicContentSize: NSSize { NSSize(width: super.intrinsicContentSize.width + 32, height: 36) }
    override var focusRingMaskBounds: NSRect { bounds }
    override func drawFocusRingMask() { NSBezierPath(roundedRect: bounds, xRadius: 18, yRadius: 18).fill() }
    override var isHighlighted: Bool { didSet { alphaValue = isHighlighted ? 0.8 : 1 } }
    override func viewDidChangeEffectiveAppearance() { needsDisplay = true }
    override func draw(_ dirtyRect: NSRect) {
        let pill = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 17.5, yRadius: 17.5)
        (isFirst ? NSColor.ink : .card).setFill()
        pill.fill()
        if !isFirst {
            NSColor.line.setStroke()
            pill.stroke()
        }
        super.draw(dirtyRect)
    }
}

/// What covers the page while igor starts, and when it can't.
final class CoverView: NSView {
    private let logo = LogoView()
    private let title = NSTextField(labelWithString: "")
    private let detail = NSTextField(wrappingLabelWithString: "")
    private let spinner = NSProgressIndicator()
    private let log = NSTextView()
    private let logBox = NSScrollView()
    private let buttons = NSStackView()
    private var late: DispatchWorkItem?
    /// While it waits the logo is where the web app has its own when it starts, so one becomes the other.
    private lazy var logoInTheMiddle = logo.centerYAnchor.constraint(equalTo: centerYAnchor)
    private lazy var allInTheMiddle = logo.superview!.centerYAnchor.constraint(equalTo: centerYAnchor)

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        title.font = .systemFont(ofSize: 17, weight: .semibold)
        title.textColor = .ink
        detail.font = .systemFont(ofSize: 13.5)
        detail.textColor = .quietInk
        detail.alignment = .center
        spinner.style = .spinning
        spinner.controlSize = .small
        log.isEditable = false
        log.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        log.textContainerInset = NSSize(width: 8, height: 8)
        log.autoresizingMask = [.width]
        log.backgroundColor = .card
        log.textColor = .ink
        logBox.documentView = log
        logBox.hasVerticalScroller = true
        logBox.borderType = .noBorder
        logBox.wantsLayer = true
        logBox.layer?.cornerRadius = 12
        buttons.spacing = 10

        let column = NSStackView(views: [logo, title, spinner, detail, logBox, buttons])
        column.orientation = .vertical
        column.spacing = 14
        column.setCustomSpacing(20, after: logo)
        column.setCustomSpacing(6, after: title)
        for view in [detail, logBox] { column.setCustomSpacing(20, after: view) }
        column.translatesAutoresizingMaskIntoConstraints = false
        addSubview(column)
        let logWidth = logBox.widthAnchor.constraint(equalToConstant: 640)
        // less than the window has to say about its own size
        logWidth.priority = .dragThatCannotResizeWindow
        NSLayoutConstraint.activate([
            column.centerXAnchor.constraint(equalTo: centerXAnchor),
            column.widthAnchor.constraint(lessThanOrEqualTo: widthAnchor, constant: -48),
            detail.widthAnchor.constraint(lessThanOrEqualToConstant: 460),
            logWidth, logBox.heightAnchor.constraint(equalToConstant: 220),
        ])
        wait("Starting igor…")
    }
    required init?(coder: NSCoder) { fatalError() }

    /// there's no page to say which parts move the window: all of it does
    override func mouseDown(with event: NSEvent) {
        if event.clickCount == 2, let window, window.frame.height - event.locationInWindow.y < 52 { return doubleClickTitleBar(of: window) }
        window?.performDrag(with: event)
    }

    override var wantsUpdateLayer: Bool { true }
    override func updateLayer() { layer?.backgroundColor = NSColor.page.cgColor }

    /// Just the logo at first: most starts are over before there's anything to read.
    func wait(_ text: String, after seconds: TimeInterval = 1.5) {
        show(title: "", detail: text, log: "", buttons: [])
        allInTheMiddle.isActive = false
        logoInTheMiddle.isActive = true
        spinner.isHidden = false
        for view in [spinner, detail] { view.alphaValue = 0 }
        let show = DispatchWorkItem { [self] in
            spinner.startAnimation(nil)
            for view in [spinner, detail] { view.animator().alphaValue = 1 }
        }
        late = show
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: show)
    }

    func show(title: String, detail: String, log text: String, buttons: [PillButton]) {
        late?.cancel()
        logoInTheMiddle.isActive = false
        allInTheMiddle.isActive = true
        spinner.stopAnimation(nil)
        spinner.isHidden = true
        self.title.stringValue = title
        self.title.isHidden = title.isEmpty
        self.detail.stringValue = detail
        self.detail.isHidden = detail.isEmpty
        self.detail.alphaValue = 1
        log.string = text
        logBox.isHidden = text.isEmpty
        log.scrollToEndOfDocument(nil)
        for (i, button) in buttons.enumerated() { button.isFirst = i == 0 }
        self.buttons.setViews(buttons, in: .center)
        self.buttons.isHidden = buttons.isEmpty
    }
}
