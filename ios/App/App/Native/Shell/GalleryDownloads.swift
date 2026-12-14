//
//  GalleryDownloads.swift — private downloads of gallery photos and videos, kept inside the app only:
//  Library/Application Support/GalleryDownloads/<id>/ (not Documents, so the Files app never lists them; Photos
//  is never touched; Spotlight doesn't index app containers), excluded from iCloud/device backup, file protection
//  "complete until first unlock". JS side: TachiNative.downloadFiles / cancelDownload / deleteDownload /
//  downloadsUsage / downloadsDir and the "galleryDownloadProgress" event (src/ui/native/prelude.ts). A spec with
//  `hls` is an .m3u8 stream saved as one MP4 by GalleryHLSTask (GalleryHLS.swift); a protected or unreadable stream
//  is skipped (reported in the result) instead of failing the whole download. This file: the specs, results and the
//  folder rules; the downloader itself is GalleryDownloader.swift, the resume manifest GalleryDownloadManifest.swift.
//

import Foundation

struct GalleryDownloadSpec: Sendable {
    let url: URL
    /// Already GalleryVideo.safeHeaders (Referer / Origin / User-Agent only).
    let headers: [String: String]
    let name: String
    /// An HEVC MP4 tagged 'hev1': renamed to 'hvc1' inside 'moov' once saved (GalleryRetag.swift).
    let retag: Bool
    /// An HLS playlist: its pieces are fetched and saved as one MP4 named `name` (GalleryHLS.swift).
    let hls: Bool
    /// false: Wi-Fi only (the page's "Download on" setting); requests never go over cellular.
    var cellular = true
    /// HLS pieces fetched at once (1-4); pieces are still written in order.
    var parallel = 4
}

struct GalleryDownloadedFile: Sendable {
    let name: String
    let path: String
    var bytes: Int64
    /// A format the iPhone can't decode at all (e.g. VP9): kept as it is, the reason goes to Diagnostics.
    var problem: String?
}

/// A file left out on purpose (a protected, live or unreadable stream); the rest of the download went on.
struct GalleryDownloadSkip: Sendable {
    let name: String
    let code: String
    let message: String
    /// GalleryDownloadFailure.detail (the page's Download Problems list).
    var detail: [String: String] = [:]
}

struct GalleryDownloadResult: Sendable {
    let dir: String
    let files: [GalleryDownloadedFile]
    let skipped: [GalleryDownloadSkip]
}

struct GalleryDownloadFailure: Error, Sendable {
    let message: String
    let code: String
    /// What exactly failed, for the page's Download Problems list (src/ui/media/download-problems.ts): "step" (playlist,
    /// pieces, remux, check copy, Apple download, export, …), "kind" (hls-ts, hls-fmp4, hls-packed-audio, file), "http",
    /// "errorDomain" / "errorCode" / "error" (the native error), "bytes", "pieces", … Sent as the rejection's data.detail.
    var detail: [String: String] = [:]
}

extension GalleryDownloadFailure {
    /// The same failure with `extra` added (keys already set stay).
    func adding(_ extra: [String: String]) -> GalleryDownloadFailure {
        var out = self
        for (key, value) in extra where out.detail[key] == nil { out.detail[key] = value }
        return out
    }

    /// A native error's domain, code and text (and its underlying error), for `detail`.
    static func describe(_ error: any Error) -> [String: String] {
        let ns = error as NSError
        var out = ["errorDomain": ns.domain, "errorCode": String(ns.code), "error": ns.localizedDescription]
        if let reason = ns.localizedFailureReason { out["errorReason"] = reason }
        if let under = ns.userInfo[NSUnderlyingErrorKey] as? NSError {
            out["underlying"] = "\(under.domain) \(under.code): \(under.localizedDescription)"
        }
        return out
    }

    /// A file that couldn't be saved: NO_SPACE when the iPhone is full (the core and the page wait for free space
    /// without using up a try, src/core/download-codes.ts), else SAVE_FAILED.
    static func saveFailed(_ message: String, _ error: any Error) -> GalleryDownloadFailure {
        isOutOfSpace(error)
            ? GalleryDownloadFailure(message: "Waiting for free space on the iPhone", code: "NO_SPACE", detail: describe(error))
            : GalleryDownloadFailure(message: message, code: "SAVE_FAILED", detail: describe(error))
    }

    static func isOutOfSpace(_ error: any Error) -> Bool {
        let ns = error as NSError
        if ns.domain == NSCocoaErrorDomain && ns.code == NSFileWriteOutOfSpaceError { return true }
        if ns.domain == NSPOSIXErrorDomain && ns.code == Int(ENOSPC) { return true }
        if let under = ns.userInfo[NSUnderlyingErrorKey] as? NSError, under !== ns { return isOutOfSpace(under) }
        return false
    }
}

enum GalleryDownloadStore {
    /// A sanity cap on one file (long X videos pass 2 GB); the real limit is the iPhone's free space (spaceCheck).
    static let maxFileBytes: Int64 = 16 * 1024 * 1024 * 1024

    static func tooLarge(_ name: String) -> GalleryDownloadFailure {
        GalleryDownloadFailure(message: "\(name): larger than 16 GB", code: "TOO_LARGE")
    }

    /// NO_SPACE (the core waits for space without using a try) when `needed` bytes won't fit with 1 GB to spare;
    /// nil when it fits or the free space can't be read.
    static func spaceCheck(_ name: String, needed: Int64, in dir: URL) -> GalleryDownloadFailure? {
        let key = URLResourceKey.volumeAvailableCapacityForImportantUsageKey
        guard let free = try? dir.resourceValues(forKeys: [key]).volumeAvailableCapacityForImportantUsage else { return nil }
        let spare: Int64 = 1024 * 1024 * 1024
        guard needed + spare > free else { return nil }
        let gb = String(format: "%.1f", Double(needed) / 1_073_741_824)
        return GalleryDownloadFailure(message: "Waiting for free space on the iPhone (\(name) needs \(gb) GB)", code: "NO_SPACE",
                                      detail: ["needed": String(needed), "free": String(free)])
    }
    static var protection: [FileAttributeKey: Any] { [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication] }

    /// Library/Application Support/GalleryDownloads, created when missing and always excluded from backup.
    static func root() throws -> URL {
        let fm = FileManager.default
        let support = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        var dir = support.appendingPathComponent("GalleryDownloads", isDirectory: true)
        if !fm.fileExists(atPath: dir.path) {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: protection)
        }
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try dir.setResourceValues(values)
        return dir
    }

    /// The download id as a folder name: only [A-Za-z0-9_-], at most 100 characters; nil when nothing is left.
    static func cleanId(_ raw: String?) -> String? {
        guard let raw else { return nil }
        var out = ""
        for scalar in raw.unicodeScalars {
            switch scalar.value {
            case 0x30 ... 0x39, 0x41 ... 0x5A, 0x61 ... 0x7A, 0x2D, 0x5F: // 0-9 A-Z a-z - _
                out.unicodeScalars.append(scalar)
            default:
                break
            }
            if out.unicodeScalars.count >= 100 { break }
        }
        return out.isEmpty ? nil : out
    }

    /// A plain file name: no slashes, no "..", no control characters, at most 120 characters.
    static func isPlainName(_ name: String) -> Bool {
        if name.isEmpty || name.count > 120 || name == "." { return false }
        if name.contains("/") || name.contains("\\") || name.contains("..") || name.contains(":") { return false }
        return !name.unicodeScalars.contains { $0.value < 0x20 || $0.value == 0x7F }
    }

    static func folder(for id: String) throws -> URL {
        try root().appendingPathComponent(id, isDirectory: true)
    }

    static func removeFolder(for id: String) {
        guard let dir = try? folder(for: id) else { return }
        if FileManager.default.fileExists(atPath: dir.path) { try? FileManager.default.removeItem(at: dir) }
    }

    /// Folders of Manhwa chapter downloads (src/core/manga/downloads.ts MANGA_DL_PREFIX): counted in Manhwa › Downloads.
    static let mangaPrefix = "mg-"

    /// Total size of every saved gallery file (ERO › Downloads; Manhwa chapter folders are left out).
    static func usage() -> Int64 {
        guard let dir = try? root(),
              let walker = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: [.fileSizeKey, .isRegularFileKey]) else { return 0 }
        var total: Int64 = 0
        for case let file as URL in walker {
            if walker.level == 1, file.lastPathComponent.hasPrefix(mangaPrefix) {
                walker.skipDescendants()
                continue
            }
            guard let values = try? file.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey]), values.isRegularFile == true else { continue }
            total += Int64(values.fileSize ?? 0)
        }
        return total
    }

    /// A file:// address the player may open: an existing regular file inside GalleryDownloads (after "..",
    /// "." and symbolic links are resolved). Anything else is refused.
    static func playableFile(_ url: URL) -> Result<URL, GalleryDownloadFailure> {
        guard url.isFileURL else { return .failure(GalleryDownloadFailure(message: "Not a file address", code: "INVALID_ARGS")) }
        guard let dir = try? root() else { return .failure(GalleryDownloadFailure(message: "The downloads folder is unavailable", code: "UNAVAILABLE")) }
        let rootPath = dir.standardizedFileURL.resolvingSymlinksInPath().path
        let file = url.standardizedFileURL.resolvingSymlinksInPath()
        guard file.path.hasPrefix(rootPath + "/") else {
            return .failure(GalleryDownloadFailure(message: "Only saved gallery downloads can be played from a file", code: "INVALID_ARGS"))
        }
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: file.path, isDirectory: &isDir), !isDir.boolValue else {
            return .failure(GalleryDownloadFailure(message: "The saved video is missing", code: "NOT_FOUND"))
        }
        return .success(file)
    }

    /// Checks a finished download and moves it into `dir` as `spec.name`. Throws GalleryDownloadFailure.
    static func place(_ location: URL, response: URLResponse?, into dir: URL, spec: GalleryDownloadSpec) throws -> GalleryDownloadedFile {
        let fm = FileManager.default
        guard let http = response as? HTTPURLResponse else {
            throw GalleryDownloadFailure(message: "\(spec.name): no HTTP response", code: "NETWORK")
        }
        guard (200 ... 299).contains(http.statusCode) else {
            throw GalleryDownloadFailure(message: "\(spec.name): the server answered HTTP \(http.statusCode)", code: "HTTP_\(http.statusCode)",
                                         detail: ["http": String(http.statusCode)])
        }
        if let landed = http.url, landed.scheme?.lowercased() != "https" {
            throw GalleryDownloadFailure(message: "\(spec.name): redirected to a non-https address", code: "INSECURE")
        }
        let size = ((try? fm.attributesOfItem(atPath: location.path))?[.size] as? NSNumber)?.int64Value ?? 0
        if size <= 0 { throw GalleryDownloadFailure(message: "\(spec.name): the server sent an empty file", code: "EMPTY") }
        if size > maxFileBytes { throw tooLarge(spec.name) }
        if http.mimeType?.lowercased() == "text/html" || looksLikeHTML(location) {
            throw GalleryDownloadFailure(message: "\(spec.name): the server sent a web page instead of the file", code: "HTML")
        }
        let dest = dir.appendingPathComponent(spec.name, isDirectory: false)
        do {
            if fm.fileExists(atPath: dest.path) { try fm.removeItem(at: dest) }
            try fm.moveItem(at: location, to: dest)
            try fm.setAttributes(protection, ofItemAtPath: dest.path)
        } catch {
            throw GalleryDownloadFailure.saveFailed("\(spec.name): could not be saved (\(error.localizedDescription))", error)
        }
        if spec.retag {
            do {
                try RetagPatch.patchMP4File(at: dest)
            } catch {
                throw GalleryDownloadFailure(message: "\(spec.name): could not fix the video tag (\(error.localizedDescription))", code: "SAVE_FAILED")
            }
        }
        return GalleryDownloadedFile(name: spec.name, path: dest.path, bytes: size)
    }

    /// True when the file starts like an HTML page (a login or error page served with a 200).
    static func looksLikeHTML(_ file: URL) -> Bool {
        guard let handle = try? FileHandle(forReadingFrom: file) else { return false }
        defer { try? handle.close() }
        guard var head = try? handle.read(upToCount: 512), !head.isEmpty else { return false }
        if head.starts(with: [0xEF, 0xBB, 0xBF]) { head = Data(head.dropFirst(3)) } // UTF-8 byte order mark
        // Latin-1 maps every byte, so a cut-off UTF-8 character at the end can't make this fail.
        let text = (String(bytes: head, encoding: .isoLatin1) ?? "").lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
        return text.hasPrefix("<!doctype html") || text.hasPrefix("<html") || text.hasPrefix("<head") || text.hasPrefix("<body")
    }
}
