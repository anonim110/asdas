import UIKit
import Capacitor

/// Touches always go to the web view underneath: the glass is only drawn here,
/// the HTML button below it still receives taps, holds and long presses.
final class GlassPassthroughView: UIView {
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? { nil }
}

/// One system glass control drawn over a web button.
final class GlassItemView: UIView {
    let effectView: UIVisualEffectView
    private let iconView = UIImageView()
    private let avatarView = UIImageView()
    private let titleLabel = UILabel()
    private let subtitleLabel = UILabel()
    private var imageUrl: String?
    private var shape = "circle"

    override init(frame: CGRect) {
        if #available(iOS 26.0, *) {
            effectView = UIVisualEffectView(effect: UIGlassEffect(style: .regular))
        } else {
            effectView = UIVisualEffectView(effect: UIBlurEffect(style: .systemThinMaterial))
        }
        super.init(frame: frame)
        isUserInteractionEnabled = false
        effectView.frame = bounds
        effectView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        effectView.clipsToBounds = true
        addSubview(effectView)
        layer.shadowColor = UIColor.black.cgColor
        layer.shadowOpacity = 0.18
        layer.shadowRadius = 10
        layer.shadowOffset = CGSize(width: 0, height: 4)

        iconView.contentMode = .center
        avatarView.contentMode = .scaleAspectFill
        avatarView.clipsToBounds = true
        avatarView.backgroundColor = UIColor.secondarySystemFill
        titleLabel.font = .systemFont(ofSize: 16, weight: .bold)
        titleLabel.textColor = .label
        subtitleLabel.font = .systemFont(ofSize: 12, weight: .medium)
        subtitleLabel.textColor = .secondaryLabel
        [iconView, avatarView, titleLabel, subtitleLabel].forEach { effectView.contentView.addSubview($0) }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func apply(_ item: [String: Any]) {
        shape = item["shape"] as? String ?? "circle"
        let tint = item["tint"] as? String ?? "clear"
        var tintColor: UIColor?
        var foreground: UIColor = .label
        switch tint {
        case "brand", "danger":
            tintColor = UIColor(red: 0.77, green: 0.26, blue: 0.21, alpha: 1)
            foreground = .white
        case "accept":
            tintColor = .systemGreen
            foreground = .white
        case "toggled":
            tintColor = .white
            foreground = .black
        case "dark":
            foreground = .white
        default:
            break
        }
        if #available(iOS 26.0, *) {
            let glass = UIGlassEffect(style: .regular)
            glass.tintColor = tintColor
            effectView.effect = glass
        } else {
            effectView.backgroundColor = tintColor?.withAlphaComponent(0.85)
        }

        let symbol = item["symbol"] as? String
        let size = (item["symbolSize"] as? NSNumber)?.doubleValue ?? 17
        if let symbol = symbol, !symbol.isEmpty {
            let config = UIImage.SymbolConfiguration(pointSize: CGFloat(size), weight: .semibold)
            iconView.image = UIImage(systemName: symbol, withConfiguration: config)
            iconView.isHidden = false
        } else {
            iconView.image = nil
            iconView.isHidden = true
        }
        iconView.tintColor = foreground

        titleLabel.text = item["title"] as? String
        subtitleLabel.text = item["subtitle"] as? String
        titleLabel.isHidden = titleLabel.text?.isEmpty ?? true
        subtitleLabel.isHidden = subtitleLabel.text?.isEmpty ?? true
        let darkText = tint == "dark" || tint == "brand" || tint == "danger" || tint == "accept"
        titleLabel.textColor = darkText ? .white : .label
        subtitleLabel.textColor = darkText ? UIColor.white.withAlphaComponent(0.75) : .secondaryLabel

        let url = item["imageUrl"] as? String
        avatarView.isHidden = url == nil || url!.isEmpty
        if url != imageUrl {
            imageUrl = url
            avatarView.image = nil
            if let url = url, let parsed = URL(string: url) {
                URLSession.shared.dataTask(with: parsed) { [weak self] data, _, _ in
                    guard let data = data, let image = UIImage(data: data) else { return }
                    DispatchQueue.main.async {
                        if self?.imageUrl == url { self?.avatarView.image = image }
                    }
                }.resume()
            }
        }
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let h = bounds.height
        let radius = shape == "rounded" ? min(22, h / 2) : h / 2
        effectView.layer.cornerRadius = radius
        effectView.layer.cornerCurve = .continuous
        layer.shadowPath = UIBezierPath(roundedRect: bounds, cornerRadius: radius).cgPath

        let hasText = !titleLabel.isHidden
        if hasText {
            // Pill: [avatar] title / subtitle
            var x: CGFloat = 6
            if !avatarView.isHidden {
                let s = h - 12
                avatarView.frame = CGRect(x: 6, y: 6, width: s, height: s)
                avatarView.layer.cornerRadius = s / 2
                x = 6 + s + 10
            } else if !iconView.isHidden {
                iconView.frame = CGRect(x: 8, y: 0, width: h - 8, height: h)
                x = h + 4
            }
            let w = max(0, bounds.width - x - 14)
            if subtitleLabel.isHidden {
                titleLabel.frame = CGRect(x: x, y: 0, width: w, height: h)
            } else {
                titleLabel.frame = CGRect(x: x, y: h / 2 - 19, width: w, height: 20)
                subtitleLabel.frame = CGRect(x: x, y: h / 2 + 1, width: w, height: 16)
            }
        } else {
            avatarView.frame = bounds.insetBy(dx: 4, dy: 4)
            avatarView.layer.cornerRadius = avatarView.bounds.height / 2
            iconView.frame = bounds
        }
    }
}

/// Draws real iOS glass controls (UIGlassEffect on iOS 26+) over web buttons
/// marked with data-glass. JS reports their positions; see src/lib/nativeGlass.ts.
@objc(GlassOverlayPlugin)
public class GlassOverlayPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "GlassOverlayPlugin"
    public let jsName = "GlassOverlay"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "sync", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "press", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "info", returnType: CAPPluginReturnPromise),
    ]

    private var container: GlassPassthroughView?
    private var views: [String: GlassItemView] = [:]

    private func host() -> GlassPassthroughView? {
        if let container = container, container.superview != nil { return container }
        guard let root = MurmurTabBarController.shared?.view ?? bridge?.viewController?.view else { return nil }
        let view = GlassPassthroughView(frame: root.bounds)
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.backgroundColor = .clear
        root.addSubview(view)
        if let bar = MurmurTabBarController.shared?.tabBar { root.bringSubviewToFront(bar) }
        container = view
        return view
    }

    @objc func info(_ call: CAPPluginCall) {
        if #available(iOS 26.0, *) {
            call.resolve(["liquidGlass": true])
        } else {
            call.resolve(["liquidGlass": false])
        }
    }

    @objc func sync(_ call: CAPPluginCall) {
        let items = call.getArray("items", JSObject.self) ?? []
        DispatchQueue.main.async {
            guard let host = self.host() else {
                call.resolve()
                return
            }
            // Web view origin in the host's coordinates (it may not start at 0,0).
            let web = self.bridge?.webView
            let origin = web.map { $0.convert(CGPoint.zero, to: host) } ?? .zero
            var seen = Set<String>()
            for item in items {
                guard let id = item["id"] as? String else { continue }
                func num(_ k: String) -> CGFloat { CGFloat((item[k] as? NSNumber)?.doubleValue ?? 0) }
                let frame = CGRect(x: origin.x + num("x"), y: origin.y + num("y"), width: num("w"), height: num("h"))
                guard frame.width > 1, frame.height > 1 else { continue }
                seen.insert(id)
                let view: GlassItemView
                if let existing = self.views[id] {
                    view = existing
                    if existing.frame != frame {
                        UIView.animate(withDuration: 0.18, delay: 0, options: [.beginFromCurrentState, .curveEaseOut]) {
                            existing.frame = frame
                        }
                    }
                } else {
                    view = GlassItemView(frame: frame)
                    view.alpha = 0
                    host.addSubview(view)
                    self.views[id] = view
                    UIView.animate(withDuration: 0.2) { view.alpha = 1 }
                }
                var dict: [String: Any] = [:]
                for (k, v) in item { dict[k] = v }
                view.apply(dict)
            }
            for (id, view) in self.views where !seen.contains(id) {
                self.views.removeValue(forKey: id)
                UIView.animate(withDuration: 0.15, animations: { view.alpha = 0 }) { _ in view.removeFromSuperview() }
            }
            call.resolve()
        }
    }

    /// Finger down/up on a web button: give the glass the iOS press response.
    @objc func press(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        let down = call.getBool("down") ?? false
        DispatchQueue.main.async {
            guard let view = self.views[id] else {
                call.resolve()
                return
            }
            UIView.animate(withDuration: down ? 0.12 : 0.35, delay: 0, usingSpringWithDamping: down ? 1 : 0.55,
                           initialSpringVelocity: 0, options: [.beginFromCurrentState, .allowUserInteraction]) {
                view.transform = down ? CGAffineTransform(scaleX: 1.12, y: 1.12) : .identity
            }
            if down { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
            call.resolve()
        }
    }
}
