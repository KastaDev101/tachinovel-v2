//
//  NativeHostAPI+Bundle.swift — the stateless parts of `__native` (NativeHostAPI.swift): `bundle` (read-only core
//  files and modules under public/core/ of the web bundle this launch runs), `crypto` (web update signatures) and
//  `downloads` (the core's queues say when they have work: DownloadKeepAlive.swift keeps the app running then).
//  Split out so NativeHostAPI's class body stays under SwiftLint's type_body_length.
//
//  No `import Capacitor` here (JSValue name clash). JSVal = JavaScriptCore.JSValue.
//

import CryptoKit
import Foundation
@preconcurrency import JavaScriptCore

extension NativeHostAPI {
    // MARK: - App bundle (read-only core files under public/core/)

    /// core/ of the web bundle this launch runs (the app's, or a web update: WebBundle.swift).
    private static func bundled(_ rel: String) -> URL? {
        guard !rel.contains(".."), !rel.hasPrefix("/") else { return nil }
        // Gallery, manga and anime sources packed into the app file on the PC: the shipped copy, unless the running web
        // update is a PC one that carries them (WebBundle.packedSourcesRoot; GitHub updates never do).
        if rel.hasPrefix("media-sources/") || rel.hasPrefix("manga-sources/") || rel.hasPrefix("anime-sources/") {
            return WebBundle.packedSourcesRoot(for: rel).appendingPathComponent(rel)
        }
        return WebBundle.activeRoot.appendingPathComponent("core", isDirectory: true).appendingPathComponent(rel)
    }

    // MARK: - Crypto (web update signatures, src/core/ota/ota.ts)

    func crypto(in ctx: JSContext) -> JSVal {
        let o = JSVal(newObjectIn: ctx)!
        let sha256Hex: @convention(block) (String) -> String = { text in
            SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
        }
        let verifyEd25519: @convention(block) (String, String, String) -> Bool = { publicKey, message, signature in
            guard let keyData = Data(base64Encoded: publicKey), let signatureData = Data(base64Encoded: signature),
                  let key = try? Curve25519.Signing.PublicKey(rawRepresentation: keyData) else { return false }
            return key.isValidSignature(signatureData, for: Data(message.utf8))
        }
        // The home server's chapter packs (src/core/vault/transfer.ts): JS hashing without a JIT is ~4 s per 15 MB.
        let sha256Base64: @convention(block) (String) -> String = { b64 in
            guard let data = Data(base64Encoded: b64) else { return "" }
            return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        }
        set(o, "sha256Hex", fn(sha256Hex))
        set(o, "sha256Base64", fn(sha256Base64))
        set(o, "verifyEd25519", fn(verifyEd25519))
        return o
    }

    func bundle(in ctx: JSContext) -> JSVal {
        let o = JSVal(newObjectIn: ctx)!
        let read: @convention(block) (String) -> JSVal = { rel in
            guard let url = Self.bundled(rel), let s = try? String(contentsOf: url, encoding: .utf8) else { return Self.null() }
            return Self.string(s)
        }
        let loadModule: @convention(block) (String) -> JSVal = { rel in
            guard let url = Self.bundled(rel), let code = try? String(contentsOf: url, encoding: .utf8) else {
                Self.raise("Bundled module missing: \(rel)")
                return Self.null()
            }
            let wrapped = "(function (module, exports, require) {" + code + "\n})"
            // evaluateScript reports a SyntaxError to the context's exceptionHandler (CoreHost's only logs
            // it) and returns undefined; capture it and rethrow to the caller as the contract requires.
            let ctx = Self.current()
            let saved = ctx.exceptionHandler
            var thrown: JSVal?
            ctx.exceptionHandler = { _, exception in thrown = exception }
            let result = ctx.evaluateScript(wrapped, withSourceURL: url)
            ctx.exceptionHandler = saved
            if let thrown {
                ctx.exception = thrown
                return Self.null()
            }
            return result ?? Self.null()
        }
        set(o, "read", fn(read))
        set(o, "loadModule", fn(loadModule))
        return o
    }

    // MARK: - Downloads (screen-off downloads, src/core/download-activity.ts)

    func downloads(in ctx: JSContext) -> JSVal {
        let o = JSVal(newObjectIn: ctx)!
        let setActive: @convention(block) (String, JSVal) -> Void = { kind, active in
            guard DownloadKeepAlive.coreKinds.contains(kind) else { return }
            DownloadKeepAlive.setActive(kind, active.toBool())
        }
        set(o, "setActive", fn(setActive))
        // A queue item moved (bytes, a saved page, a finished item): the keep-alive's stall check counts only these.
        let progress: @convention(block) () -> Void = { DownloadPulse.beat() }
        set(o, "progress", fn(progress))
        return o
    }
}
