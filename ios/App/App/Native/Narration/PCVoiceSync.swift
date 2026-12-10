//
//  PCVoiceSync.swift — "plug in and it syncs": chapter audio narrated on Kasta's PC, copied in over USB by the PC
//  companion (C:\AI\projects\tachinovel_pc_companion, through the app container), and the reading positions it reads
//  back to know what to narrate next.
//
//  Inbox: Application Support/NarrationAudio/pc-inbox/ (inside the audio folder: excluded from backups like the rest of
//  it, and on the same volume, so an import is a rename, never a copy). The companion writes `<id>.m4a`, checks it,
//  then writes `<id>.pcvoice.json` (the descriptor, src/core/narration/pc-voice.ts) last; its temporary files start
//  with "." and are never touched here. A descriptor is imported at launch, on return to the app, when the folder
//  changes (a file-system watch) and every 15 s while the app is open:
//    1. the audio's size and SHA-256 must match the descriptor;
//    2. the core checks the descriptor and makes the timestamp manifest (`narration.pcImport`): timed onto the
//       chapter's own sentence script when its text can be had, so the reader highlights the sentence being heard;
//       otherwise the PC's sentences by paragraph, and the drop is kept in PCSync/realign/ to be timed again later;
//    3. the audio and manifest move into the novel's folder under their own names (NarrationAudioIndex.pcStem) and
//       the chapter is recorded as `.pc` audio with the key "pc:<voice name>" (always playable, never re-rendered).
//  A drop that fails a check is deleted and listed in state.json "rejected" with the reason (the PC sends it again).
//
//  PCSync/state.json (Application Support/PCSync/, written atomically): the core's reading positions and next
//  chapters per recently read novel (`pcsync.state`, src/core/pc-sync.ts), the PC audio held here (with its SHA-256),
//  drops waiting in the inbox, chapters whose PC audio was deleted ("declined": not sent again unless it changes) and
//  the last rejections. Written at most once a minute while the app is open, at once when audio changes, and when the
//  app goes to the background.
//
//  Main thread (file reads, hashing and moves run on `io`).
//

import CryptoKit
import Foundation
import HDVoiceCore
import os
import UIKit

final class PCVoiceSync: @unchecked Sendable {
    static let shared = PCVoiceSync()
    static let descriptorSuffix = ".pcvoice.json"
    static let stateSchema = 1
    /// A drop's descriptor is small (a chapter's sentences); anything bigger isn't one.
    private static let maxDescriptorBytes = 16 * 1024 * 1024
    private static let tickSeconds = 15.0
    private static let stateEverySeconds = 60.0
    private static let realignEverySeconds = 600.0
    private static let keepRejected = 20
    private static let keepDeclined = 2000

    let inbox: URL
    let syncFolder: URL
    private var realignFolder: URL { syncFolder.appendingPathComponent("realign", isDirectory: true) }
    private var stateFile: URL { syncFolder.appendingPathComponent("state.json") }
    private var declinedFile: URL { syncFolder.appendingPathComponent("declined.json") }
    private var rejectedFile: URL { syncFolder.appendingPathComponent("rejected.json") }

    private let io = DispatchQueue(label: "app.tachinovel.pcvoice", qos: .utility)
    private let log = Logger(subsystem: "app.tachinovel", category: "pcvoice")
    private var started = false
    private var importing = false
    /// Descriptors that couldn't be moved out of the inbox this run (never retried in a loop).
    private var stuck = Set<String>()
    /// The core wasn't ready: tried again from this uptime on.
    private var retryAt: Double = 0
    private var realignTried: [String: Double] = [:]
    private var lastState: Double?
    private var stateItem: DispatchWorkItem?
    private var scanItem: DispatchWorkItem?
    private var watcher: DispatchSourceFileSystemObject?
    private var timer: Timer?
    private var observers: [NSObjectProtocol] = []
    private var declinedList: [[String: Any]] = []
    private var rejectedList: [[String: Any]] = []
    private var backgroundTask = UIBackgroundTaskIdentifier.invalid

    private init() {
        let fm = FileManager.default
        let support = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? fm.temporaryDirectory
        inbox = NarrationAudioStore.shared.folder.appendingPathComponent("pc-inbox", isDirectory: true)
        syncFolder = support.appendingPathComponent("PCSync", isDirectory: true)
        // Read now: a deletion may be recorded before start().
        declinedList = Self.readList(syncFolder.appendingPathComponent("declined.json"))
        rejectedList = Self.readList(syncFolder.appendingPathComponent("rejected.json"))
    }

    private static var uptime: Double { ProcessInfo.processInfo.systemUptime }

    // MARK: - Running

    /// Once, a moment after launch.
    func start() {
        guard !started else { return }
        started = true
        let fm = FileManager.default
        for dir in [inbox, syncFolder, realignFolder] { try? fm.createDirectory(at: dir, withIntermediateDirectories: true) }
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var sync = syncFolder
        try? sync.setResourceValues(values)
        observe(UIApplication.didBecomeActiveNotification) { s in
            s.startTimer()
            s.scan()
        }
        observe(UIApplication.didEnterBackgroundNotification) { s in
            s.stopTimer()
            s.writeStateInBackground()
        }
        observe(NarrationAudioStore.changed) { s in s.scheduleState() }
        watch()
        startTimer()
        scan()
        writeState(force: true)
    }

    private func observe(_ name: Notification.Name, _ body: @escaping @Sendable (PCVoiceSync) -> Void) {
        let token = NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
            guard let self else { return }
            body(self)
        }
        observers.append(token)
    }

    private func startTimer() {
        guard timer == nil else { return }
        let t = Timer(timeInterval: Self.tickSeconds, repeats: true) { [weak self] _ in self?.tick() }
        t.tolerance = 3
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    private func stopTimer() {
        timer?.invalidate()
        timer = nil
    }

    private func tick() {
        scan()
        realign()
        writeState()
    }

    /// The inbox folder changes (a file renamed in by the PC): a scan a moment later.
    private func watch() {
        let fd = open(inbox.path, O_EVTONLY)
        guard fd >= 0 else { return log.error("pcvoice: can't watch the inbox") }
        let source = DispatchSource.makeFileSystemObjectSource(fileDescriptor: fd, eventMask: [.write, .rename, .link], queue: .main)
        source.setEventHandler { [weak self] in self?.scanSoon(after: 1) }
        source.setCancelHandler { close(fd) }
        source.resume()
        watcher = source
    }

    private func scanSoon(after seconds: Double) {
        scanItem?.cancel()
        let item = DispatchWorkItem { [weak self] in self?.scan() }
        scanItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: item)
    }

    // MARK: - Import

    /// Descriptors waiting in the inbox (oldest name first).
    private func pending() -> [String] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: inbox.path)) ?? []
        return names.filter { $0.hasSuffix(Self.descriptorSuffix) && !$0.hasPrefix(".") }.sorted()
    }

    /// Imports the waiting drops one at a time.
    func scan() {
        guard started, !importing, Self.uptime >= retryAt else { return }
        guard let name = pending().first(where: { !stuck.contains($0) }) else { return }
        importing = true
        importDrop(name) { [weak self] in
            guard let self else { return }
            self.importing = false
            self.scheduleState()
            self.scan()
        }
    }

    /// What the app checks itself before the core sees a drop.
    private struct Checked: Sendable {
        let descriptor: Data
        let audio: URL
        let bytes: Int
        let sha: String
    }

    private enum Check: Sendable {
        case ok(Checked)
        case reject(String)
    }

    private func importDrop(_ name: String, done: @escaping () -> Void) {
        let file = inbox.appendingPathComponent(name)
        let inbox = self.inbox
        let finish = MainBound(done)
        io.async { [weak self] in
            let check = Self.check(file, inbox: inbox)
            DispatchQueue.main.async {
                guard let self else { return }
                switch check {
                case let .reject(reason):
                    self.reject(name, reason: reason)
                    finish.value()
                case let .ok(c):
                    self.importChecked(name, c, done: finish.value)
                }
            }
        }
    }

    /// Off main: the descriptor names a plain .m4a in the inbox whose size and SHA-256 match.
    private static func check(_ file: URL, inbox: URL) -> Check {
        let size = (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        guard size > 0, size <= maxDescriptorBytes, let data = try? Data(contentsOf: file) else { return .reject("The descriptor can't be read") }
        guard let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return .reject("The descriptor isn't JSON") }
        guard let audioName = obj["audioFile"] as? String, isPlainAudioName(audioName) else { return .reject("audioFile must be a plain .m4a name") }
        guard let bytes = (obj["audioBytes"] as? NSNumber)?.intValue, bytes > 0 else { return .reject("audioBytes is missing") }
        guard let sha = (obj["audioSha256"] as? String)?.lowercased(), sha.count == 64 else { return .reject("audioSha256 is missing") }
        let audio = inbox.appendingPathComponent(audioName)
        let actual = (try? audio.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? -1
        guard actual >= 0 else { return .reject("The audio file \(audioName) isn't in the inbox") }
        guard actual == bytes else { return .reject("The audio is \(actual) bytes, the descriptor says \(bytes)") }
        guard let digest = sha256(of: audio) else { return .reject("The audio can't be read") }
        guard digest == sha else { return .reject("The audio's SHA-256 doesn't match") }
        return .ok(Checked(descriptor: data, audio: audio, bytes: bytes, sha: sha))
    }

    /// Letters, digits, "-" and "_" with ".m4a": never a path.
    static func isPlainAudioName(_ name: String) -> Bool {
        guard name.hasSuffix(".m4a"), name.count <= 84 else { return false }
        let stem = name.dropLast(4)
        return !stem.isEmpty && stem.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }
    }

    static func sha256(of url: URL) -> String? {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? handle.close() }
        var hasher = SHA256()
        do {
            while let chunk = try handle.read(upToCount: 1 << 20), !chunk.isEmpty { hasher.update(data: chunk) }
        } catch {
            return nil
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    /// The core's checks and manifest, then the files move into the novel's folder and the chapter is recorded.
    private func importChecked(_ name: String, _ c: Checked, done: @escaping () -> Void) {
        guard let descriptor = (try? JSONSerialization.jsonObject(with: c.descriptor)) as? [String: Any] else {
            reject(name, reason: "The descriptor isn't JSON")
            return done()
        }
        let finish = MainBound(done)
        let sent = MainBound(descriptor)
        CoreHost.shared.request("narration.pcImport", args: ["descriptor": descriptor]) { [weak self] ok, result in
            let answer = MainBound(result)
            DispatchQueue.main.async {
                guard let self else { return }
                guard ok, let r = answer.value as? [String: Any] else {
                    // The core isn't ready (starting, busy): the drop waits for the next try.
                    self.log.notice("pcvoice: the core couldn't check \(name, privacy: .public) yet; trying again shortly")
                    self.retryAt = Self.uptime + 30
                    return finish.value()
                }
                guard r["ok"] as? Bool == true else {
                    let problems = (r["problems"] as? [String] ?? []).prefix(5).joined(separator: "; ")
                    self.reject(name, reason: problems.isEmpty ? "The descriptor was refused" : problems)
                    return finish.value()
                }
                self.place(name, c, result: r, descriptor: sent.value, done: finish.value)
            }
        }
    }

    private func place(_ name: String, _ c: Checked, result r: [String: Any], descriptor: [String: Any], done: @escaping () -> Void) {
        guard let novelKey = r["novelKey"] as? String, let chapterPath = r["chapterPath"] as? String, let voiceKey = r["voiceKey"] as? String,
              NarrationVoiceKey.isPC(voiceKey), var manifest = r["manifest"] as? [String: Any] else {
            reject(name, reason: "The core's answer was incomplete")
            return done()
        }
        let store = NarrationAudioStore.shared
        let dir = NarrationAudioIndex.folder(novelKey: novelKey)
        let stem = NarrationAudioIndex.pcStem(chapterPath: chapterPath)
        var audio = manifest["audio"] as? [String: Any] ?? [:]
        audio["file"] = "\(stem).m4a"
        manifest["audio"] = audio
        guard let manifestData = try? JSONSerialization.data(withJSONObject: manifest, options: [.sortedKeys]),
              let timing = NarrationTiming(json: String(decoding: manifestData, as: UTF8.self)), !timing.segments.isEmpty else {
            reject(name, reason: "The timestamp manifest didn't read back")
            return done()
        }
        _ = store.novelFolder(novelKey)
        let audioRel = "\(dir)/\(stem).m4a"
        let manifestRel = "\(dir)/\(stem).json"
        let audioTo = store.url(audioRel)
        let manifestTo = store.url(manifestRel)
        let descriptorFile = inbox.appendingPathComponent(name)
        let aligned = r["aligned"] as? Bool == true
        let realign = aligned ? nil : realignFolder.appendingPathComponent("\(dir)-\(stem).json")
        let descriptorData = c.descriptor
        let entry = NarrationAudioEntry(novelKey: novelKey, chapterPath: chapterPath, title: (r["title"] as? String) ?? chapterPath, kind: .pc,
                                        voice: voiceKey, audioFile: audioRel, manifestFile: manifestRel, bytes: c.bytes,
                                        durationMs: (r["durationMs"] as? NSNumber)?.doubleValue ?? timing.duration * 1000,
                                        sentences: timing.segments.count, createdAt: Date().timeIntervalSince1970 * 1000,
                                        novelName: descriptor["novelName"] as? String, sourceSha256: c.sha)
        let finish = MainBound(done)
        let audioFrom = c.audio
        io.async { [weak self] in
            var failure: String?
            do {
                try manifestData.write(to: manifestTo, options: .atomic)
                try ChapterAudioFiles.place(audioFrom, at: audioTo)
                if let realign { try? descriptorData.write(to: realign, options: .atomic) }
            } catch {
                failure = error.localizedDescription
            }
            let failed = failure
            DispatchQueue.main.async {
                guard let self else { return }
                if let failed {
                    self.log.error("pcvoice: couldn't place \(name, privacy: .public): \(failed, privacy: .public)")
                    self.stuck.insert(name)
                    return finish.value()
                }
                store.add(entry)
                self.forgetDeclined(novelKey: novelKey, chapterPath: chapterPath)
                do {
                    try FileManager.default.removeItem(at: descriptorFile)
                } catch {
                    self.stuck.insert(name)
                }
                let by = aligned ? "sentences" : "paragraphs"
                self.log.notice("pcvoice: imported \(chapterPath, privacy: .public) (\(voiceKey, privacy: .public), highlights by \(by, privacy: .public))")
                finish.value()
            }
        }
    }

    /// A drop that failed a check: its files go, and the reason is listed for the PC.
    private func reject(_ name: String, reason: String) {
        log.error("pcvoice: rejected \(name, privacy: .public): \(reason, privacy: .public)")
        let fm = FileManager.default
        let stem = String(name.dropLast(Self.descriptorSuffix.count))
        let audio = inbox.appendingPathComponent("\(stem).m4a")
        if Self.isPlainAudioName("\(stem).m4a") { try? fm.removeItem(at: audio) }
        do {
            try fm.removeItem(at: inbox.appendingPathComponent(name))
        } catch {
            stuck.insert(name)
        }
        rejectedList.append(["file": name, "reason": reason, "at": Date().timeIntervalSince1970 * 1000])
        if rejectedList.count > Self.keepRejected { rejectedList.removeFirst(rejectedList.count - Self.keepRejected) }
        Self.writeList(rejectedList, to: rejectedFile)
    }

    // MARK: - Timing again (drops imported without the chapter's text)

    private func realign() {
        guard !importing else { return }
        let fm = FileManager.default
        let names = ((try? fm.contentsOfDirectory(atPath: realignFolder.path)) ?? []).filter { $0.hasSuffix(".json") }
        let now = Self.uptime
        guard let name = names.first(where: { now - (realignTried[$0] ?? -Self.realignEverySeconds) >= Self.realignEverySeconds }) else { return }
        realignTried[name] = now
        let file = realignFolder.appendingPathComponent(name)
        guard let data = try? Data(contentsOf: file), let descriptor = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let novelKey = descriptor["novelKey"] as? String, let chapterPath = descriptor["chapterPath"] as? String,
              let e = NarrationAudioStore.shared.index.find(novelKey: novelKey, chapterPath: chapterPath), e.kind == .pc,
              e.sourceSha256 == (descriptor["audioSha256"] as? String)?.lowercased() else {
            // Its audio is gone or was replaced: nothing to time.
            try? fm.removeItem(at: file)
            return
        }
        CoreHost.shared.request("narration.pcImport", args: ["descriptor": descriptor]) { [weak self] ok, result in
            let answer = MainBound(result)
            DispatchQueue.main.async {
                guard let self, ok, let r = answer.value as? [String: Any], r["aligned"] as? Bool == true,
                      var manifest = r["manifest"] as? [String: Any] else { return }
                var audio = manifest["audio"] as? [String: Any] ?? [:]
                audio["file"] = (e.audioFile as NSString).lastPathComponent
                manifest["audio"] = audio
                guard let out = try? JSONSerialization.data(withJSONObject: manifest, options: [.sortedKeys]),
                      NarrationTiming(json: String(decoding: out, as: UTF8.self)) != nil else { return }
                let to = NarrationAudioStore.shared.url(e.manifestFile)
                self.io.async {
                    guard (try? out.write(to: to, options: .atomic)) != nil else { return }
                    try? FileManager.default.removeItem(at: file)
                }
                self.log.notice("pcvoice: \(chapterPath, privacy: .public) now highlights by sentence")
            }
        }
    }

    // MARK: - Deleted PC audio

    /// PC voice audio deleted here (by the user, or after listening): the PC doesn't send it again unless it changes.
    func declined(_ entries: [NarrationAudioEntry]) {
        let pc = entries.filter { $0.kind == .pc }
        guard !pc.isEmpty else { return }
        for e in pc {
            declinedList.removeAll { $0["novelKey"] as? String == e.novelKey && $0["chapterPath"] as? String == e.chapterPath }
            declinedList.append(["novelKey": e.novelKey, "chapterPath": e.chapterPath, "sha256": e.sourceSha256 ?? "",
                                 "at": Date().timeIntervalSince1970 * 1000])
        }
        if declinedList.count > Self.keepDeclined { declinedList.removeFirst(declinedList.count - Self.keepDeclined) }
        Self.writeList(declinedList, to: declinedFile)
    }

    private func forgetDeclined(novelKey: String, chapterPath: String) {
        let before = declinedList.count
        declinedList.removeAll { $0["novelKey"] as? String == novelKey && $0["chapterPath"] as? String == chapterPath }
        if declinedList.count != before { Self.writeList(declinedList, to: declinedFile) }
    }

    // MARK: - state.json

    private func scheduleState() {
        stateItem?.cancel()
        let item = DispatchWorkItem { [weak self] in self?.writeState(force: true) }
        stateItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 3, execute: item)
    }

    /// The app is leaving: the latest positions are written under a short background task.
    private func writeStateInBackground() {
        endBackgroundTask()
        backgroundTask = MainThread.run {
            UIApplication.shared.beginBackgroundTask(withName: "pcsync") { [weak self] in self?.endBackgroundTask() }
        }
        writeState(force: true) { [weak self] in self?.endBackgroundTask() }
    }

    private func endBackgroundTask() {
        guard backgroundTask != .invalid else { return }
        let task = backgroundTask
        backgroundTask = .invalid
        MainThread.run { UIApplication.shared.endBackgroundTask(task) }
    }

    func writeState(force: Bool = false, done: (() -> Void)? = nil) {
        let now = Self.uptime
        if !force, let last = lastState, now - last < Self.stateEverySeconds {
            done?()
            return
        }
        lastState = now
        let finish = MainBound(done)
        CoreHost.shared.request("pcsync.state") { [weak self] ok, result in
            let answer = MainBound(ok ? result : nil)
            DispatchQueue.main.async {
                guard let self else { return }
                let out = self.state(core: answer.value as? [String: Any])
                guard let data = try? JSONSerialization.data(withJSONObject: out, options: [.sortedKeys, .prettyPrinted]) else {
                    finish.value?()
                    return
                }
                let file = self.stateFile
                self.io.async {
                    try? data.write(to: file, options: .atomic)
                    DispatchQueue.main.async { finish.value?() }
                }
            }
        }
    }

    private func state(core: [String: Any]?) -> [String: Any] {
        let info = Bundle.main.infoDictionary ?? [:]
        let pcAudio: [[String: Any]] = NarrationAudioStore.shared.index.entries.filter { $0.kind == .pc }.map { e in
            ["novelKey": e.novelKey, "chapterPath": e.chapterPath, "voice": e.voice, "sha256": e.sourceSha256 ?? "", "bytes": e.bytes,
             "durationMs": e.durationMs, "createdAt": e.createdAt]
        }
        return [
            "schemaVersion": Self.stateSchema,
            "kind": "tachinovel.pcsync",
            "writtenAt": Date().timeIntervalSince1970 * 1000,
            "app": ["version": info["CFBundleShortVersionString"] as? String ?? "?", "build": info["CFBundleVersion"] as? String ?? "?"],
            "inbox": "Library/Application Support/NarrationAudio/pc-inbox",
            "novels": core?["novels"] ?? [Any](),
            "libraryCount": core?["libraryCount"] ?? 0,
            "positionsOk": core != nil,
            "pcAudio": pcAudio,
            "pending": pending(),
            "declined": declinedList,
            "rejected": rejectedList,
        ]
    }

    // MARK: - Small files

    private static func readList(_ url: URL) -> [[String: Any]] {
        guard let data = try? Data(contentsOf: url), let list = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] else { return [] }
        return list
    }

    private static func writeList(_ list: [[String: Any]], to url: URL) {
        guard let data = try? JSONSerialization.data(withJSONObject: list, options: [.sortedKeys]) else { return }
        try? data.write(to: url, options: .atomic)
    }
}
