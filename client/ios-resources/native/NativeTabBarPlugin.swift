import Foundation
import Capacitor

/// JavaScript bridge for the native tab bar (see MurmurTabBarController).
/// JS: configure({ items: [{ id, title, icon, badge, search }], selected }) → { height }
///     select({ id }), setBadges({ badges: { id: count } }), setHidden({ hidden }) → { height }
/// Event "select": { id, reselect }
@objc(NativeTabBarPlugin)
public class NativeTabBarPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NativeTabBarPlugin"
    public let jsName = "NativeTabBar"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "configure", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "select", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setBadges", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setHidden", returnType: CAPPluginReturnPromise),
    ]

    override public func load() {
        DispatchQueue.main.async {
            MurmurTabBarController.shared?.onSelect = { [weak self] id, reselect in
                self?.notifyListeners("select", data: ["id": id, "reselect": reselect])
            }
        }
    }

    private static func int(_ value: JSValue?) -> Int {
        if let n = value as? NSNumber { return n.intValue }
        if let i = value as? Int { return i }
        if let d = value as? Double { return Int(d) }
        return 0
    }

    @objc func configure(_ call: CAPPluginCall) {
        let raw = call.getArray("items", JSObject.self) ?? []
        let specs = raw.map { item in
            NativeTabSpec(
                id: item["id"] as? String ?? "",
                title: item["title"] as? String ?? "",
                icon: item["icon"] as? String ?? "circle",
                badge: NativeTabBarPlugin.int(item["badge"]),
                isSearch: (item["search"] as? Bool) ?? false
            )
        }
        let selected = call.getString("selected")
        DispatchQueue.main.async {
            guard let controller = MurmurTabBarController.shared else {
                call.unavailable("Native tab bar is not available")
                return
            }
            controller.configure(specs, selected: selected)
            call.resolve(["height": controller.barHeight()])
        }
    }

    @objc func select(_ call: CAPPluginCall) {
        let id = call.getString("id")
        DispatchQueue.main.async {
            MurmurTabBarController.shared?.select(id: id)
            call.resolve()
        }
    }

    @objc func setBadges(_ call: CAPPluginCall) {
        let raw = call.getObject("badges") ?? [:]
        var badges: [String: Int] = [:]
        for (key, value) in raw { badges[key] = NativeTabBarPlugin.int(value) }
        DispatchQueue.main.async {
            MurmurTabBarController.shared?.setBadges(badges)
            call.resolve()
        }
    }

    @objc func setHidden(_ call: CAPPluginCall) {
        let hidden = call.getBool("hidden") ?? false
        DispatchQueue.main.async {
            guard let controller = MurmurTabBarController.shared else {
                call.resolve(["height": 0])
                return
            }
            controller.setBarHidden(hidden, animated: true)
            call.resolve(["height": hidden ? 0 : controller.barHeight()])
        }
    }
}
