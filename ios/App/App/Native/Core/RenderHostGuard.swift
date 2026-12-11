//
//  RenderHostGuard.swift — where the adapters' page renders (BrowserRenderer in BrowserFetcher.swift) may go: https
//  pages on public hosts only. Never this device (localhost, 127/8, ::1), the local network (10/8, 172.16/12,
//  192.168/16, fc00::/7, .local names), link-local (169.254/16, fe80::/10) or carrier NAT (100.64/10): a page's own
//  script runs there with the app's shared cookie jar, so an adapter or a redirect must not aim it at a LAN device.
//  The name is checked as written, then every address it resolves to (off the main thread), and every main-frame
//  navigation (a redirect) again by name.
//

import Foundation
import WebKit

enum PublicHost {
    /// A host that is local by how it is written: a local name, or a private / loopback / link-local IP literal.
    static func isLocalName(_ raw: String) -> Bool {
        let host = raw.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]."))
        if host.isEmpty || host == "localhost" { return true }
        for suffix in [".localhost", ".local", ".internal", ".lan", ".home.arpa"] where host.hasSuffix(suffix) { return true }
        if let v4 = ipv4(host) { return isPrivate(v4) }
        if host.contains(":") { return isPrivateV6(host) }
        return false
    }

    /// Every address `host` resolves to is public. Blocking (getaddrinfo): call it through `check`, never on main.
    static func resolvesPublic(_ host: String) -> Bool {
        if isLocalName(host) { return false }
        var hints = addrinfo()
        hints.ai_socktype = SOCK_STREAM
        var found: UnsafeMutablePointer<addrinfo>?
        // A name that doesn't resolve can't be loaded either: the render fails on its own.
        guard getaddrinfo(host, nil, &hints, &found) == 0, let first = found else { return true }
        defer { freeaddrinfo(first) }
        var node: UnsafeMutablePointer<addrinfo>? = first
        while let entry = node {
            if let addr = entry.pointee.ai_addr {
                var text = [CChar](repeating: 0, count: 64)
                let ok = text.withUnsafeMutableBufferPointer { buf in
                    getnameinfo(addr, entry.pointee.ai_addrlen, buf.baseAddress, socklen_t(buf.count), nil, 0, NI_NUMERICHOST) == 0
                }
                if ok {
                    let ip = text.withUnsafeBufferPointer { buf in buf.baseAddress.map { String(cString: $0) } ?? "" }
                    if isLocalName(ip) { return false }
                }
            }
            node = entry.pointee.ai_next
        }
        return true
    }

    /// `resolvesPublic` off the main thread.
    static func check(_ host: String) async -> Bool {
        await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
            DispatchQueue.global(qos: .userInitiated).async { done.resume(returning: resolvesPublic(host)) }
        }
    }

    private static func ipv4(_ host: String) -> [Int]? {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return nil }
        let octets = parts.compactMap { Int($0) }.filter { (0 ... 255).contains($0) }
        return octets.count == 4 ? octets : nil
    }

    private static func isPrivate(_ o: [Int]) -> Bool {
        switch (o[0], o[1]) {
        case (0, _), (10, _), (127, _): return true
        case (169, 254), (192, 168): return true
        case (172, 16 ... 31), (100, 64 ... 127): return true
        default: return o[0] >= 224 // multicast and reserved
        }
    }

    private static func isPrivateV6(_ host: String) -> Bool {
        let h = host.split(separator: "%").first.map(String.init) ?? host // drop a zone id
        if h == "::1" || h == "::" { return true }
        if let mapped = h.split(separator: ":").last, h.hasPrefix("::ffff:"), let v4 = ipv4(String(mapped)) { return isPrivate(v4) }
        for prefix in ["fe8", "fe9", "fea", "feb", "fc", "fd", "ff"] where h.hasPrefix(prefix) { return true }
        return false
    }
}

/// The hidden render web view's navigation delegate: a main-frame navigation (a redirect, the page's own script)
/// must stay on https and a public name; frames may not load local hosts.
@MainActor
final class RenderNavigationGuard: NSObject, WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = navigationAction.request.url else { return .cancel }
        let scheme = url.scheme?.lowercased() ?? ""
        if scheme == "about" || scheme == "data" || scheme == "blob" { return .allow }
        if PublicHost.isLocalName(url.host ?? "") { return .cancel }
        let mainFrame = navigationAction.targetFrame?.isMainFrame ?? true
        return !mainFrame || scheme == "https" ? .allow : .cancel
    }
}
