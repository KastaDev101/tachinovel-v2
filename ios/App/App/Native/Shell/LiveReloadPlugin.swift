//
//  LiveReloadPlugin.swift — the Capacitor plugin "LiveReload" (Settings › Developer › Live Reload,
//  src/ui/native/live-reload.ts), the "LIVE" badge and banners over the app, the page reload when the PC has a new
//  build, and the pairing link in the PC's QR code (tachinovel://live?host=…&code=…, DeepLinks). LiveReload.swift
//  has the rules and the state.
//

@preconcurrency import Capacitor
import Foundation
import UIKit

/// JS: `LiveReload` (src/ui/native/live-reload.ts).
public class LiveReloadPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LiveReloadPlugin"
    public let jsName = "LiveReload"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "state", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "configure", returnType: CAPPluginReturnPromise),
    ]

    override public func load() {
        NotificationCenter.default.addObserver(self, selector: #selector(stateChanged), name: LiveReload.changed, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(reloadPage), name: LiveReload.reloadPage, object: nil)
        // A running PC build shows its badge now; a launch that couldn't reach the PC says so once the page is up.
        stateChanged()
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { NotificationCenter.default.post(name: LiveReload.changed, object: nil) }
    }

    @objc private func stateChanged() {
        guard Thread.isMainThread else { return }
        // Capture the bridge, not self: a CAPPlugin isn't Sendable, so sending self into the main-actor closure is a
        // Swift 6 data-race error (the pattern every plugin here uses; tests/swift-concurrency.test.ts).
        let bridge = self.bridge
        MainActor.assumeIsolated {
            guard let view = bridge?.viewController?.view else { return }
            LiveReloadOverlay.update(in: view)
            if let text = LiveReload.state.takeBanner() { LiveReloadOverlay.banner(text, in: view) }
        }
    }

    /// The page loads again from WebBundle.activeRoot (the PC build, or the app's own copy when switched off), and the
    /// UI puts the user back on the screen it showed (WebContentRecovery's restore, src/ui/native/recovery.ts).
    @objc private func reloadPage() {
        guard Thread.isMainThread else { return }
        let bridge = self.bridge
        MainActor.assumeIsolated {
            guard let controller = bridge?.viewController as? CAPBridgeViewController else { return }
            WebContentRecoveryState.mark()
            controller.setServerBasePath(path: WebBundle.activeRoot.path)
            if let view = controller.view { LiveReloadOverlay.update(in: view) }
        }
    }

    @objc func state(_ call: CAPPluginCall) {
        call.resolve(LiveReload.stateDict())
    }

    /// {on, host?, code?}: saves; on → downloads the PC's build, answers, then runs it (the page reloads); off → back
    /// to the app's own copy. An empty code keeps the saved one.
    @objc func configure(_ call: CAPPluginCall) {
        guard LiveReload.personal else { return call.reject("Live Reload is only in the personal build", "UNAVAILABLE") }
        var saved = LiveReload.settings
        if let text = call.getString("host"), !text.trimmingCharacters(in: .whitespaces).isEmpty {
            guard let host = LiveReload.parseHost(text) else {
                return call.reject("That isn't a home-network address (192.168.x.x, 10.x.x.x or 172.16–31.x.x)", "BAD_HOST")
            }
            saved.host = host.text
        }
        let code = LiveReload.normalizeToken(call.getString("code") ?? "")
        if !code.isEmpty {
            guard LiveReload.isValidToken(code) else { return call.reject("The pairing code is 8 letters and digits, as the PC shows it", "BAD_CODE") }
            saved.token = code
        }
        saved.on = call.getBool("on", saved.on)
        LiveReload.settings = saved
        guard saved.on else {
            LiveReload.deactivate()
            return call.resolve(LiveReload.stateDict())
        }
        guard let host = LiveReload.parseHost(saved.host), LiveReload.isValidToken(saved.token) else {
            return call.reject("Type the PC address and pairing code first", "INCOMPLETE")
        }
        let token = saved.token
        Task.detached {
            switch await LiveReload.connect(host: host, token: token) {
            case .success(let build):
                var answer = LiveReload.stateDict()
                answer["connected"] = build.manifest.build
                call.resolve(answer)
                // Let the screen show "Connected" before the page reloads.
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { LiveReload.apply(build) }
            case .failure(let error):
                call.reject(error.banner, error.code)
            }
        }
    }
}

/// The badge (bottom right, in the home-indicator strip: never over the app's controls, never takes a tap) and the
/// banners (top, fade after 4 s).
@MainActor
enum LiveReloadOverlay {
    private static let badgeTag = 0x4C49_5645
    private static let bannerTag = 0x4C49_5646
    /// A reader is full screen (MainViewController.homeIndicatorHidden): the badge steps aside, nothing but the pages.
    static var immersive = false

    static func update(in view: UIView) {
        let now = LiveReload.state.current
        let badge = (view.viewWithTag(badgeTag) as? LiveInsetLabel) ?? makeBadge(in: view)
        badge.isHidden = !now.active || immersive
        badge.text = now.reachable ? "LIVE" : "LIVE · PC OFFLINE"
        badge.backgroundColor = now.reachable ? .systemRed : .systemGray
        view.bringSubviewToFront(badge)
    }

    private static func makeBadge(in view: UIView) -> LiveInsetLabel {
        let badge = LiveInsetLabel()
        badge.tag = badgeTag
        badge.font = .systemFont(ofSize: 10, weight: .heavy)
        badge.textColor = .white
        badge.layer.cornerRadius = 8
        badge.clipsToBounds = true
        badge.isUserInteractionEnabled = false
        badge.accessibilityLabel = "Live Reload is on: this app runs code from the PC"
        badge.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(badge)
        NSLayoutConstraint.activate([
            badge.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -12),
            badge.bottomAnchor.constraint(equalTo: view.bottomAnchor, constant: -8),
        ])
        return badge
    }

    static func banner(_ text: String, in view: UIView) {
        view.viewWithTag(bannerTag)?.removeFromSuperview()
        let banner = LiveInsetLabel()
        banner.tag = bannerTag
        banner.text = text
        banner.numberOfLines = 2
        banner.textAlignment = .center
        banner.font = .systemFont(ofSize: 13, weight: .semibold)
        banner.textColor = .white
        banner.backgroundColor = UIColor.black.withAlphaComponent(0.82)
        banner.layer.cornerRadius = 12
        banner.clipsToBounds = true
        banner.isUserInteractionEnabled = false
        banner.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(banner)
        NSLayoutConstraint.activate([
            banner.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 8),
            banner.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            banner.widthAnchor.constraint(lessThanOrEqualTo: view.widthAnchor, constant: -32),
        ])
        UIView.animate(withDuration: 0.3, delay: 4, options: [.curveEaseIn], animations: { banner.alpha = 0 }, completion: { _ in
            banner.removeFromSuperview()
        })
    }
}

/// A label with padding (the badge and the banner).
final class LiveInsetLabel: UILabel {
    private let inset = UIEdgeInsets(top: 3, left: 8, bottom: 3, right: 8)

    override var intrinsicContentSize: CGSize {
        let size = super.intrinsicContentSize
        return CGSize(width: size.width + inset.left + inset.right, height: size.height + inset.top + inset.bottom)
    }

    override func drawText(in rect: CGRect) {
        super.drawText(in: rect.inset(by: inset))
    }

    override func textRect(forBounds bounds: CGRect, limitedToNumberOfLines numberOfLines: Int) -> CGRect {
        let inner = super.textRect(forBounds: bounds.inset(by: inset), limitedToNumberOfLines: numberOfLines)
        return inner.inset(by: UIEdgeInsets(top: -inset.top, left: -inset.left, bottom: -inset.bottom, right: -inset.right))
    }
}

extension LiveReload {
    /// tachinovel://live?host=<ip:port>&code=<code>: the QR code `npm run dev:phone` prints.
    static func handles(_ url: URL) -> Bool {
        url.scheme == "tachinovel" && url.host == "live"
    }

    /// Asks first (a link can come from anywhere), then connects and runs the PC's build.
    static func openLink(_ url: URL) {
        guard personal else { return }
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let hostText = items.first { $0.name == "host" }?.value ?? ""
        let token = normalizeToken(items.first { $0.name == "code" }?.value ?? "")
        guard let host = parseHost(hostText), isValidToken(token) else {
            return announce("Live Reload: that link isn't a home-network PC with a pairing code")
        }
        let question: [String: Any] = [
            "title": "Load the app from your PC?",
            "message": "Live Reload runs the web UI and core from \(host.text) until you switch it off in Settings › Developer. "
                + "Only use this with your own PC running npm run dev:phone.",
            "actions": [["title": "Load from PC", "destructive": false]],
            "cancel": "Cancel",
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: question), let json = String(data: data, encoding: .utf8) else { return }
        DispatchQueue.main.async {
            NativeUI.shared.choose(NativeUI.ActionOptions(json: json), style: .alert) { choice in
                guard choice == 0 else { return }
                LiveReload.settings = LiveReloadSettings(on: true, host: host.text, token: token)
                LiveReload.announce("Live Reload: connecting to \(host.text)…")
                Task.detached {
                    switch await LiveReload.connect(host: host, token: token) {
                    case .success(let build): LiveReload.apply(build)
                    case .failure(let error): LiveReload.announce(error.banner)
                    }
                }
            }
        }
    }
}
