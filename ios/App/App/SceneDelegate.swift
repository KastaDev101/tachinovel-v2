import Capacitor
import UIKit

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = MainViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
        for context in connectionOptions.urlContexts { DeepLinks.open(context.url) }
        // Started from the app icon's long-press menu (DeveloperOptions.swift: "Voice Speed Test").
        if let item = connectionOptions.shortcutItem { LaunchActions.perform(item) }
        // Started by a tap on an update notification (BackgroundRefresh.swift): that section's Library, New Chapters on.
        if let response = connectionOptions.notificationResponse { UpdateNotices.open(response) }
    }

    /// The app icon's long-press menu while the app was running.
    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem,
                     completionHandler: @escaping (Bool) -> Void) {
        completionHandler(LaunchActions.perform(shortcutItem))
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        for context in URLContexts { DeepLinks.open(context.url) }
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }

    /// While a gallery screen is open, the app switcher shows a blur (PrivacyShield.swift).
    func sceneWillResignActive(_ scene: UIScene) {
        PrivacyCover.shared.show(in: window)
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        PrivacyCover.shared.hide()
    }
}

/// tachinovel://open?plugin=<id>&novel=<path>[&chapter=<path>] (widget, Shortcuts, notifications) →
/// the core's `app.openLink`, which emits v1's `app.deepLink` event to the UI.
/// A .tnmodel opened with "Open in TachiNovel" (Files, share sheet) is Nephis's trained voice (NephisModelPack.swift).
/// tachinovel://update-source?url=<the PC's update manifest> (tools/ota-lan.ts) → the core's `ota.setSource`, which asks
/// the owner first and accepts only a home-network address (src/core/ota/lan.ts).
enum DeepLinks {
    static func open(_ url: URL) {
        if NephisModelPack.handles(url) { return NephisModelPack.open(url) }
        // tachinovel://live?host=…&code=… from the PC's QR code (npm run dev:phone): Live Reload pairing.
        if LiveReload.handles(url) { return LiveReload.openLink(url) }
        if url.scheme == "tachinovel" && url.host == "update-source" {
            let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            guard let source = items.first(where: { $0.name == "url" })?.value, !source.isEmpty else { return }
            CoreHost.shared.request("ota.setSource", args: ["url": source])
            return
        }
        // tachinovel://vault?url=<home server>&code=<one-time code> (the homelab app's QR / link) → the core's
        // `vault.pair`, which asks the owner first and accepts only a tailnet or home-network address (src/core/vault/url.ts).
        if url.scheme == "tachinovel" && url.host == "vault" {
            let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            guard let server = items.first(where: { $0.name == "url" })?.value, !server.isEmpty,
                  let code = items.first(where: { $0.name == "code" })?.value, !code.isEmpty else { return }
            CoreHost.shared.request("vault.pairLink", args: ["url": server, "code": code])
            return
        }
        guard url.scheme == "tachinovel", let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return }
        var args: [String: Any] = [:]
        for item in items {
            switch item.name {
            case "plugin": args["pluginId"] = item.value
            case "novel": args["novelPath"] = item.value
            case "chapter": args["chapterPath"] = item.value
            default: break
            }
        }
        guard args["pluginId"] != nil, args["novelPath"] != nil else { return }
        CoreHost.shared.request("app.openLink", args: args)
    }
}
