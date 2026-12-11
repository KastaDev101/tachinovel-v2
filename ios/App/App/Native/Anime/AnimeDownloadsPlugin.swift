//
//  AnimeDownloadsPlugin.swift — Capacitor plugin "AnimeDownloads" (JS side: src/ui/anime/downloads.ts).
//  start(plan) begins saving one episode (AnimeAssetDownloads.swift); pause / resume / cancel control it; remove
//  deletes saved episodes; state(ids) says what the app knows of each id (after a relaunch the page asks before it
//  trusts the core's "running"); usage() is the bytes saved; prune(keep) deletes saved episodes the core doesn't
//  know. Listeners: "progress" { id, fraction, bytes } and "finished" { id, ok, path, bytes, error, code }. Saved
//  files: Library/Application Support/AnimeDownloads, excluded from backup (AnimeDownloadStore.swift).
//

@preconcurrency import Capacitor
import Foundation

@objc(AnimeDownloadsPlugin)
public class AnimeDownloadsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AnimeDownloadsPlugin"
    public let jsName = "AnimeDownloads"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pause", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "resume", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "state", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "usage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "prune", returnType: CAPPluginReturnPromise),
    ]

    override public func load() {
        AnimeAssetDownloads.shared.attach(PluginEvents(self))
    }

    /// A download id from the page: folder-safe, as the core makes them.
    private func downloadId(_ call: CAPPluginCall) -> String? {
        guard let raw = call.getString("id"), GalleryDownloadStore.cleanId(raw) == raw else {
            call.reject("A download id is required", "INVALID_ARGS")
            return nil
        }
        return raw
    }

    @objc func start(_ call: CAPPluginCall) {
        let o = call.jsObjectRepresentation
        guard let id = downloadId(call) else { return }
        guard let url = AnimeJS.https(AnimeJS.string(o, "url")) else {
            call.reject("This episode has no stream that can be saved", "INVALID_ARGS")
            return
        }
        let request = AnimeDownloadRequest(
            id: id,
            url: url,
            headers: AnimeJS.headers(o["headers"]),
            audio: AnimeJS.string(o, "audio") == "dub" ? "dub" : "sub",
            maxHeight: AnimeJS.int(o, "maxHeight").flatMap { $0 >= 144 && $0 <= 4320 ? $0 : nil },
            cellular: AnimeJS.bool(o, "cellular", false),
            title: String((AnimeJS.string(o, "title") ?? "Episode").prefix(200))
        )
        Task {
            do {
                try await AnimeAssetDownloads.shared.start(request)
                call.resolve(["started": true])
            } catch let failure as AnimeDownloadFailure {
                call.reject(failure.message, failure.code)
            } catch {
                call.reject(error.localizedDescription, "UNSUPPORTED")
            }
        }
    }

    @objc func pause(_ call: CAPPluginCall) {
        guard let id = downloadId(call) else { return }
        call.resolve(["paused": AnimeAssetDownloads.shared.pause(id)])
    }

    @objc func resume(_ call: CAPPluginCall) {
        guard let id = downloadId(call) else { return }
        call.resolve(["resumed": AnimeAssetDownloads.shared.resume(id)])
    }

    @objc func cancel(_ call: CAPPluginCall) {
        guard let id = downloadId(call) else { return }
        DispatchQueue.global(qos: .utility).async {
            AnimeAssetDownloads.shared.cancel(id)
            call.resolve()
        }
    }

    @objc func remove(_ call: CAPPluginCall) {
        let ids = (call.getArray("ids") ?? []).compactMap { $0 as? String }.filter { GalleryDownloadStore.cleanId($0) == $0 }
        DispatchQueue.global(qos: .utility).async {
            for id in ids { AnimeAssetDownloads.shared.cancel(id) }
            call.resolve(["removed": ids.count])
        }
    }

    @objc func state(_ call: CAPPluginCall) {
        let ids = (call.getArray("ids") ?? []).compactMap { $0 as? String }.filter { GalleryDownloadStore.cleanId($0) == $0 }
        Task {
            // Waits until the transfers of an earlier run are known (none is reported "missing" by mistake).
            call.resolve(["items": await AnimeAssetDownloads.shared.state(Array(ids.prefix(500)))])
        }
    }

    /// Deletes saved episodes the core no longer knows (its list was lost or damaged), like the manga rebuild:
    /// `keep` = every id in the core's list. Folders with a transfer, or changed in the last hour, are left alone.
    @objc func prune(_ call: CAPPluginCall) {
        let keep = Set((call.getArray("keep") ?? []).compactMap { $0 as? String })
        Task {
            let active = await AnimeAssetDownloads.shared.activeIds()
            let result = AnimeDownloadStore.prune(keep: keep.union(active))
            call.resolve(["removed": result.removed, "bytes": NSNumber(value: result.bytes)])
        }
    }

    @objc func usage(_ call: CAPPluginCall) {
        DispatchQueue.global(qos: .utility).async {
            call.resolve(["bytes": NSNumber(value: AnimeDownloadStore.usage())])
        }
    }
}
