//
//  GalleryDownloadManifest.swift — what a post's download folder holds, so a download can resume instead of starting
//  over: a hidden ".manifest.json" (the files the post should have, the ones left out on purpose, done or not), and
//  the check of the files already there (present, not empty, and for a video, playable in AVFoundation). Files are
//  only ever moved into the folder whole (URLSession's finished temp file, HLS's hidden ".<name>.remux.part.mp4"
//  renamed), so a file that is there was saved completely; ".part" and hidden ".remux." / ".convert." leftovers of a
//  cut-off run are deleted. GalleryDownloader uses it.
//

import AVFoundation
import Foundation

struct GalleryDownloadManifest: Codable, Sendable {
    /// Every file name the post's download asked for.
    var expected: [String]
    /// Names left out on purpose (protected, live or unreadable streams).
    var skipped: [String]
    /// True once every expected file was saved or skipped.
    var complete: Bool
}

/// What downloadStatus reports for one id.
struct GalleryDownloadStatus: Sendable {
    let active: Bool
    let done: Int
    let total: Int
    let fraction: Double
    /// nil: no manifest (a folder saved by an older build).
    let complete: Bool?
    /// Expected, not skipped and not on disk.
    let missing: Int
    let files: [GalleryDownloadedFile]
    /// Bytes this run has so far (finished files + what the running ones received): the page's stall check compares
    /// two readings, and a fraction alone moves too little on a multi-GB file over slow Wi-Fi to tell.
    var bytes: Int64 = 0
}

/// The files already in a folder: the complete ones (kept and skipped) and the ones that must be downloaded again.
struct GalleryFolderCheck: Sendable {
    let complete: [String: GalleryDownloadedFile]
    let redo: Set<String>
}

enum GalleryDownloadFolder {
    static let manifestName = ".manifest.json"

    static func readManifest(_ dir: URL) -> GalleryDownloadManifest? {
        guard let data = try? Data(contentsOf: dir.appendingPathComponent(manifestName, isDirectory: false)) else { return nil }
        return try? JSONDecoder().decode(GalleryDownloadManifest.self, from: data)
    }

    static func writeManifest(_ manifest: GalleryDownloadManifest, to dir: URL) {
        guard let data = try? JSONEncoder().encode(manifest) else { return }
        let url = dir.appendingPathComponent(manifestName, isDirectory: false)
        try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    /// A whole saved file: a regular, non-empty file named `name` (never a hidden or ".part" file).
    static func savedFile(_ dir: URL, _ name: String) -> GalleryDownloadedFile? {
        guard !name.hasPrefix("."), !name.hasSuffix(".part") else { return nil }
        let url = dir.appendingPathComponent(name, isDirectory: false)
        guard let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]), values.isRegularFile == true else { return nil }
        let size = Int64(values.fileSize ?? 0)
        return size > 0 ? GalleryDownloadedFile(name: name, path: url.path, bytes: size) : nil
    }

    /// Video names AVFoundation reads (others are taken as they are: the web view plays them itself).
    static func isAVVideo(_ name: String) -> Bool {
        ["mp4", "m4v", "mov"].contains((name as NSString).pathExtension.lowercased())
    }

    /// Which wanted files are already there. A video that AVFoundation can't load as playable is downloaded again.
    static func check(_ specs: [GalleryDownloadSpec], in dir: URL) async -> GalleryFolderCheck {
        var complete: [String: GalleryDownloadedFile] = [:]
        var redo = Set<String>()
        for spec in specs {
            guard let file = savedFile(dir, spec.name) else { continue }
            if !isAVVideo(spec.name) {
                complete[spec.name] = file
                continue
            }
            let playable = (try? await AVURLAsset(url: URL(fileURLWithPath: file.path)).load(.isPlayable)) ?? false
            if playable { complete[spec.name] = file } else { redo.insert(spec.name) }
        }
        return GalleryFolderCheck(complete: complete, redo: redo)
    }

    /// Deletes the leftovers of a cut-off run: ".part" files (older builds) and hidden half-written files
    /// (isHalfWritten). Whole files and the manifest stay.
    static func removeLeftovers(_ dir: URL) {
        let fm = FileManager.default
        guard let names = try? fm.contentsOfDirectory(atPath: dir.path) else { return }
        for name in names where name.hasSuffix(".part") || isHalfWritten(name) {
            // The file a 60 fps conversion is writing right now (GalleryFps60.swift) is not a leftover.
            if GalleryFps60.shared.isWriting(folder: dir.lastPathComponent, name: name) { continue }
            try? fm.removeItem(at: dir.appendingPathComponent(name, isDirectory: false))
        }
    }

    /// A hidden half-written file a cut-off run left: ".<name>.remux.*" / ".<name>.convert.*" (GalleryNormalize.swift)
    /// or ".<name>.enhancing.*" (the offline Enhance of older builds, removed). Saved files are never hidden
    /// (savedFile refuses names starting with "."), so this never matches a download itself.
    static func isHalfWritten(_ name: String) -> Bool {
        name.hasPrefix(".") && (name.contains(".enhancing.") || name.contains(".remux.") || name.contains(".convert."))
    }

    /// Deletes the half-written files (isHalfWritten) of every download folder except `skip` (ids running now).
    /// Returns how many went and their bytes.
    static func sweepHalfWritten(skip: Set<String>) -> (removed: Int, bytes: Int64) {
        guard let root = try? GalleryDownloadStore.root() else { return (0, 0) }
        let fm = FileManager.default
        var removed = 0
        var bytes: Int64 = 0
        for folder in (try? fm.contentsOfDirectory(atPath: root.path)) ?? [] where !skip.contains(folder) {
            let dir = root.appendingPathComponent(folder, isDirectory: true)
            for name in (try? fm.contentsOfDirectory(atPath: dir.path)) ?? [] where isHalfWritten(name) {
                if GalleryFps60.shared.isWriting(folder: folder, name: name) { continue } // a 60 fps conversion running now
                let url = dir.appendingPathComponent(name, isDirectory: false)
                let size = Int64((try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0)
                if (try? fm.removeItem(at: url)) != nil {
                    removed += 1
                    bytes += size
                }
            }
        }
        return (removed, bytes)
    }

    /// The whole saved files of a folder (no hidden files, no leftovers).
    static func files(_ dir: URL) -> [GalleryDownloadedFile] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        return names.sorted().compactMap { savedFile(dir, $0) }
    }

    /// The folder's state as the page sees it when nothing runs for it.
    static func status(id: String, active: (done: Int, total: Int, fraction: Double)?) -> GalleryDownloadStatus {
        guard let dir = try? GalleryDownloadStore.folder(for: id), FileManager.default.fileExists(atPath: dir.path) else {
            return GalleryDownloadStatus(active: active != nil, done: active?.done ?? 0, total: active?.total ?? 0,
                                         fraction: active?.fraction ?? 0, complete: active == nil ? nil : false, missing: 0, files: [])
        }
        let saved = files(dir)
        let manifest = readManifest(dir)
        var missing = 0
        if let manifest {
            let present = Set(saved.map(\.name))
            let skipped = Set(manifest.skipped)
            missing = manifest.expected.filter { !present.contains($0) && !skipped.contains($0) }.count
        }
        let total = active?.total ?? (manifest?.expected.count ?? saved.count)
        return GalleryDownloadStatus(active: active != nil, done: active?.done ?? saved.count, total: total,
                                     fraction: active?.fraction ?? (manifest?.complete == true ? 1 : 0), complete: manifest?.complete,
                                     missing: missing, files: saved)
    }
}
