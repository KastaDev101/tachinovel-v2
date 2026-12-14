//
//  CorePluginGallery.swift — more ERO › Downloads calls of TachiNativePlugin (listed in its pluginMethods,
//  CorePlugin.swift): the download queue's resume and adopt checks (downloadStatus, activeDownloads), the phone's
//  power, heat and network (powerState + "galleryPowerState"), and the clean-up of half-written files.
//

@preconcurrency import Capacitor
import Foundation

extension TachiNativePlugin {
    /// { active, done, total, fraction, complete?, missing, files: [{ name, bytes }] } for download `id`: running now,
    /// and what its folder holds (complete: every file of its manifest saved or skipped; absent for older folders).
    @objc func downloadStatus(_ call: CAPPluginCall) {
        guard let id = GalleryDownloadStore.cleanId(call.getString("id")) else {
            call.reject("A download id is required", "INVALID_ARGS")
            return
        }
        GalleryDownloader.shared.status(id: id) { st in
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
            call.resolve(out)
        }
    }

    /// { ids } of downloads running natively right now (the page adopts them after a reload).
    @objc func activeDownloads(_ call: CAPPluginCall) {
        GalleryDownloader.shared.activeIds { ids in call.resolve(["ids": ids]) }
    }

    /// { thermal: "nominal" | "fair" | "serious" | "critical", lowPower, cellular, networkKnown }; starts
    /// "galleryPowerState".
    @objc func powerState(_ call: CAPPluginCall) {
        let events = PluginEvents(self)
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                GalleryPower.shared.start(events)
                call.resolve(GalleryPower.shared.snapshot())
            }
        }
    }

    /// Deletes the hidden half-written files a remux or convert (or the offline Enhance of older builds) left when the
    /// app was closed mid-run, in every download folder not downloading now; saved files are never touched:
    /// { removed, bytes }.
    @objc func downloadsCleanup(_ call: CAPPluginCall) {
        GalleryDownloader.shared.sweepLeftovers { removed, bytes in
            call.resolve(["removed": removed, "bytes": Double(bytes)])
        }
    }
}
