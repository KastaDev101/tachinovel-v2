//
//  PrivacyShield.swift — privacy for Browse › Galleries:
//   - encrypted DNS: the app's own connections (URLSession: every page and image the core fetches) look up
//     names over DNS-over-HTTPS, so the network can't read which sites the app talks to. A system-wide
//     encrypted DNS (VPN, profile) wins when there is one; this resolver is the fallback.
//   - PrivacyCover: while a gallery screen is open (TachiNative.setPrivacyCover from src/ui/media/media-ui.ts),
//     the app switcher shows a blur instead of the screen.
//

@preconcurrency import Network
import UIKit

enum PrivacyShield {
    static let resolver = "https://cloudflare-dns.com/dns-query"

    /// Once, at launch (AppDelegate).
    static func startEncryptedDNS() {
        guard let url = URL(string: resolver) else { return }
        // The resolver's own addresses too, so finding it needs no plain DNS lookup.
        let servers: [NWEndpoint] = ["1.1.1.1", "1.0.0.1"].map { .hostPort(host: NWEndpoint.Host($0), port: 443) }
        NWParameters.PrivacyContext.default.requireEncryptedNameResolution(true, fallbackResolver: .https(url, serverAddresses: servers))
    }
}

@MainActor
final class PrivacyCover {
    static let shared = PrivacyCover()

    /// True while a gallery screen is open.
    var enabled = false
    private var cover: UIView?

    func show(in window: UIWindow?) {
        guard enabled, cover == nil, let window else { return }
        let view = UIVisualEffectView(effect: UIBlurEffect(style: .systemThickMaterial))
        view.frame = window.bounds
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        window.addSubview(view)
        cover = view
    }

    func hide() {
        cover?.removeFromSuperview()
        cover = nil
    }
}
