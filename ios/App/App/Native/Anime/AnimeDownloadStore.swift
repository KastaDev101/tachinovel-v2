//
//  AnimeDownloadStore.swift — where saved anime episodes live: Library/Application Support/AnimeDownloads/<id>/
//  episode.movpkg (not Documents, so the Files app never lists them), excluded from iCloud/device backup, file
//  protection "complete until first unlock": the same rules as gallery downloads (GalleryDownloads.swift). The page
//  keeps the file:// address it was handed; an app update can move the app's container, so an address is re-rooted
//  here (`localURL`) and only packages inside this folder are ever opened by the player.
//

import AVFoundation
import Foundation

struct AnimeDownloadFailure: Error, Sendable {
    let message: String
    let code: String
}

enum AnimeDownloadStore {
    static let packageName = "episode.movpkg"

    /// Library/Application Support/AnimeDownloads, created when missing and always excluded from backup.
    static func root() throws -> URL {
        let fm = FileManager.default
        let support = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        var dir = support.appendingPathComponent("AnimeDownloads", isDirectory: true)
        if !fm.fileExists(atPath: dir.path) {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: GalleryDownloadStore.protection)
        }
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try dir.setResourceValues(values)
        return dir
    }

    static func folder(for id: String) throws -> URL {
        try root().appendingPathComponent(id, isDirectory: true)
    }

    /// The saved package of `id`, when it is there.
    static func saved(_ id: String) -> URL? {
        guard let dir = try? folder(for: id) else { return nil }
        let package = dir.appendingPathComponent(packageName, isDirectory: true)
        return FileManager.default.fileExists(atPath: package.path) ? package : nil
    }

    /// Moves a finished download into the episode's folder (replacing an older copy); returns where it is now.
    static func place(_ location: URL, id: String) throws -> URL {
        let fm = FileManager.default
        let dir = try folder(for: id)
        if !fm.fileExists(atPath: dir.path) {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: GalleryDownloadStore.protection)
        }
        let dest = dir.appendingPathComponent(packageName, isDirectory: true)
        if fm.fileExists(atPath: dest.path) { try fm.removeItem(at: dest) }
        try fm.moveItem(at: location, to: dest)
        try? fm.setAttributes(GalleryDownloadStore.protection, ofItemAtPath: dest.path)
        return dest
    }

    static func remove(_ id: String) {
        guard let dir = try? folder(for: id), FileManager.default.fileExists(atPath: dir.path) else { return }
        try? FileManager.default.removeItem(at: dir)
    }

    /// Bytes of every file under `url` (a package is a folder).
    static func size(of url: URL) -> Int64 {
        let keys: [URLResourceKey] = [.fileSizeKey, .isRegularFileKey]
        guard let walker = FileManager.default.enumerator(at: url, includingPropertiesForKeys: keys) else { return 0 }
        var total: Int64 = 0
        for case let file as URL in walker {
            guard let values = try? file.resourceValues(forKeys: Set(keys)), values.isRegularFile == true else { continue }
            total += Int64(values.fileSize ?? 0)
        }
        return total
    }

    /// Deletes episode folders whose id isn't in `keep` (the core's list plus running transfers) and that haven't
    /// changed in the last hour; returns how many and the bytes freed.
    static func prune(keep: Set<String>, now: Date = Date()) -> (removed: Int, bytes: Int64) {
        let fm = FileManager.default
        guard let dir = try? root(),
              let entries = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.isDirectoryKey, .contentModificationDateKey])
        else { return (0, 0) }
        var removed = 0
        var bytes: Int64 = 0
        for entry in entries {
            let id = entry.lastPathComponent
            guard GalleryDownloadStore.cleanId(id) == id, !keep.contains(id),
                  let values = try? entry.resourceValues(forKeys: [.isDirectoryKey, .contentModificationDateKey]),
                  values.isDirectory == true else { continue }
            if let changed = values.contentModificationDate, now.timeIntervalSince(changed) < 3600 { continue }
            let folderBytes = size(of: entry)
            guard (try? fm.removeItem(at: entry)) != nil else { continue }
            removed += 1
            bytes += folderBytes
        }
        return (removed, bytes)
    }

    /// Every saved episode, in bytes.
    static func usage() -> Int64 {
        guard let dir = try? root() else { return 0 }
        return size(of: dir)
    }

    /// A saved episode's address from the page ("file://…/AnimeDownloads/<id>/episode.movpkg"), re-rooted in this
    /// app's current container; nil for anything else or a package that is gone.
    static func localURL(_ raw: String?) -> URL? {
        guard let raw, raw.count < 4096, let url = URL(string: raw), url.isFileURL else { return nil }
        let parts = url.standardizedFileURL.pathComponents
        guard parts.count >= 3, parts[parts.count - 3] == "AnimeDownloads", parts[parts.count - 1] == packageName else { return nil }
        let id = parts[parts.count - 2]
        guard GalleryDownloadStore.cleanId(id) == id else { return nil }
        return saved(id)
    }

    /// A saved episode holds one audio track (the one picked when it was downloaded): select it, so the player never
    /// asks for an audio rendition that was not saved (offline that would stall).
    @MainActor
    static func selectSavedAudio(_ asset: AVURLAsset, in item: AVPlayerItem) {
        Task { @MainActor in
            guard let group = try? await asset.loadMediaSelectionGroup(for: .audible),
                  let option = asset.assetCache?.mediaSelectionOptions(in: group).first else { return }
            item.select(option, in: group)
        }
    }
}
