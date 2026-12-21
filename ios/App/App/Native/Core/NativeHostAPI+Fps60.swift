//
//  NativeHostAPI+Fps60.swift — the 60 fps converter and the remote frame-rate probe on `__native.transfers`
//  (GalleryFps60.swift, GalleryFps60Remote.swift). Same callback style as videoInfo: cb(errorJSONOrNull, resultJSON),
//  errors as failureJSON {message, code, detail?}.
//    fps60Caps(cb)                       → {"supported": bool, "why"?: string}
//    fps60Convert(id, name, cb)          → {"ok": true, "fps": 60, "width", "height", "bytes", "seconds"}; error codes
//                                          UNSUPPORTED, ALREADY, HDR, NOT_CHARGING, HOT, PAUSED (detail.reason: cancelled,
//                                          hot, unplugged, background), BUSY, FAILED, INVALID_ARGS, NOT_FOUND
//    fps60Progress(cb)                   → {"id", "name", "done": 0-1} while one runs, else {}
//    fps60Cancel(cb)                     → {"cancelled": bool}
//    remoteVideoInfo(url, headersJSON, cb) → {"width", "height", "fps"}; error codes FAILED, INVALID_ARGS
//
//  No `import Capacitor` here (JSValue name clash). JSVal = JavaScriptCore.JSValue.
//

import Foundation
@preconcurrency import JavaScriptCore

extension NativeHostAPI {
    /// Adds the five members to the transfers object (called from transfers(in:)).
    func addFps60(to o: JSVal) {
        nonisolated(unsafe) let api = self
        let caps: @convention(block) (JSVal) -> Void = { cb in
            let found = GalleryFps60.caps()
            var out: [String: Any] = ["supported": found.supported]
            if let why = found.why { out["why"] = why }
            api.reply(cb, error: nil, result: Self.jsonText(out) ?? "{\"supported\":false}")
        }
        set(o, "fps60Caps", fn(caps))
        let convert: @convention(block) (String, String, JSVal) -> Void = { raw, name, cb in
            nonisolated(unsafe) let callback = cb
            guard let id = GalleryDownloadStore.cleanId(raw), GalleryDownloadStore.isPlainName(name) else {
                return api.reply(callback, error: Self.failureJSON("A download id and a plain file name are required", "INVALID_ARGS"))
            }
            GalleryFps60.shared.convert(id: id, name: name) { result in
                switch result {
                case .success(let done):
                    api.reply(callback, error: nil, result: Self.jsonText(done.json) ?? "{\"ok\":true,\"fps\":60}")
                case .failure(let failure):
                    let problem = Fps60Failures.contract(failure)
                    api.reply(callback, error: Self.failureJSON(problem.message, problem.code, problem.detail))
                }
            }
        }
        set(o, "fps60Convert", fn(convert))
        let progress: @convention(block) (JSVal) -> Void = { cb in
            api.reply(cb, error: nil, result: Self.jsonText(GalleryFps60.shared.progress()) ?? "{}")
        }
        set(o, "fps60Progress", fn(progress))
        let cancel: @convention(block) (JSVal) -> Void = { cb in
            let cancelled = GalleryFps60.shared.cancel()
            api.reply(cb, error: nil, result: Self.jsonText(["cancelled": cancelled]) ?? "{\"cancelled\":false}")
        }
        set(o, "fps60Cancel", fn(cancel))
        let remote: @convention(block) (String, String, JSVal) -> Void = { url, headers, cb in
            nonisolated(unsafe) let callback = cb
            Fps60Remote.read(url, headersJSON: headers) { result in
                switch result {
                case .success(let facts): api.reply(callback, error: nil, result: Self.jsonText(facts.json) ?? "{}")
                case .failure(let problem): api.reply(callback, error: Self.failureJSON(problem.message, problem.code, problem.detail))
                }
            }
        }
        set(o, "remoteVideoInfo", fn(remote))
    }
}
