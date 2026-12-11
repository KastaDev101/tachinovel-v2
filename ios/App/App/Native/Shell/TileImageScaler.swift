//
//  TileImageScaler.swift — grid covers decoded at the tile's own pixel size, for the image relay (MangaImageProxy).
//  A cover tile asks for tnimg://i?u=<url>&t=<w>x<h>[&b=<rrggbb>], where t is the tile's size in device pixels
//  and b the opaque colour behind it in the current colour scheme (src/ui/tile-image.ts). Many sites only have the
//  full picture: a 2400 x 1600 photo, a 2667 x 4000 poster or a
//  10 MB animated GIF. WebKit decodes those at full size: a 2667 x 4000 cover is 42 MB of bitmap, and an animated GIF
//  keeps decoding frames. That costs memory and frame time while a grid scrolls at 120 Hz.
//  ImageIO instead makes a thumbnail just big enough to cover the tile (object-fit: cover, never upscaled), off the
//  main thread, using only the first frame of an animated picture (the post itself still plays it). The result is
//  kept on disk (Caches/tnthumb; the least recently used files are trimmed past `diskCap`), so a revisit reads a small
//  file and makes no request. A picture already about the tile's size is passed through untouched, with no re-encode.
//

import CoreGraphics
import CryptoKit
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// A cover tile's size in device pixels (the t= query item of a tnimg:// address) and the colour behind it (b=).
struct TileBox: Sendable, Equatable {
    let width: Int
    let height: Int
    /// 0xRRGGBB the tile's picture sits on in the current colour scheme (nil: unknown, faint alpha stays PNG).
    var background: UInt32?

    /// "600x800" (+ "f2f1f6") → a box; nil when absent, malformed or outside sane tile sizes.
    static func parse(_ value: String?, background: String? = nil) -> TileBox? {
        guard let value else { return nil }
        let parts = value.split(separator: "x")
        guard parts.count == 2, let w = Int(parts[0]), let h = Int(parts[1]),
              (16...2048).contains(w), (16...2048).contains(h) else { return nil }
        let color = background.flatMap { $0.count == 6 ? UInt32($0, radix: 16) : nil }
        return TileBox(width: w, height: h, background: color)
    }

    /// The long side a `width` x `height` picture needs to cover this box (object-fit: cover), or nil when it is
    /// already within `slack` of that size (it passes through: re-encoding would only lose quality).
    func longSide(width: Int, height: Int, slack: Double = 1.25) -> Int? {
        guard width > 0, height > 0 else { return nil }
        let scale = max(Double(self.width) / Double(width), Double(self.height) / Double(height))
        guard scale * slack < 1 else { return nil }
        return Int((Double(max(width, height)) * scale).rounded(.up))
    }
}

final class TileImageScaler: @unchecked Sendable {
    static let shared = TileImageScaler()
    /// Disk budget for the small covers (trimmed to three quarters of it, least recently used first).
    static let diskCap = 200 * 1024 * 1024
    static let jpegQuality = 0.85
    /// Trim the folder once per this many new files (and once at first use).
    static let trimEvery = 64
    /// The answer to tnimg://i?probe=tile, a 1 x 1 PNG: the page loads it to learn this build scales cover tiles
    /// (src/ui/tile-image.ts; older builds fail it, and covers keep their plain addresses there).
    static let probePNG = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=") ?? Data()

    private struct CachedFile {
        let file: URL
        let used: Date
        let size: Int
    }

    private let queue: OperationQueue
    private let lock = NSLock()
    private var storesSinceTrim = 0
    let folder: URL?

    private init() {
        queue = OperationQueue()
        queue.name = "app.tachinovel.tile-scale"
        // Two decodes at a time, below the UI: a grid's covers arrive a few at a time anyway.
        queue.maxConcurrentOperationCount = 2
        queue.qualityOfService = .utility
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
        folder = caches?.appendingPathComponent("tnthumb", isDirectory: true)
        if let folder { try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) }
        queue.addOperation { [self] in self.trim() }
    }

    /// The small cover made earlier for this picture and tile size, read off the main thread (nil: not made yet).
    func cached(_ url: String, box: TileBox, done: @escaping @Sendable (Data?) -> Void) {
        queue.addOperation { [self] in
            guard let file = self.file(url, box), let data = try? Data(contentsOf: file) else { return done(nil) }
            // Least recently used order for trim().
            try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: file.path)
            done(data)
        }
    }

    /// The tile-sized cover for a fetched picture (kept on disk), or the picture itself when it is small enough
    /// already or isn't one ImageIO can read (the relay then checks it as before).
    func scale(_ data: Data, url: String, box: TileBox, done: @escaping @Sendable (Data) -> Void) {
        queue.addOperation { [self] in
            guard let small = Self.thumbnail(data, box: box) else { return done(data) }
            self.store(small, url: url, box: box)
            done(small)
        }
    }

    /// Decodes only what the tile needs (ImageIO subsamples JPEGs while decoding), first frame of an animation.
    static func thumbnail(_ data: Data, box: TileBox) -> Data? {
        let noCache = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithData(data as CFData, noCache), CGImageSourceGetCount(source) > 0,
              let props = CGImageSourceCopyPropertiesAtIndex(source, 0, noCache) as? [CFString: Any],
              var width = props[kCGImagePropertyPixelWidth] as? Int,
              var height = props[kCGImagePropertyPixelHeight] as? Int else { return nil }
        // EXIF orientations 5-8 are rotated a quarter turn: the shown picture is height x width.
        if let orientation = props[kCGImagePropertyOrientation] as? UInt32, (5...8).contains(orientation) { swap(&width, &height) }
        let animated = CGImageSourceGetCount(source) > 1
        // An animation is always reduced to its first frame, even when it is already about the tile's size.
        guard let long = box.longSide(width: width, height: height) ?? (animated ? max(width, height) : nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: long,
        ]
        // Index 0 = the first frame of an animated picture.
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return encode(image, over: box.background)
    }

    /// How much a tile's transparency would show: opaque (none), faint (a few soft pixels), or visible (a hole, or more).
    enum Alpha: Equatable { case opaque, faint, visible }

    /// A tile with see-through pixels on more than this share of it keeps them (PNG).
    static let visibleShare = 0.01
    /// Any pixel more transparent than this is a hole: the tile keeps its transparency (PNG).
    static let holeAlpha: UInt8 = 128

    /// JPEG unless transparency would show (PNG then: a transparent GIF frame stays transparent). Chosen from the
    /// tile's own pixels, never by site: covers whose only alpha is a faint corner badge (0.3-0.5 % of pixels, all at
    /// least 75 % opaque, measured) were 607-924 KB as PNG and are 73-111 KB as JPEG drawn over the colour the tile
    /// shows them on in this colour scheme (`background`, the page's b=), so they look exactly as with their alpha.
    /// Without that colour a faint tile stays PNG (correct in any scheme, only bigger).
    static func encode(_ image: CGImage, over background: UInt32?) -> Data? {
        let alpha = alphaKind(image)
        let faintOver = alpha == .faint ? background.flatMap { flattened(image, over: $0) } : nil
        let photo = alpha == .opaque || faintOver != nil
        let picture = faintOver ?? image
        let type = (photo ? UTType.jpeg : UTType.png).identifier as CFString
        let out = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(out as CFMutableData, type, 1, nil) else { return nil }
        let props = photo ? [kCGImageDestinationLossyCompressionQuality: jpegQuality] as CFDictionary : nil
        CGImageDestinationAddImage(dest, picture, props)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return out as Data
    }

    /// Scans the tile's alpha. WebP and PNG covers often carry an alpha channel that is all 255 (none); the tile is
    /// small (~1 MB of pixels), so the scan is cheap.
    static func alphaKind(_ image: CGImage) -> Alpha {
        if [CGImageAlphaInfo.none, .noneSkipFirst, .noneSkipLast].contains(image.alphaInfo) { return .opaque }
        let width = image.width, height = image.height
        guard width > 0, height > 0, width * height <= 4_194_304 else { return .visible }
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
                                          bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
                                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drawn else { return .visible }
        var translucent = 0
        var i = 3
        while i < pixels.count {
            let value = pixels[i]
            if value < holeAlpha { return .visible }
            if value != 255 { translucent += 1 }
            i += 4
        }
        if translucent == 0 { return .opaque }
        return Double(translucent) > Double(width * height) * visibleShare ? .visible : .faint
    }

    /// The tile drawn over `rgb` (0xRRGGBB, the colour behind it on screen), with no alpha left: what JPEG stores.
    static func flattened(_ image: CGImage, over rgb: UInt32) -> CGImage? {
        let width = image.width, height = image.height
        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        let channel = { (shift: UInt32) in CGFloat((rgb >> shift) & 0xFF) / 255 }
        context.setFillColor(CGColor(srgbRed: channel(16), green: channel(8), blue: channel(0), alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return context.makeImage()
    }

    /// File name: SHA-256 of the picture's address, the tile size and the colour behind it (one copy per colour
    /// scheme; no address on disk in plain text).
    static func key(_ url: String, _ box: TileBox) -> String {
        let back = box.background.map { String(format: "%06x", $0) } ?? "-"
        let digest = SHA256.hash(data: Data("v2|\(box.width)x\(box.height)|\(back)|\(url)".utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    private func file(_ url: String, _ box: TileBox) -> URL? {
        folder?.appendingPathComponent(Self.key(url, box))
    }

    private func store(_ data: Data, url: String, box: TileBox) {
        guard let file = file(url, box) else { return }
        try? data.write(to: file, options: .atomic)
        lock.lock()
        storesSinceTrim += 1
        let due = storesSinceTrim >= Self.trimEvery
        if due { storesSinceTrim = 0 }
        lock.unlock()
        if due { trim() }
    }

    /// Past `diskCap`: deletes the least recently used files until three quarters of it is left.
    private func trim() {
        guard let folder else { return }
        let keys: [URLResourceKey] = [.contentModificationDateKey, .fileSizeKey]
        guard let files = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: keys) else { return }
        var entries: [CachedFile] = files.compactMap { f in
            guard let v = try? f.resourceValues(forKeys: Set(keys)) else { return nil }
            return CachedFile(file: f, used: v.contentModificationDate ?? .distantPast, size: v.fileSize ?? 0)
        }
        var total = entries.reduce(0) { $0 + $1.size }
        guard total > Self.diskCap else { return }
        entries.sort { $0.used < $1.used }
        for entry in entries where total > Self.diskCap * 3 / 4 {
            try? FileManager.default.removeItem(at: entry.file)
            total -= entry.size
        }
    }
}
