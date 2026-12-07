import UIKit
import Capacitor

/// The Capacitor web view controller, with Murmur's native plugins registered.
final class MurmurBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(NativeTabBarPlugin())
        bridge?.registerPluginInstance(GlassOverlayPlugin())
    }
}

/// One tab as described by the web app.
struct NativeTabSpec {
    let id: String
    let title: String
    let icon: String
    let badge: Int
    let isSearch: Bool
}

/// Root of the iOS app: a real system UITabBarController (Liquid Glass on
/// iOS 26+, with the draggable selection lens and the separate search
/// circle). There is a single Capacitor web view; it is moved into whichever
/// tab is selected and the web app routes to the matching page.
final class MurmurTabBarController: UITabBarController, UITabBarControllerDelegate {
    static weak var shared: MurmurTabBarController?

    let bridgeVC = MurmurBridgeViewController(nibName: nil, bundle: nil)
    private(set) var tabIds: [String] = []
    /// (tab id, true when the already-selected tab was tapped again)
    var onSelect: ((String, Bool) -> Void)?
    private var lastSelectedIndex: Int = -1

    override func viewDidLoad() {
        super.viewDidLoad()
        MurmurTabBarController.shared = self
        delegate = self
        view.backgroundColor = .systemBackground

        addChild(bridgeVC)
        // Until the web app sends its tabs, show the web view on its own.
        let holder = MurmurTabBarController.makeHolder()
        viewControllers = [holder]
        host(in: holder)
        bridgeVC.didMove(toParent: self)
        setBarHidden(true, animated: false)
    }

    static func makeHolder() -> UIViewController {
        let vc = UIViewController()
        vc.view.backgroundColor = .clear
        return vc
    }

    /// Moves the shared web view into the given tab's view (full screen, under the bar).
    func host(in vc: UIViewController) {
        guard let web = bridgeVC.view else { return }
        if web.superview === vc.view { return }
        web.removeFromSuperview()
        web.translatesAutoresizingMaskIntoConstraints = false
        vc.view.addSubview(web)
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: vc.view.topAnchor),
            web.bottomAnchor.constraint(equalTo: vc.view.bottomAnchor),
            web.leadingAnchor.constraint(equalTo: vc.view.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: vc.view.trailingAnchor),
        ])
    }

    private func hostSelected() {
        if let vc = selectedViewController { host(in: vc) }
    }

    // MARK: - Configuration from JavaScript

    func configure(_ specs: [NativeTabSpec], selected: String?) {
        tabIds = specs.map { $0.id }
        if #available(iOS 18.0, *) {
            let newTabs: [UITab] = specs.map { spec in
                let provider: (UITab) -> UIViewController = { _ in MurmurTabBarController.makeHolder() }
                let tab: UITab
                if spec.isSearch {
                    tab = UISearchTab(viewControllerProvider: provider)
                    tab.title = spec.title
                } else {
                    tab = UITab(title: spec.title, image: UIImage(systemName: spec.icon), identifier: spec.id, viewControllerProvider: provider)
                }
                tab.badgeValue = MurmurTabBarController.badgeText(spec.badge)
                return tab
            }
            setTabs(newTabs, animated: false)
        } else {
            viewControllers = specs.enumerated().map { index, spec in
                let vc = MurmurTabBarController.makeHolder()
                let item = UITabBarItem(title: spec.title, image: UIImage(systemName: spec.icon), tag: index)
                item.badgeValue = MurmurTabBarController.badgeText(spec.badge)
                vc.tabBarItem = item
                return vc
            }
        }
        select(id: selected)
        setBarHidden(false, animated: false)
    }

    func select(id: String?) {
        guard let id = id, let index = tabIds.firstIndex(of: id) else {
            hostSelected()
            return
        }
        if #available(iOS 18.0, *) {
            if index < tabs.count { selectedTab = tabs[index] }
        } else {
            selectedIndex = index
        }
        lastSelectedIndex = index
        hostSelected()
    }

    func setBadges(_ badges: [String: Int]) {
        for (id, count) in badges {
            guard let index = tabIds.firstIndex(of: id) else { continue }
            let text = MurmurTabBarController.badgeText(count)
            if #available(iOS 18.0, *) {
                if index < tabs.count { tabs[index].badgeValue = text }
            } else if let vcs = viewControllers, index < vcs.count {
                vcs[index].tabBarItem.badgeValue = text
            }
        }
    }

    func setBarHidden(_ hidden: Bool, animated: Bool) {
        if #available(iOS 18.0, *) {
            setTabBarHidden(hidden, animated: animated)
        } else {
            tabBar.isHidden = hidden
        }
    }

    /// Space the bar covers at the bottom of the screen (for the web page's padding).
    func barHeight() -> CGFloat {
        view.layoutIfNeeded()
        if tabBar.isHidden { return 0 }
        return max(0, view.bounds.height - tabBar.frame.minY)
    }

    static func badgeText(_ count: Int) -> String? {
        if count <= 0 { return nil }
        return count > 99 ? "99+" : String(count)
    }

    // MARK: - User taps

    private func userSelected(index: Int) {
        guard index >= 0, index < tabIds.count else { return }
        let reselect = index == lastSelectedIndex
        lastSelectedIndex = index
        hostSelected()
        UISelectionFeedbackGenerator().selectionChanged()
        onSelect?(tabIds[index], reselect)
    }

    @available(iOS 18.0, *)
    func tabBarController(_ tabBarController: UITabBarController, shouldSelectTab tab: UITab) -> Bool {
        // Tapping the tab that is already open = "scroll to top / refresh".
        if tab == selectedTab, let index = tabs.firstIndex(of: tab) {
            userSelected(index: index)
        }
        return true
    }

    @available(iOS 18.0, *)
    func tabBarController(_ tabBarController: UITabBarController, didSelectTab selectedTab: UITab, previousTab: UITab?) {
        guard let index = tabs.firstIndex(of: selectedTab), index != lastSelectedIndex else { return }
        userSelected(index: index)
    }

    func tabBarController(_ tabBarController: UITabBarController, didSelect viewController: UIViewController) {
        if #available(iOS 18.0, *) { return } // handled by the UITab callbacks above
        userSelected(index: selectedIndex)
    }
}
