//
//  BrowserFetcher.swift — Cloudflare fallbacks (v1 parity: Platform.browserFetch + sources.solveChallenge).
//
//  - BrowserFetcher: hidden WKWebView loads the page, waits until it is no longer a JS challenge, and
//    returns the HTML. Cookies (cf_clearance) are then copied into HTTPCookieStorage.shared so the
//    core's URLSession requests pass too. The User-Agent matches what the plugin host sends
//    (v1 IPHONE_SAFARI_UA), because clearance cookies are bound to it.
//  - ChallengeViewController: the same, visible, for checks a human must solve.
//  Main thread only.
//

import UIKit
import WebKit

enum WebFetchError: LocalizedError {
    case invalidURL, timedOut, failed(String)
    var errorDescription: String? {
        switch self {
        case .invalidURL: return "Invalid URL"
        case .timedOut: return "browserFetch timed out"
        case .failed(let m): return m
        }
    }
}

/// The core's fixed default (v1 src/plugin-host/net.ts IPHONE_SAFARI_UA). NativeHTTP swaps it for `pluginUserAgent`.
let legacyUserAgent =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1"

/// The app's one user agent: what Safari on THIS iPhone sends (Version = the iOS version; from iOS 26 Safari keeps
/// "iPhone OS 18_6" in the OS part). Every web view and every native request uses it, because a site check's clearance
/// cookie is bound to the agent, and a fixed "Version/18.6" on a newer WebKit doesn't match what the page's own script
/// sees, so Cloudflare's check could loop forever in the verify sheet (12-10: manga site 36 never finished).
let pluginUserAgent: String = {
    let v = ProcessInfo.processInfo.operatingSystemVersion
    let os = v.majorVersion >= 26 ? "18_6" : "\(v.majorVersion)_\(v.minorVersion)"
    return "Mozilla/5.0 (iPhone; CPU iPhone OS \(os) like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) " +
        "Version/\(v.majorVersion).\(v.minorVersion) Mobile/15E148 Safari/604.1"
}()

private let challengeCheckJS =
    "(function(){var t=document.title||'';var cf=/just a moment|attention required|checking your browser|please wait|verify you are human/i.test(t)" +
    "||!!document.querySelector('#challenge-form,#challenge-stage,#cf-challenge-running,.cf-browser-verification,#turnstile-wrapper');" +
    "return (cf||document.readyState!=='complete')?'challenge':'ok';})()"

/// The loaded page as {u: final URL, ct: content type, h: HTML (or text for non-HTML documents)}.
private let readPageJS =
    "JSON.stringify({u: location.href, ct: document.contentType, h: document.contentType && /html|xml/i.test(document.contentType)" +
    " ? document.documentElement.outerHTML : document.body ? document.body.innerText : ''})"

/// RFC 6265 domain match: `host` is the cookie's domain or a subdomain of it ("notexample.com" is not
/// "example.com").
func cookieDomainMatches(host: String, domain: String) -> Bool {
    let d = domain.trimmingCharacters(in: CharacterSet(charactersIn: ".")).lowercased()
    let h = host.lowercased()
    return !d.isEmpty && (h == d || h.hasSuffix("." + d))
}

/// Copy the WebView's cookies for `host` into the URLSession cookie storage.
@MainActor
func syncWebCookies(to host: String?, completion: @escaping () -> Void) {
    WKWebsiteDataStore.default().httpCookieStore.getAllCookies { cookies in
        for c in cookies where host.map({ cookieDomainMatches(host: $0, domain: c.domain) }) ?? true {
            HTTPCookieStorage.shared.setCookie(c)
        }
        completion()
    }
}

@MainActor
final class BrowserFetcher {
    /// JSON from the core (`__native.browserFetch`): {url, timeoutMs, method, headers?, body?, waitCookie?, settleMs?}.
    /// waitCookie/settleMs: after the page loads, wait (at most settleMs, capped at 5 s) for the session cookie the page
    /// script sets a moment later (or, without a name, until the site's cookies stop changing) before copying cookies.
    struct Request {
        let url: URL
        let timeout: TimeInterval
        let method: String
        let headers: [String: String]
        let body: String?
        let waitCookie: String?
        let settle: TimeInterval

        init?(json: String) {
            guard let obj = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any],
                  let s = obj["url"] as? String, let url = URL(string: s), let scheme = url.scheme?.lowercased(),
                  scheme == "https" || scheme == "http" else { return nil }
            self.url = url
            let ms = (obj["timeoutMs"] as? NSNumber)?.doubleValue ?? 30_000
            timeout = ms.isFinite && ms > 0 ? min(ms / 1000, 600) : 30 // NaN would never time out
            method = ((obj["method"] as? String) ?? "GET").uppercased()
            headers = obj["headers"] as? [String: String] ?? [:]
            body = obj["body"] as? String
            let name = obj["waitCookie"] as? String
            waitCookie = name.flatMap { $0.isEmpty || $0.count > 100 ? nil : $0 }
            let settleMs = (obj["settleMs"] as? NSNumber)?.doubleValue ?? 0
            settle = settleMs.isFinite && settleMs > 0 ? min(settleMs / 1000, 5) : 0
        }
    }

    /// Wait until the page script's cookies for `host` are in: the cookie named `name` (non-empty), or without a name,
    /// the same cookies on two looks 250 ms apart. Calls `then` at the latest after `seconds`.
    private static func settleCookies(host: String, name: String?, within seconds: TimeInterval, then: @escaping () -> Void) {
        let deadline = Date().addingTimeInterval(seconds)
        var previous: [String]?
        func unchanged(_ seen: [String]) -> Bool {
            defer { previous = seen }
            return previous == seen
        }
        func look() {
            WKWebsiteDataStore.default().httpCookieStore.getAllCookies { cookies in
                let mine = cookies.filter { cookieDomainMatches(host: host, domain: $0.domain) }
                let seen = mine.map { "\($0.name)=\($0.value)" }.sorted()
                let settled = name.map { want in mine.contains { $0.name == want && !$0.value.isEmpty } } ?? unchanged(seen)
                if settled || Date() >= deadline { return then() }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { look() }
            }
        }
        look()
    }

    static let shared = BrowserFetcher()
    private var busy = false
    private var queue: [(Request, (Result<String, Error>) -> Void)] = []

    func fetch(_ request: Request, completion: @escaping (Result<String, Error>) -> Void) {
        queue.append((request, completion))
        pump()
    }

    private func pump() {
        guard !busy, !queue.isEmpty else { return }
        busy = true
        let (request, completion) = queue.removeFirst()
        run(request) { [weak self] result in
            completion(result)
            self?.busy = false
            self?.pump()
        }
    }

    private static func json(_ obj: [String: Any]) -> String {
        (try? JSONSerialization.data(withJSONObject: obj)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
    }

    /// GET: load the URL and return the page once it is past any challenge.
    /// POST (v1 parity): load the site's origin, get past the challenge, then fetch() inside the page so the
    /// request carries the WebView's cookies (e.g. a cf_clearance) and the page's origin.
    private func run(_ req: Request, completion: @escaping (Result<String, Error>) -> Void) {
        let isPost = req.method == "POST"
        var originURL = req.url
        if isPost, var c = URLComponents(url: req.url, resolvingAgainstBaseURL: false) {
            c.path = "/"
            c.query = nil
            c.fragment = nil
            originURL = c.url ?? req.url
        }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 844), configuration: config)
        web.customUserAgent = pluginUserAgent
        web.alpha = 0.01
        web.isUserInteractionEnabled = false
        // Attached to a window so timers and layout run normally; invisible to the user.
        if let window = NativeUI.shared.keyWindow() { window.insertSubview(web, at: 0) }
        web.load(URLRequest(url: originURL))
        let deadline = Date().addingTimeInterval(req.timeout)

        // Exactly one completion per run (the serial queue in pump() waits for it).
        var finished = false
        func finish(_ result: Result<String, Error>) {
            guard !finished else { return }
            finished = true
            web.stopLoading()
            web.removeFromSuperview()
            completion(result)
        }

        func readPage() {
            web.evaluateJavaScript(readPageJS) { raw, error in
                guard let raw = raw as? String, let data = raw.data(using: .utf8),
                      let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                    return finish(.failure(WebFetchError.failed(error?.localizedDescription ?? "page read failed")))
                }
                let response: [String: Any] = [
                    "url": obj["u"] as? String ?? req.url.absoluteString,
                    "status": 200,
                    "headers": ["content-type": obj["ct"] as? String ?? "text/html"],
                    "body": obj["h"] as? String ?? "",
                ]
                syncWebCookies(to: req.url.host) { finish(.success(Self.json(response))) }
            }
        }

        func postInPage() {
            let script = """
            const r = await fetch(url, { method: 'POST', headers: headers, body: body, credentials: 'include' });
            return JSON.stringify({ u: r.url, s: r.status, ct: r.headers.get('content-type') || '', b: await r.text() });
            """
            let args: [String: Any] = ["url": req.url.absoluteString, "headers": req.headers, "body": req.body ?? ""]
            web.callAsyncJavaScript(script, arguments: args, in: nil, in: .page) { result in
                switch result {
                case .failure(let error):
                    finish(.failure(WebFetchError.failed("in-page POST failed: \(error.localizedDescription)")))
                case .success(let value):
                    guard let raw = value as? String, let data = raw.data(using: .utf8),
                          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                        return finish(.failure(WebFetchError.failed("in-page POST returned no result")))
                    }
                    let response: [String: Any] = [
                        "url": obj["u"] as? String ?? req.url.absoluteString,
                        "status": (obj["s"] as? NSNumber)?.intValue ?? 0,
                        "headers": ["content-type": obj["ct"] as? String ?? ""],
                        "body": obj["b"] as? String ?? "",
                    ]
                    syncWebCookies(to: req.url.host) { finish(.success(Self.json(response))) }
                }
            }
        }

        func poll() {
            guard !finished else { return }
            web.evaluateJavaScript(challengeCheckJS) { value, _ in
                if (value as? String) == "ok" {
                    if isPost { postInPage() } else if req.settle > 0, let host = req.url.host {
                        // Never past the run's own deadline (the watchdog would answer first).
                        Self.settleCookies(host: host, name: req.waitCookie, within: min(req.settle, max(0, deadline.timeIntervalSinceNow))) { readPage() }
                    } else { readPage() }
                    return
                }
                if Date() > deadline { return finish(.failure(WebFetchError.timedOut)) }
                DispatchQueue.main.asyncAfter(deadline: .now() + 1) { poll() }
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { poll() }
        // Watchdog: evaluateJavaScript may never answer while the web content process is suspended (app in
        // the background), which would otherwise wedge the fetch queue for good.
        DispatchQueue.main.asyncAfter(deadline: .now() + req.timeout + 5) { finish(.failure(WebFetchError.timedOut)) }
    }
}

/// Adapter page renders (`__native.browserRender`, the adapters' ctx.browser.render): the hidden web view loads a page,
/// lets the site's own script build it, and returns its outerHTML once `waitFor` matches or the time is up. Same cookie
/// jar as the app's requests (the shared jar's cookies for the site go in first, the web view's come back after). No
/// clicks, no forms; `scroll` only scrolls down a screen at a time (pages that fill in images as they come into view).
/// A bot check that is still up after a few seconds answers `challenge: true` (the app shows its verify sheet: the user
/// passes it himself). One render at a time, on its own queue (Cloudflare fetches don't wait behind it). Main thread.
@MainActor
final class BrowserRenderer {
    /// JSON from the core: {url, waitFor, timeoutMs, headers?, scroll?, challenge?}. Timeout capped at 20 s. https only
    /// (an http address is upgraded) and never a local, private or link-local host (RenderHostGuard.swift).
    /// `challenge`: a CSS selector for the site's own "security check" (a CAPTCHA dialog): when it shows, the render
    /// answers `challenge: true` at once (the user solves it in the verify sheet; it never passes by itself).
    struct Request {
        let url: URL
        let waitFor: String
        let timeout: TimeInterval
        let headers: [String: String]
        let scroll: Bool
        let challenge: String

        init?(json: String) {
            guard let obj = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any],
                  let s = obj["url"] as? String, var parts = URLComponents(string: s), let scheme = parts.scheme?.lowercased(),
                  scheme == "https" || scheme == "http", let host = parts.host, !PublicHost.isLocalName(host),
                  let waitFor = obj["waitFor"] as? String, !waitFor.isEmpty, waitFor.count <= 500 else { return nil }
            parts.scheme = "https"
            if parts.port == 80 { parts.port = nil }
            guard let url = parts.url else { return nil }
            self.url = url
            self.waitFor = waitFor
            let ms = (obj["timeoutMs"] as? NSNumber)?.doubleValue ?? 15_000
            timeout = ms.isFinite && ms > 0 ? min(max(ms / 1000, 1), 20) : 15
            // Only headers a page load may carry; the User-Agent stays the app's (clearance cookies are bound to it).
            let allowed: Set<String> = ["referer", "accept-language"]
            headers = (obj["headers"] as? [String: String] ?? [:]).filter { allowed.contains($0.key.lowercased()) }
            scroll = obj["scroll"] as? Bool ?? false
            let check = obj["challenge"] as? String ?? ""
            challenge = check.count <= 500 ? check : ""
        }
    }

    static let shared = BrowserRenderer()
    private var busy = false
    private var queue: [(Request, (Result<String, Error>) -> Void)] = []

    func render(_ request: Request, completion: @escaping (Result<String, Error>) -> Void) {
        queue.append((request, completion))
        pump()
    }

    private func pump() {
        guard !busy, !queue.isEmpty else { return }
        busy = true
        let (request, completion) = queue.removeFirst()
        RenderJob(request).start { [weak self] result in
            completion(result)
            self?.busy = false
            self?.pump()
        }
    }
}

/// One render: load, poll every 250 ms (bot check / selector), optionally scroll, read, answer exactly once.
@MainActor
private final class RenderJob {
    /// 'challenge' | 'captcha' (the site's own check, `ch`) | 'found' | 'wait' | 'bad' (a selector the page can't
    /// parse). Runs in the app's own content world.
    private static let stateJS = """
        var t = document.title || '';
        var cf = /just a moment|attention required|checking your browser|verify you are human/i.test(t) ||
          !!document.querySelector('#challenge-form,#challenge-stage,#cf-challenge-running,.cf-browser-verification,#turnstile-wrapper');
        if (cf) return 'challenge';
        if (ch) { try { if (document.querySelector(ch)) return 'captcha'; } catch (e) { return 'bad'; } }
        if (document.readyState === 'loading') return 'wait';
        try { return document.querySelector(sel) ? 'found' : 'wait'; } catch (e) { return 'bad'; }
        """
    /// A screen down every 100 ms (world-local timer: the page's script can't see or stop it). Idempotent; re-armed by
    /// every poll, since a navigation (a check passing on its own) drops the timer with the old document.
    private static let scrollJS = """
        if (!window.__tnScroll) window.__tnScroll = setInterval(function () {
          window.scrollBy(0, Math.max(200, Math.round(window.innerHeight * 0.9)));
        }, 100);
        return true;
        """
    private static let readJS = "JSON.stringify({u: location.href, h: document.documentElement ? document.documentElement.outerHTML : ''})"
    /// A check that is still up this long is one a person has to pass.
    private static let challengeGrace: TimeInterval = 8

    private let req: BrowserRenderer.Request
    private let web: WKWebView
    /// Kept here: a web view holds its navigation delegate weakly.
    private let navigationGuard = RenderNavigationGuard()
    private var deadline = Date()
    private var challengeSince: Date?
    private var finished = false
    private var completion: ((Result<String, Error>) -> Void)?

    init(_ req: BrowserRenderer.Request) {
        self.req = req
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        web = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 844), configuration: config)
        web.customUserAgent = pluginUserAgent
        web.alpha = 0.01
        web.isUserInteractionEnabled = false
        web.navigationDelegate = navigationGuard
    }

    func start(completion: @escaping (Result<String, Error>) -> Void) {
        self.completion = completion
        // Attached to a window so timers, layout and "in view" checks run normally; invisible to the user.
        if let window = NativeUI.shared.keyWindow() { window.insertSubview(web, at: 0) }
        let host = req.url.host ?? ""
        Task { [self] in
            // Every address the name resolves to must be public (a name can point at a LAN device).
            guard await PublicHost.check(host) else {
                return finish(.failure(WebFetchError.failed("browserRender: \(host) is a local or private address")))
            }
            guard !finished else { return }
            Self.shareCookies(for: req.url.host) { [self] in
                guard !finished else { return }
                var load = URLRequest(url: req.url)
                for (k, v) in req.headers { load.setValue(v, forHTTPHeaderField: k) }
                deadline = Date().addingTimeInterval(req.timeout)
                web.load(load)
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { self.poll() }
            }
        }
        // Watchdog: evaluateJavaScript may never answer while the web content process is suspended (app in the
        // background); the render queue must not wedge.
        DispatchQueue.main.asyncAfter(deadline: .now() + req.timeout + 5) { [self] in finish(.failure(WebFetchError.timedOut)) }
    }

    /// The shared jar's cookies for `host` into the web view's store (sign-ins and clearances the app's requests hold).
    private static func shareCookies(for host: String?, then: @escaping () -> Void) {
        var rest = (HTTPCookieStorage.shared.cookies ?? []).filter { c in host.map { cookieDomainMatches(host: $0, domain: c.domain) } ?? false }
        let store = WKWebsiteDataStore.default().httpCookieStore
        func next() {
            guard let c = rest.popLast() else { return then() }
            store.setCookie(c) { next() }
        }
        next()
    }

    private func poll() {
        guard !finished else { return }
        let args: [String: Any] = ["sel": req.waitFor, "ch": req.challenge]
        web.callAsyncJavaScript(Self.stateJS, arguments: args, in: nil, in: .defaultClient) { [self] result in
            guard !finished else { return }
            let state = (try? result.get()) as? String ?? "wait"
            let now = Date()
            switch state {
            case "found": return read(found: true)
            case "captcha": return answer(challenge: true)
            case "bad": return finish(.failure(WebFetchError.failed("browserRender: waitFor or challenge is not a valid CSS selector")))
            case "challenge":
                let since = challengeSince ?? now
                challengeSince = since
                if now.timeIntervalSince(since) >= Self.challengeGrace || now >= deadline { return answer(challenge: true) }
            default:
                challengeSince = nil
                if req.scroll { scrollDown() }
                if now >= deadline { return read(found: false) }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { self.poll() }
        }
    }

    private func scrollDown() {
        web.callAsyncJavaScript(Self.scrollJS, arguments: [:], in: nil, in: .defaultClient) { _ in }
    }

    private func read(found: Bool) {
        web.evaluateJavaScript(Self.readJS, in: nil, in: .defaultClient) { [self] result in
            guard let raw = (try? result.get()) as? String, let data = raw.data(using: .utf8),
                  let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                return finish(.failure(WebFetchError.failed("browserRender: page read failed")))
            }
            answer(url: obj["u"] as? String, html: obj["h"] as? String ?? "", found: found)
        }
    }

    /// {url, html, found, challenge}, after the web view's cookies for the site are copied back to the shared jar.
    private func answer(url: String? = nil, html: String = "", found: Bool = false, challenge: Bool = false) {
        let response: [String: Any] = ["url": url ?? req.url.absoluteString, "html": html, "found": found, "challenge": challenge]
        let json = (try? JSONSerialization.data(withJSONObject: response)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        syncWebCookies(to: req.url.host) { [self] in finish(.success(json)) }
    }

    private func finish(_ result: Result<String, Error>) {
        guard !finished else { return }
        finished = true
        web.stopLoading()
        web.removeFromSuperview()
        completion?(result)
        completion = nil
    }
}

/// Visible "solve the browser check" sheet (sources.solveChallenge). The user passes the check himself; the sheet only
/// watches: a check that was on screen and is gone on two looks a second apart closes it by itself as passed (12-10:
/// it used to wait for Done, and Done also wanted the page fully loaded, which a site's app page may never report).
/// Pages that never showed a check (a chapter read on its site) stay open until Done.
final class ChallengeViewController: UIViewController {
    private let url: URL
    private let completion: (Bool) -> Void
    private let web: WKWebView
    private var sawCheck = false
    private var clearLooks = 0
    private var answered = false

    /// A bot check's title or markup still on screen (the page's own load state doesn't matter here).
    private static let checkShownJS =
        "(function(){var t=document.title||'';return (/just a moment|attention required|checking your browser|verify you are human/i.test(t)" +
        "||!!document.querySelector('#challenge-form,#challenge-stage,#cf-challenge-running,.cf-browser-verification,#turnstile-wrapper'))" +
        "?'challenge':'ok';})()"

    /// Queued like every other modal (PresentationQueue); answered once, after the sheet is gone.
    static func present(urlString: String, completion: @escaping (Bool) -> Void) {
        guard let url = URL(string: urlString) else { return completion(false) }
        let answer = Once(completion)
        PresentationQueue.shared.enqueue({ host, finished in
            let vc = ChallengeViewController(url: url) { solved in
                answer.call(solved)
                finished()
            }
            let nav = UINavigationController(rootViewController: vc)
            nav.isModalInPresentation = true
            host.present(nav, animated: true)
            return nav
        }, cancel: { answer.call(false) })
    }

    init(url: URL, completion: @escaping (Bool) -> Void) {
        self.url = url
        self.completion = completion
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        let web = WKWebView(frame: .zero, configuration: config)
        web.customUserAgent = pluginUserAgent
        self.web = web
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = url.host
        view = web
        navigationItem.rightBarButtonItem = UIBarButtonItem(barButtonSystemItem: .done, target: self, action: #selector(done))
        web.load(URLRequest(url: url))
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in self?.watch() }
    }

    private func watch() {
        guard !answered else { return }
        web.evaluateJavaScript(Self.checkShownJS) { [weak self] value, _ in
            guard let self, !self.answered else { return }
            switch (value as? String) ?? "" {
            case "challenge":
                self.sawCheck = true
                self.clearLooks = 0
            case "ok" where self.sawCheck:
                self.clearLooks += 1
            default:
                break
            }
            if self.clearLooks >= 2 { return self.answer(solved: true) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in self?.watch() }
        }
    }

    @objc private func done() {
        navigationItem.rightBarButtonItem?.isEnabled = false // a double tap must not answer twice
        web.evaluateJavaScript(Self.checkShownJS) { [weak self] value, _ in
            guard let self else { return }
            self.answer(solved: (value as? String) == "ok")
        }
    }

    /// Once: the web view's cookies for the site (the clearance) into the app's jar, then the sheet goes.
    private func answer(solved: Bool) {
        guard !answered else { return }
        answered = true
        navigationItem.rightBarButtonItem?.isEnabled = false
        syncWebCookies(to: url.host) {
            self.dismiss(animated: true) { self.completion(solved) }
        }
    }
}
