//
//  NativeHostAPI+Transfers.swift — `__native.transfers` and `__native.animeTransfers`: the native downloaders the
//  core's download queues drive (src/core/downloads/transfers.ts). The queues run in the core (JavaScriptCore, keeps
//  running with the screen off while DownloadKeepAlive.swift holds the app up), never in the web page, which iOS
//  freezes in the background. Same rules as CorePlugin.downloadFiles and AnimeDownloadsPlugin.start; their events go
//  to the one listener the core sets (CoreTransferEvents), besides the page's plugin events.
//
//  No `import Capacitor` here (JSValue name clash). JSVal = JavaScriptCore.JSValue.
//

import Foundation
@preconcurrency import JavaScriptCore
import os
import UIKit

/// The core's listener for the downloaders' events (from any thread; the listener hops to the core queue).
final class CoreTransferEvents: Sendable {
    typealias Sink = CoreTransferSink.Sink

    static let shared = CoreTransferEvents()
    /// Boxed (CoreTransferSink.swift): a closure kept straight in a generic lock grew two thunks per event and
    /// overflowed the stack mid-download (builds 441-445).
    private let sink = CoreTransferSink()
    /// The app is on screen (active or inactive), kept by notifications so the core thread reads it without waiting.
    private let front = OSAllocatedUnfairLock<Bool>(initialState: true)
    private let watching = OSAllocatedUnfairLock<Bool>(initialState: false)

    func listen(_ next: Sink?) {
        sink.set(next)
    }

    var inForeground: Bool { front.withLock { $0 } }

    /// `data` as JSON to the core's listener, if one is set.
    static func send(_ event: String, _ data: [String: Any]) {
        guard shared.sink.isSet else { return }
        guard JSONSerialization.isValidJSONObject(data), let body = try? JSONSerialization.data(withJSONObject: data),
              let json = String(data: body, encoding: .utf8) else { return }
        shared.sink.send(event, json)
    }

    /// Follows the app's place (front or back) once; back in front sends "foreground" (queued steps that need the
    /// app on screen, like a site's own page render, go again).
    func watchApp() {
        let first = watching.withLock { (on: inout Bool) -> Bool in
            defer { on = true }
            return !on
        }
        guard first else { return }
        let nc = NotificationCenter.default
        _ = nc.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            CoreTransferEvents.shared.front.withLock { $0 = false }
        }
        _ = nc.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { _ in
            CoreTransferEvents.shared.front.withLock { $0 = true }
            CoreTransferEvents.send("foreground", [:])
        }
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                let on = UIApplication.shared.applicationState != .background
                CoreTransferEvents.shared.front.withLock { $0 = on }
            }
        }
    }
}

/// A gallery download request from the core, checked like CorePlugin.downloadFiles.
struct CoreGalleryRequest {
    let id: String
    let specs: [GalleryDownloadSpec]
    let rule: GallerySiteRule

    static func parse(_ json: String) -> Result<CoreGalleryRequest, GalleryDownloadFailure> {
        let bad = { (message: String) -> Result<CoreGalleryRequest, GalleryDownloadFailure> in
            .failure(GalleryDownloadFailure(message: message, code: "INVALID_ARGS"))
        }
        guard let data = json.data(using: .utf8), let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return bad("transfers.files: invalid request")
        }
        guard let id = GalleryDownloadStore.cleanId(o["id"] as? String) else { return bad("A download id is required") }
        guard let list = o["files"] as? [Any], !list.isEmpty else { return bad("No files to download") }
        let cellular = o["cellular"] as? Bool ?? true
        let given = (o["connections"] as? NSNumber)?.intValue
        let parallel = given.map { GalleryDownloadPlan.connections($0) } ?? min(4, max(1, (o["parallel"] as? NSNumber)?.intValue ?? 4))
        var specs: [GalleryDownloadSpec] = []
        var names = Set<String>()
        for item in list {
            guard let entry = item as? [String: Any], let raw = entry["url"] as? String, let url = URL(string: raw),
                  url.scheme?.lowercased() == "https", url.host != nil else {
                return bad("Every file needs an https address")
            }
            guard let name = entry["name"] as? String, GalleryDownloadStore.isPlainName(name), names.insert(name.lowercased()).inserted else {
                return bad("Every file needs its own plain file name (no slashes, no \"..\", at most 120 characters)")
            }
            var headers: [String: String] = [:]
            for (key, value) in entry["headers"] as? [String: Any] ?? [:] {
                if let text = value as? String { headers[key] = text }
            }
            let hls = entry["hls"] as? Bool ?? false
            let retag = !hls && (entry["retag"] as? Bool ?? false)
            specs.append(GalleryDownloadSpec(url: url, headers: GalleryVideo.safeHeaders(headers), name: name, retag: retag, hls: hls,
                                             cellular: cellular, parallel: parallel))
        }
        let site = (o["site"] as? String).map { "site:" + $0 } ?? "download:" + id
        let rule = GallerySiteRule(key: site, connections: given ?? 1, gapMs: (o["gapMs"] as? NSNumber)?.intValue ?? 0)
        return .success(CoreGalleryRequest(id: id, specs: specs, rule: rule))
    }
}

extension NativeHostAPI {
    /// A failure as the callback's error: JSON {message, code, detail?} (src/core/downloads/transfers.ts reads it).
    static func failureJSON(_ message: String, _ code: String, _ detail: [String: String] = [:]) -> String {
        var o: [String: Any] = ["message": message, "code": code]
        if !detail.isEmpty { o["detail"] = detail }
        return jsonText(o) ?? "{\"message\":\"The download failed\",\"code\":\"FAILED\"}"
    }

    static var noId: String { failureJSON("A download id is required", "INVALID_ARGS") }

    static func jsonText(_ value: Any) -> String? {
        guard JSONSerialization.isValidJSONObject(value), let data = try? JSONSerialization.data(withJSONObject: value) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func savedJSON(_ saved: GalleryDownloadResult) -> String {
        let files = saved.files.map { file -> [String: Any] in
            var out: [String: Any] = ["name": file.name, "path": file.path, "bytes": Int(file.bytes)]
            if let problem = file.problem { out["problem"] = problem }
            return out
        }
        let skipped = saved.skipped.map { skip -> [String: Any] in
            ["name": skip.name, "code": skip.code, "message": skip.message, "detail": skip.detail]
        }
        return jsonText(["dir": saved.dir, "files": files, "skipped": skipped]) ?? "{}"
    }

    static func statusJSON(_ st: GalleryDownloadStatus) -> String {
        var out: [String: Any] = [
            "active": st.active,
            "done": st.done,
            "total": st.total,
            "fraction": st.fraction,
            "missing": st.missing,
            "bytes": Double(st.bytes),
            "files": st.files.map { ["name": $0.name, "bytes": Int($0.bytes)] as [String: Any] },
        ]
        if let complete = st.complete { out["complete"] = complete }
        return jsonText(out) ?? "{}"
    }

    // MARK: - Gallery downloader (ERO posts, Manhwa chapters)

    func transfers(in ctx: JSContext) -> JSVal {
        let o = JSVal(newObjectIn: ctx)!
        nonisolated(unsafe) let api = self
        CoreTransferEvents.shared.watchApp()
        let files: @convention(block) (String, JSVal) -> Void = { json, cb in
            nonisolated(unsafe) let callback = cb
            let request: CoreGalleryRequest
            switch CoreGalleryRequest.parse(json) {
            case .success(let r): request = r
            case .failure(let problem): return api.reply(callback, error: Self.failureJSON(problem.message, problem.code))
            }
            let id = request.id
            GalleryDownloader.shared.start(id: id, specs: request.specs, site: request.rule, progress: { done, total, fraction, bytes in
                CoreTransferEvents.send("progress", ["id": id, "done": done, "total": total, "fraction": fraction, "bytes": Double(bytes)])
            }, completion: { result in
                switch result {
                case .success(let saved): api.reply(callback, error: nil, result: Self.savedJSON(saved))
                case .failure(let problem): api.reply(callback, error: Self.failureJSON(problem.message, problem.code, problem.detail))
                }
            })
        }
        set(o, "files", fn(files))
        let cancel: @convention(block) (String, JSVal, JSVal) -> Void = { raw, keep, cb in
            nonisolated(unsafe) let callback = cb
            guard let id = GalleryDownloadStore.cleanId(raw) else { return api.reply(callback, error: Self.noId) }
            GalleryDownloader.shared.cancel(id: id, keep: keep.toBool()) { deleted in api.reply(callback, error: nil, result: deleted) }
        }
        set(o, "cancel", fn(cancel))
        let status: @convention(block) (String, JSVal) -> Void = { raw, cb in
            nonisolated(unsafe) let callback = cb
            guard let id = GalleryDownloadStore.cleanId(raw) else { return api.reply(callback, error: Self.noId) }
            GalleryDownloader.shared.status(id: id) { st in api.reply(callback, error: nil, result: Self.statusJSON(st)) }
        }
        set(o, "status", fn(status))
        let active: @convention(block) (JSVal) -> Void = { cb in
            nonisolated(unsafe) let callback = cb
            GalleryDownloader.shared.activeIds { ids in api.reply(callback, error: nil, result: Self.jsonText(ids) ?? "[]") }
        }
        set(o, "active", fn(active))
        addTransferExtras(to: o)
        addFps60(to: o) // fps60Caps / fps60Convert / fps60Progress / fps60Cancel / remoteVideoInfo (NativeHostAPI+Fps60.swift)
        return o
    }

    /// videoInfo, power, inForeground and listen (kept apart so transfers(in:) stays short).
    private func addTransferExtras(to o: JSVal) {
        nonisolated(unsafe) let api = self
        let videoInfo: @convention(block) (String, String, JSVal) -> Void = { raw, name, cb in
            nonisolated(unsafe) let callback = cb
            guard let id = GalleryDownloadStore.cleanId(raw), GalleryDownloadStore.isPlainName(name) else {
                return api.reply(callback, error: Self.failureJSON("A download id and a plain file name are required", "INVALID_ARGS"))
            }
            GalleryVideoFacts.read(id: id, name: name) { result in
                switch result {
                case .success(let f):
                    let out: [String: Any] = ["width": f.width, "height": f.height, "duration": f.duration.isFinite ? f.duration : 0, "fps": f.fps]
                    api.reply(callback, error: nil, result: Self.jsonText(out) ?? "{}")
                case .failure(let problem): api.reply(callback, error: Self.failureJSON(problem.message, problem.code))
                }
            }
        }
        set(o, "videoInfo", fn(videoInfo))
        let power: @convention(block) (JSVal) -> Void = { cb in
            nonisolated(unsafe) let callback = cb
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    GalleryPower.shared.start()
                    api.reply(callback, error: nil, result: Self.jsonText(GalleryPower.shared.snapshot()) ?? "{}")
                }
            }
        }
        set(o, "power", fn(power))
        let inForeground: @convention(block) () -> Bool = { CoreTransferEvents.shared.inForeground }
        set(o, "inForeground", fn(inForeground))
        let listen: @convention(block) (JSVal) -> Void = { cb in
            nonisolated(unsafe) let callback = cb
            CoreTransferEvents.shared.listen { event, json in
                api.host.queue.async {
                    guard !api.retired else { return }
                    _ = callback.call(withArguments: [event, json])
                }
            }
        }
        set(o, "listen", fn(listen))
    }

    // MARK: - Anime downloader (AnimeAssetDownloads.swift)

    func animeTransfers(in ctx: JSContext) -> JSVal {
        let o = JSVal(newObjectIn: ctx)!
        nonisolated(unsafe) let api = self
        let start: @convention(block) (String, JSVal) -> Void = { json, cb in
            nonisolated(unsafe) let callback = cb
            guard let request = Self.animeRequest(json) else {
                return api.reply(callback, error: Self.failureJSON("This episode has no stream that can be saved", "INVALID_ARGS"))
            }
            Task {
                do {
                    try await AnimeAssetDownloads.shared.start(request)
                    api.reply(callback, error: nil, result: true)
                } catch let failure as AnimeDownloadFailure {
                    api.reply(callback, error: Self.failureJSON(failure.message, failure.code))
                } catch {
                    api.reply(callback, error: Self.failureJSON(error.localizedDescription, "UNSUPPORTED"))
                }
            }
        }
        set(o, "start", fn(start))
        let pause: @convention(block) (String, JSVal) -> Void = { id, cb in
            api.reply(cb, error: nil, result: Self.animeId(id).map { AnimeAssetDownloads.shared.pause($0) } ?? false)
        }
        set(o, "pause", fn(pause))
        let resume: @convention(block) (String, JSVal) -> Void = { id, cb in
            api.reply(cb, error: nil, result: Self.animeId(id).map { AnimeAssetDownloads.shared.resume($0) } ?? false)
        }
        set(o, "resume", fn(resume))
        let remove: @convention(block) (String, JSVal) -> Void = { idsJson, cb in
            nonisolated(unsafe) let callback = cb
            let ids = Self.animeIds(idsJson)
            DispatchQueue.global(qos: .utility).async {
                for id in ids { AnimeAssetDownloads.shared.cancel(id) }
                api.reply(callback, error: nil, result: ids.count)
            }
        }
        set(o, "remove", fn(remove))
        let state: @convention(block) (String, JSVal) -> Void = { idsJson, cb in
            nonisolated(unsafe) let callback = cb
            let ids = Array(Self.animeIds(idsJson).prefix(500))
            Task {
                let items = await AnimeAssetDownloads.shared.state(ids)
                api.reply(callback, error: nil, result: Self.jsonText(items) ?? "[]")
            }
        }
        set(o, "state", fn(state))
        // Saved episodes the core doesn't know (its list was lost or damaged) are deleted; transfers are kept.
        let prune: @convention(block) (String, JSVal) -> Void = { keepJson, cb in
            nonisolated(unsafe) let callback = cb
            // As the plugin's prune: every id the core lists is kept as it is (never filtered, or it would be deleted).
            let keep = Set(Self.jsonStrings(keepJson))
            Task {
                let active = await AnimeAssetDownloads.shared.activeIds()
                let result = AnimeDownloadStore.prune(keep: keep.union(active))
                let out: [String: Any] = ["removed": result.removed, "bytes": NSNumber(value: result.bytes)]
                api.reply(callback, error: nil, result: Self.jsonText(out) ?? "{}")
            }
        }
        set(o, "prune", fn(prune))
        return o
    }

    /// A download id from the core: folder-safe, as the core makes them.
    static func animeId(_ raw: String) -> String? {
        GalleryDownloadStore.cleanId(raw) == raw ? raw : nil
    }

    static func animeIds(_ json: String) -> [String] {
        jsonStrings(json).compactMap(animeId)
    }

    static func jsonStrings(_ json: String) -> [String] {
        guard let data = json.data(using: .utf8), let list = (try? JSONSerialization.jsonObject(with: data)) as? [Any] else { return [] }
        return list.compactMap { $0 as? String }
    }

    /// JSON {id, url, headers, audio, maxHeight?, cellular, title}, checked like AnimeDownloadsPlugin.start.
    static func animeRequest(_ json: String) -> AnimeDownloadRequest? {
        guard let data = json.data(using: .utf8), let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let id = (o["id"] as? String).flatMap(animeId),
              let raw = o["url"] as? String, raw.count < 4096, let url = URL(string: raw), url.scheme?.lowercased() == "https", url.host != nil else {
            return nil
        }
        var headers: [String: String] = [:]
        for (key, value) in o["headers"] as? [String: Any] ?? [:] {
            guard AnimeJS.allowedHeaders.contains(key), let text = value as? String, text.count <= 512,
                  !text.contains("\r"), !text.contains("\n") else { continue }
            headers[key] = text
        }
        let height = (o["maxHeight"] as? NSNumber)?.intValue
        return AnimeDownloadRequest(
            id: id,
            url: url,
            headers: headers,
            audio: o["audio"] as? String == "dub" ? "dub" : "sub",
            maxHeight: height.flatMap { $0 >= 144 && $0 <= 4320 ? $0 : nil },
            cellular: o["cellular"] as? Bool ?? false,
            title: String((o["title"] as? String ?? "Episode").prefix(200))
        )
    }
}
