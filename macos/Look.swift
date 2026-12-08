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

/// The mark, which can draw itself: the splash. The web app's `.splash` (src/web/styles.css) has the same numbers.
final class LogoView: NSView {
    private let tile = CALayer(), ring = CAShapeLayer(), dot = CAShapeLayer()
    private var isDone = Date.distantPast
    /// seconds until the mark is complete
    var splashLeft: TimeInterval { max(0, isDone.timeIntervalSinceNow) }

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        ring.lineCap = .round
        ring.fillColor = nil
        for part in [tile, ring, dot] { layer?.addSublayer(part) }
        arrange()
    }
    required init?(coder: NSCoder) { fatalError() }

    /// the page's, which has the same mark
    var zoom: CGFloat = 1 {
        didSet {
            guard zoom != oldValue else { return }
            arrange()
            invalidateIntrinsicContentSize()
        }
    }

    private func arrange() {
        CATransaction.setDisableActions(true)
        let size = intrinsicContentSize.width, unit = size / 64, middle = CGPoint(x: size / 2, y: size / 2)
        tile.frame = CGRect(x: 0, y: 0, width: size, height: size)
        tile.cornerRadius = 18 * unit
        let circle = CGMutablePath()
        circle.addArc(center: CGPoint.zero, radius: 13 * unit, startAngle: .pi / 2, endAngle: -1.5 * .pi, clockwise: true)
        ring.path = circle
        ring.lineWidth = 5 * unit
        dot.path = CGPath(ellipseIn: CGRect.zero.insetBy(dx: -4.5 * unit, dy: -4.5 * unit), transform: nil)
        for part in [ring, dot] { part.position = middle }
    }

    override var intrinsicContentSize: NSSize { NSSize(width: 40 * zoom, height: 40 * zoom) }
    override var wantsUpdateLayer: Bool { true }
    override func updateLayer() {
        CATransaction.setDisableActions(true)
        tile.backgroundColor = NSColor.mark.cgColor
        ring.strokeColor = NSColor.brand.cgColor
        dot.fillColor = NSColor.page.cgColor
    }
    override func viewDidChangeBackingProperties() {
        for part in [tile, ring, dot] { part.contentsScale = window?.backingScaleFactor ?? 2 }
    }

    private var isCalm: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }
    private let easeOut = CAMediaTimingFunction(controlPoints: 0, 0, 0.58, 1)

    /// Once, when the window opens. `draws`: there's time for it. Otherwise the page may take over any moment, so the mark is
    /// complete from the start and only fades in.
    func splash(draws: Bool) {
        let draws = draws && !isCalm
        isDone = Date() + (draws ? 1.2 : 0.3)
        if !draws { return animate(layer!, "opacity", from: 0, 0, 0.3, easeOut) }
        animate(tile, "opacity", from: 0, 0, 0.3, easeOut)
        animate(ring, "strokeEnd", from: 0, 0.15, 0.95, CAMediaTimingFunction(controlPoints: 0.3, 0.1, 0.2, 1))
        let settle = CAMediaTimingFunction(controlPoints: 0.2, 0.8, 0.2, 1)
        animate(dot, "opacity", from: 0, 0.7, 1.1, settle)
        animate(dot, "transform.scale", from: 0.5, 0.7, 1.1, settle)
    }

    /// Barely, while something takes long
    var breathes = false {
        didSet {
            guard breathes != oldValue else { return }
            ring.removeAnimation(forKey: "breath")
            if !breathes || isCalm { return }
            let breath = CABasicAnimation(keyPath: "opacity")
            (breath.fromValue, breath.toValue) = (1, 0.6)
            breath.duration = 1.8
            breath.autoreverses = true
            breath.repeatCount = .infinity
            breath.beginTime = ring.convertTime(CACurrentMediaTime(), from: nil) + 1.8
            breath.timingFunction = CAMediaTimingFunction(controlPoints: 0.42, 0, 0.58, 1)
            // it waits behind a window that is closed or on another desktop, too
            breath.isRemovedOnCompletion = false
            ring.add(breath, forKey: "breath")
        }
    }

    private func animate(_ part: CALayer, _ what: String, from: Double, _ start: Double, _ end: Double, _ curve: CAMediaTimingFunction) {
        let animation = CABasicAnimation(keyPath: what)
        animation.fromValue = from
        animation.beginTime = part.convertTime(CACurrentMediaTime(), from: nil) + start
        animation.duration = end - start
        animation.timingFunction = curve
        animation.fillMode = .backwards
        part.add(animation, forKey: what)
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
    /// may have an address in it, which can be long
    private let title = NSTextField(wrappingLabelWithString: "")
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
        title.alignment = .center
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
            title.widthAnchor.constraint(lessThanOrEqualToConstant: 460), detail.widthAnchor.constraint(lessThanOrEqualToConstant: 460),
            logWidth, logBox.heightAnchor.constraint(equalToConstant: 220),
        ])
        wait(nil)
    }
    required init?(coder: NSCoder) { fatalError() }

    /// there's no page to say which parts move the window: all of it does
    override func mouseDown(with event: NSEvent) {
        if event.clickCount == 2, let window, window.frame.height - event.locationInWindow.y < 52 { return doubleClickTitleBar(of: window) }
        window?.performDrag(with: event)
    }

    override var wantsUpdateLayer: Bool { true }
    override func updateLayer() { layer?.backgroundColor = NSColor.page.cgColor }

    var zoom: CGFloat { get { logo.zoom } set { logo.zoom = newValue } }
    func splash(draws: Bool) { logo.splash(draws: draws) }
    var splashLeft: TimeInterval { logo.splashLeft }

    /// it has nothing to tell, and nothing to press
    var isWaiting: Bool { logo.breathes }

    /// Just the logo at first: most starts are over before there's anything to read. Nil: there isn't.
    func wait(_ text: String?, after seconds: TimeInterval = 1.5) {
        show(title: "", detail: text ?? "", log: "", buttons: [])
        logo.breathes = true
        allInTheMiddle.isActive = false
        logoInTheMiddle.isActive = true
        if text == nil { return }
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
        logo.breathes = false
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
